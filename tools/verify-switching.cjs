#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const extensionId = 'brian-chang.usb-device-tree';
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function syntheticTopology() {
  return { version: 1, controllers: Array.from({ length: 24 }, (_, index) => ({
    type: 'controller', name: `Synthetic controller ${index + 1}`, ports: Array.from({ length: 3 }, (_, port) => ({
      type: 'port', port: port + 1, status: 'connected', children: [{
        type: 'device', product: `Synthetic fixture ${index + 1}-${port + 1}`, vendorId: 0x1234, productId: 0x5678,
        children: [{ type: 'pnpDevice', name: `Synthetic child ${index + 1}-${port + 1}` }],
      }],
    })),
  })) };
}

// Runs only in the generated probe extension. The normal extension has no test hook.
function probeSource(source, readyFile, countersFile) {
  return `
'use strict';
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),vscode=require('vscode');
exports.activate=async context=>{
  const source=${JSON.stringify(source)},entry=path.join(source,'source/extension.js');
  const counts={queries:0,watcherStarts:0,watcherStops:0};
  const save=()=>fs.writeFileSync(${JSON.stringify(countersFile)},JSON.stringify(counts));
  const original=Module._load;
  let nativeInjected=false,watchInjected=false;
  Module._load=function(request,parent,isMain){
    if(parent?.filename===entry&&request==='./native'){
      nativeInjected=true;
      return {queryUsbTopology:async()=>{counts.queries++;save();return ${JSON.stringify(syntheticTopology())};}};
    }
    if(parent?.filename===entry&&request==='./device-watch'){
      watchInjected=true;
      return {DeviceChangeWatcher:class{start(){counts.watcherStarts++;save();}stop(){counts.watcherStops++;save();}dispose(){this.stop();}}};
    }
    return original.call(this,request,parent,isMain);
  };
  let extension;
  try{extension=require(entry);}finally{Module._load=original;}
  if(!nativeInjected||!watchInjected)throw Error('USB probe dependency injection was incomplete; activation refused');
  const facade={subscriptions:context.subscriptions,extensionUri:vscode.Uri.file(source),extensionPath:source,
    globalState:context.globalState,workspaceState:context.workspaceState,globalStorageUri:context.globalStorageUri,
    storageUri:context.storageUri,asAbsolutePath:relative=>path.join(source,relative)};
  extension.activate(facade);
  await vscode.commands.executeCommand('usbDeviceTree.refresh',{automatic:true});
  save();
  fs.writeFileSync(${JSON.stringify(readyFile)},JSON.stringify({hostPid:process.pid,nativeInjected,watchInjected}));
};
`;
}

function validateOutput(outputArg, workspace) {
  const output = path.resolve(outputArg || '');
  const runRoot = path.join(workspace, '.scratch', 'run');
  const relative = path.relative(runRoot, output);
  if (!outputArg || !relative || relative.startsWith('..') || path.isAbsolute(relative) || fs.existsSync(output)) {
    throw Error('Output must be a new directory inside the workspace .scratch/run directory');
  }
  return output;
}

async function waitFor(label, fn, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const result = await fn(); if (result) return result; } catch (error) { if (error.fatal) throw error; last = error.message; }
    await sleep(20);
  }
  throw Error(`Timed out: ${label}${last ? ' (' + last + ')' : ''}`);
}

class Cdp {
  static async open(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    return new Cdp(socket);
  }
  constructor(socket) {
    this.socket = socket; this.sequence = 0; this.pending = new Map();
    socket.onmessage = event => {
      const message = JSON.parse(event.data), request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id); clearTimeout(request.timer);
      message.error ? request.reject(Error(message.error.message)) : request.resolve(message.result);
    };
    socket.onclose = () => {
      for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(Error('CDP closed')); }
      this.pending.clear();
    };
  }
  send(method, params = {}) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 10000);
      this.pending.set(id, { resolve, reject, timer }); this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  close() { this.socket.close(); }
}

const frameExpression = expression => `(() => {const frame=document.querySelector('iframe#active-frame'),d=frame?.contentDocument;if(!d?.querySelector('#tree-list')||!frame.getBoundingClientRect().width||!frame.getBoundingClientRect().height||getComputedStyle(frame).visibility==='hidden'||(frame.checkVisibility&&!frame.checkVisibility()))return null;return (${expression});})()`;
async function findTreeTarget(targets, clientFor) {
  for (const target of targets.filter(value => value.type === 'iframe' && value.url.includes(`extensionId=${extensionId}`))) {
    if (await (await clientFor(target)).evaluate(frameExpression('true'))) return target;
  }
  return null;
}
const detailExpression = label => `(() => {const frame=document.querySelector('iframe#active-frame'),d=frame?.contentDocument;
  if(d?.readyState!=='complete'||d.querySelector('.device-hero h1')?.textContent!==${JSON.stringify(label)})return false;
  return frame.getBoundingClientRect().width>0&&frame.getBoundingClientRect().height>0&&getComputedStyle(frame).visibility!=='hidden'&&(!frame.checkVisibility||frame.checkVisibility());})()`;
async function findDetailTarget(targets, clientFor, label) {
  // Source modules live outside the generated extension root; VS Code may assign
  // their editor panels nullExtensionDescription. The rendered selected label is
  // the readiness proof, restricted to this helper's isolated CDP session.
  for (const target of targets.filter(value => {
    if (value.type !== 'iframe') return false;
    try { return [extensionId, 'nullExtensionDescription'].includes(new URL(value.url).searchParams.get('extensionId')); }
    catch { return false; }
  })) {
    if (await (await clientFor(target)).evaluate(detailExpression(label))) return target;
  }
  return null;
}
const stateExpression = `({token:d.documentElement.dataset.switchToken||null,query:d.querySelector('#tree-search').value,
  expanded:[...d.querySelectorAll('[aria-expanded]')].map(row=>[row.dataset.id,row.getAttribute('aria-expanded')]),
  selected:d.querySelector('.node-row.selected')?.dataset.id||null,scroll:d.scrollingElement.scrollTop})`;
const foregroundExpression = shown => `(() => {
  const side=document.querySelector('.part.sidebar'),title=side?.querySelector('.title-label')?.textContent.toLowerCase()||'';
  if(!side||!side.getBoundingClientRect().width||!title.includes(${JSON.stringify(shown ? 'usb' : 'explorer')}))return false;
  const bounds=side.getBoundingClientRect();
  const visible=[...document.querySelectorAll('iframe')].some(frame=>{
    let owner;try{owner=new URL(frame.src).searchParams.get('extensionId');}catch{return false;}
    const rect=frame.getBoundingClientRect(),centerX=(rect.left+rect.right)/2,centerY=(rect.top+rect.bottom)/2;
    return owner==='${extensionId}'&&rect.width>0&&rect.height>0&&centerX>=bounds.left&&centerX<=bounds.right&&centerY>=bounds.top&&centerY<=bounds.bottom&&getComputedStyle(frame).visibility!=='hidden'&&(!frame.checkVisibility||frame.checkVisibility());
  });
  return ${shown ? 'visible' : '!visible'};
})()`;

async function main(args = process.argv.slice(2)) {
  const [outputArg, sourceArg = path.resolve(__dirname, '..')] = args;
  const workspace = path.resolve(__dirname, '../../../../../..');
  const output = validateOutput(outputArg, workspace);
  const source = path.resolve(sourceArg);
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'));
  if (`${manifest.publisher}.${manifest.name}` !== extensionId) throw Error('Expected USB Device Tree source');
  const sourceFiles = ['package.json', ...['source', 'resources'].flatMap(directory =>
    fs.readdirSync(path.join(source, directory), { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => `${directory}/${entry.name}`))];
  const sourceHashes = Object.fromEntries(sourceFiles.map(file => [file, hash(path.join(source, file))]));
  const expectedPreserved = process.env.USB_SWITCH_EXPECT_PRESERVED !== '0';
  const user = path.join(output, 'user'), extensions = path.join(output, 'extensions');
  const probe = path.join(output, 'probe'), fixture = path.join(output, 'workspace');
  for (const directory of [path.join(user, 'User'), extensions, probe, fixture]) fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(user, 'User/settings.json'), JSON.stringify({
    'usbDeviceTree.autoRefreshEnabled': false,
    'security.workspace.trust.enabled': false, 'workbench.startupEditor': 'none',
    'workbench.secondarySideBar.defaultVisibility': 'hidden', 'chat.disableAIFeatures': true,
    'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'update.mode': 'none',
    'git.enabled': false, 'git.autofetch': false, 'telemetry.telemetryLevel': 'off', 'window.title': 'UsbSwitchProbe',
  }));
  fs.writeFileSync(path.join(user, 'User/keybindings.json'), JSON.stringify([
    { key: 'ctrl+alt+shift+f7', command: 'workbench.view.extension.usbDeviceTree' },
    { key: 'ctrl+alt+shift+f8', command: 'workbench.view.explorer' },
  ]));
  fs.writeFileSync(path.join(probe, 'package.json'), JSON.stringify({ ...manifest, main: './probe.cjs', activationEvents: ['*'] }));
  for (const name of ['package.nls.json', 'package.nls.zh-tw.json']) {
    if (fs.existsSync(path.join(source, name))) fs.copyFileSync(path.join(source, name), path.join(probe, name));
  }
  fs.mkdirSync(path.join(probe, 'resources'));
  fs.copyFileSync(path.join(source, 'resources/usb-device-tree.svg'), path.join(probe, 'resources/usb-device-tree.svg'));
  fs.writeFileSync(path.join(probe, 'probe.cjs'), probeSource(source, path.join(output, 'ready.json'), path.join(output, 'counters.json')));
  const port = await new Promise(resolve => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
  const executable = path.join(process.env.LOCALAPPDATA, 'Programs/Microsoft VS Code/Code.exe');
  const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE;
  const codeLog = fs.openSync(path.join(output, 'code.log'), 'wx');
  const child = spawn(executable, [`--user-data-dir=${user}`, `--extensions-dir=${extensions}`, `--extensionDevelopmentPath=${probe}`,
    `--remote-debugging-port=${port}`, '--locale=en', '--new-window', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', fixture],
  { env: environment, stdio: ['ignore', codeLog, codeLog], windowsHide: true });
  let spawnError;
  child.on('error', error => { spawnError = error; });
  const clients = new Map();
  const report = { sourceVersion: manifest.version, sourceHashes, source, expectedPreserved,
    evidence: 'Source-backed Extension Development Host with actual VS Code APIs and source/resources. Native USB query and device watcher replaced before activation; synthetic tree only.',
    method: 'Actual sidebar foreground, exact owning iframe visible geometry, search/expansion/selection/scroll/document token, then two renderer callbacks. Includes CDP cost; cycle zero is warmup.',
    started: new Date().toISOString(), pid: child.pid, records: [], failure: null, cleanup: null };
  const save = () => fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  save();
  let workbench;
  const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
  const clientFor = async target => {
    if (!clients.has(target.id)) clients.set(target.id, await Cdp.open(target.webSocketDebuggerUrl));
    return clients.get(target.id);
  };
  const press = async number => {
    await workbench.evaluate(`(() => {const element=document.querySelector('.part.statusbar')||document.querySelector('.monaco-workbench');element.tabIndex=-1;element.focus();return true})()`);
    for (const type of ['rawKeyDown', 'keyUp']) await workbench.send('Input.dispatchKeyEvent', { type, key: `F${number}`, code: `F${number}`, modifiers: 11, windowsVirtualKeyCode: number + 111, nativeVirtualKeyCode: number + 111 });
  };
  const foreground = shown => waitFor(shown ? 'USB foreground' : 'Explorer foreground', () => workbench.evaluate(foregroundExpression(shown)), 15000);
  const inSidebar = async expression => {
    const target = await waitFor('USB tree owning webview', async () => findTreeTarget(await targets(), clientFor));
    return (await clientFor(target)).evaluate(frameExpression(expression));
  };
  try {
    report.host = await waitFor('extension activation', () => {
      if (spawnError) throw Object.assign(spawnError, { fatal: true });
      if (child.exitCode !== null) throw Object.assign(Error('Owned Code exited: ' + child.exitCode), { fatal: true });
      return fs.existsSync(path.join(output, 'ready.json')) && JSON.parse(fs.readFileSync(path.join(output, 'ready.json'), 'utf8'));
    }, 90000);
    workbench = await waitFor('workbench', async () => { const target = (await targets()).find(value => value.type === 'page' && /workbench/.test(value.url)); return target && clientFor(target); });
    await press(7); await foreground(true);
    await waitFor('synthetic controllers', () => inSidebar(`d.querySelectorAll('.node-row').length>=24&&d.body.textContent.includes('Synthetic controller')`));
    await inSidebar(`(() => {d.querySelector('[data-action="expand"]').click();return true})()`);
    await waitFor('expanded descendants', () => inSidebar(`d.querySelectorAll('.node-row[aria-expanded="true"]').length>24`));
    await inSidebar(`(() => {d.defaultView.addEventListener('message',event=>{if(event.data?.type==='state')d.documentElement.dataset.hostQuery=event.data.query;});const input=d.querySelector('#tree-search');input.value='Synthetic';input.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));return true})()`);
    await waitFor('search round trip', () => inSidebar(`d.documentElement.dataset.hostQuery==='Synthetic'&&d.querySelectorAll('.node-row').length>=24`));
    const selection = await inSidebar(`(() => {const row=d.querySelector('.node-row');row.click();return {id:row.dataset.id,label:row.querySelector('.node-label').textContent};})()`);
    const detailTarget = await waitFor('synthetic selection detail ready', async () => findDetailTarget(await targets(), clientFor, selection.label));
    report.selection = { ...selection, detailTargetId: detailTarget.id, detailOwner: new URL(detailTarget.url).searchParams.get('extensionId'), detailReady: true };
    save();
    for (let cycle = 0; cycle < 6; cycle++) {
      const before = await inSidebar(`(() => {d.documentElement.dataset.switchToken='usb-${cycle}';d.scrollingElement.scrollTop=${80 + cycle * 10};return ${stateExpression};})()`);
      if (!before?.selected || before.query !== 'Synthetic' || !before.expanded.some(row => row[1] === 'true')) throw Error('Synthetic sidebar state was not established');
      await press(8); await foreground(false);
      const began = performance.now(); await press(7); await foreground(true);
      const observed = await inSidebar(`new Promise(resolve=>d.defaultView.requestAnimationFrame(()=>d.defaultView.requestAnimationFrame(()=>resolve(${stateExpression}))))`);
      const preserved = JSON.stringify(before) === JSON.stringify(observed);
      report.records.push({ cycle, warmup: cycle === 0, elapsedMs: performance.now() - began, preserved, before, observed }); save();
      if (expectedPreserved && !preserved) throw Error('USB document or tree state was lost');
    }
    await inSidebar(`(() => {d.defaultView.addEventListener('message',event=>{if(event.data?.type==='state')d.documentElement.dataset.hostQuery=event.data.query;});const input=d.querySelector('#tree-search');input.value='';input.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));return true})()`);
    report.expandedAfterClearingSearch = await waitFor('expanded state after clearing search', () => inSidebar(`d.documentElement.dataset.hostQuery===''&&d.querySelectorAll('.node-row[aria-expanded="true"]').length>24`));
    report.counters = JSON.parse(fs.readFileSync(path.join(output, 'counters.json'), 'utf8'));
    if (report.counters.queries !== 1 || report.counters.watcherStarts !== 0) throw Error('Unexpected synthetic query or watcher activation');
    report.sourceUnchanged = sourceFiles.every(file => hash(path.join(source, file)) === sourceHashes[file]);
    if (!report.sourceUnchanged) throw Error('Source changed during verification');
  } catch (error) {
    report.failure = String(error.stack || error);
    if (workbench) {
      try {
        report.foregroundDiagnostic = await workbench.evaluate(`(() => {
          const side=document.querySelector('.part.sidebar');
          return {title:side?.querySelector('.title-label')?.textContent||null,sidebar:side?.getBoundingClientRect().toJSON(),
            frames:[...document.querySelectorAll('iframe')].map(frame=>{let owner;try{owner=new URL(frame.src).searchParams.get('extensionId');}catch{}return {owner,rect:frame.getBoundingClientRect().toJSON(),visibility:getComputedStyle(frame).visibility,visible:!frame.checkVisibility||frame.checkVisibility(),insideSidebar:side?.contains(frame)||false};})};
        })()`);
      } catch (diagnosticError) { report.foregroundDiagnostic = { error: diagnosticError.message }; }
    }
  }
  finally {
    if (workbench) { try { await workbench.send('Browser.close'); } catch {} }
    for (const client of clients.values()) client.close();
    await sleep(3000);
    let forced = false, cleanupError = null;
    try {
      if (child.pid && child.exitCode === null) { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'pipe', windowsHide: true }); forced = true; await sleep(1000); }
    } catch (error) { cleanupError = error.message; report.failure ||= 'Owned Code cleanup failed'; }
    report.cleanup = { ownedPid: child.pid, forced, exitCode: child.exitCode, error: cleanupError };
    if (child.pid && child.exitCode === null && !report.failure) report.failure = 'Owned Code did not exit';
    report.finished = new Date().toISOString(); save(); fs.closeSync(codeLog);
  }
  console.log(JSON.stringify({ ok: !report.failure, cycles: report.records.length, preserved: report.records.filter(record => record.preserved).length, cleanup: report.cleanup, failure: report.failure }));
  process.exitCode = report.failure ? 1 : 0;
}

module.exports = { syntheticTopology, probeSource, validateOutput, frameExpression, findTreeTarget, foregroundExpression, detailExpression, findDetailTarget };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
