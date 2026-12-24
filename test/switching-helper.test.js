const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { syntheticTopology, probeSource, validateOutput, frameExpression, findTreeTarget, foregroundExpression, detailExpression, findDetailTarget } = require('../tools/verify-switching.cjs');
const { parseTopology } = require('../source/native');

function probeFixture({ omitWatch = false, loadError = false } = {}) {
  const root = path.join(os.tmpdir(), 'usb-switch-source');
  const entry = path.join(root, 'source/extension.js');
  const files = new Map();
  const commands = new Map();
  let activated = false;
  let native;
  let watcher;
  const original = () => { throw Error('Unexpected dependency or real native access'); };
  const Module = { _load: original };
  const vscode = { Uri: { file: value => value }, commands: {
    executeCommand: (id, ...args) => commands.get(id)(...args),
  } };
  const sandbox = { exports: {}, process: { pid: 12345 }, require(request) {
    if (request === 'node:fs') return { writeFileSync: (file, text) => files.set(file, JSON.parse(text)) };
    if (request === 'node:path') return path;
    if (request === 'node:module') return Module;
    if (request === 'vscode') return vscode;
    if (request === entry) {
      native = Module._load('./native', { filename: entry });
      if (!omitWatch) watcher = Module._load('./device-watch', { filename: entry });
      if (loadError) throw Error('Synthetic load failure');
      return { activate(context) {
        activated = true;
        assert.equal(Module._load, original, 'global loader restored before activation');
        assert.equal(context.extensionPath, root);
        commands.set('usbDeviceTree.refresh', async () => { await native.queryUsbTopology(); });
      } };
    }
    throw Error('Unexpected probe require: ' + request);
  } };
  vm.runInNewContext(probeSource(root, 'ready.json', 'counters.json'), sandbox);
  return { run: () => sandbox.exports.activate({ subscriptions: [] }), files,
    get activated() { return activated; }, get watcher() { return watcher; },
    get restored() { return Module._load === original; } };
}

test('probe injects both USB seams before activation, restores the loader and queries only synthetic data', async () => {
  const env = probeFixture();
  await env.run();
  assert.equal(env.activated, true);
  assert.deepEqual(env.files.get('counters.json'), { queries: 1, watcherStarts: 0, watcherStops: 0 });
  assert.deepEqual(env.files.get('ready.json'), { hostPid: 12345, nativeInjected: true, watchInjected: true });
  const watcher = new env.watcher.DeviceChangeWatcher('unused', () => assert.fail('device callback'));
  watcher.start(); watcher.stop(); watcher.dispose();
  assert.deepEqual(env.files.get('counters.json'), { queries: 1, watcherStarts: 1, watcherStops: 2 });
});

test('probe refuses activation when injection is incomplete and restores the loader after require failures', async () => {
  const incomplete = probeFixture({ omitWatch: true });
  await assert.rejects(incomplete.run(), /activation refused/);
  assert.equal(incomplete.activated, false);
  assert.equal(incomplete.restored, true);
  const broken = probeFixture({ loadError: true });
  await assert.rejects(broken.run(), /Synthetic load failure/);
  assert.equal(broken.activated, false);
  assert.equal(broken.restored, true);
});

test('synthetic topology is accepted by the actual native parser and contains no device identity', () => {
  const topology = syntheticTopology();
  assert.equal(parseTopology(JSON.stringify(topology)).controllers.length, 24);
  assert.equal(topology.controllers[0].ports.length, 3);
  assert.doesNotMatch(JSON.stringify(topology), /serialNumber|symbolicLink|instanceId|driverKeyName/);
});

test('helper refuses existing outputs, workspace roots, traversal and sibling prefixes', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'usb-switch-path-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = path.join(root, '.scratch', 'run');
  fs.mkdirSync(path.join(run, 'existing'), { recursive: true });
  assert.equal(validateOutput(path.join(run, 'new'), root), path.join(run, 'new'));
  for (const output of ['', root, run, path.join(run, 'existing'), path.join(run, '..', 'outside'), `${run}-other/new`]) {
    assert.throws(() => validateOutput(output, root), /new directory/);
  }
});

test('frame evaluation refuses a frame without the USB tree', () => {
  const document = { querySelector: () => ({ contentDocument: { querySelector: () => null } }) };
  assert.equal(vm.runInNewContext(frameExpression('true'), { document }), null);
});

test('target selection chooses the visible USB tree instead of another extension or the USB detail panel', async () => {
  const targets = [
    { id: 'other', type: 'iframe', url: '?extensionId=other.extension' },
    { id: 'detail', type: 'iframe', url: '?extensionId=brian-chang.usb-device-tree' },
    { id: 'tree', type: 'iframe', url: '?extensionId=brian-chang.usb-device-tree' },
  ];
  const visited = [];
  const selected = await findTreeTarget(targets, async target => ({ async evaluate() {
    visited.push(target.id);
    return target.id === 'tree';
  } }));
  assert.equal(selected.id, 'tree');
  assert.deepEqual(visited, ['detail', 'tree']);
});

test('frame evaluation rejects a hidden owning frame and returns the actual visible document state', () => {
  const inner = { querySelector: selector => selector === '#tree-list' ? {} : null, marker: 'synthetic-tree' };
  const frame = { contentDocument: inner, getBoundingClientRect: () => ({ width: 400, height: 500 }), checkVisibility: () => false };
  const context = { document: { querySelector: () => frame }, getComputedStyle: () => ({ visibility: 'visible' }) };
  assert.equal(vm.runInNewContext(frameExpression('d.marker'), context), null);
  frame.checkVisibility = () => true;
  assert.equal(vm.runInNewContext(frameExpression('d.marker'), context), 'synthetic-tree');
});

test('foreground accepts a sidebar webview mounted in the workbench overlay and rejects an editor detail frame', () => {
  let title = 'USB Device Tree';
  const sideRect = { left: 50, right: 350, top: 30, bottom: 730, width: 300, height: 700 };
  const treeRect = { left: 50, right: 350, top: 80, bottom: 730, width: 300, height: 650 };
  const detailRect = { left: 350, right: 1000, top: 80, bottom: 730, width: 650, height: 650 };
  const frame = { src: 'vscode-webview://fixture/?extensionId=brian-chang.usb-device-tree',
    getBoundingClientRect: () => treeRect, checkVisibility: () => true };
  const side = { querySelector: () => ({ textContent: title }), querySelectorAll: () => [], getBoundingClientRect: () => sideRect };
  const context = { URL, document: { querySelector: () => side, querySelectorAll: () => [frame] },
    getComputedStyle: () => ({ visibility: 'visible' }) };
  const check = shown => vm.runInNewContext(foregroundExpression(shown), context);
  assert.equal(check(true), true, 'overlay tree belongs to the sidebar by geometry, even without DOM ancestry');
  frame.getBoundingClientRect = () => detailRect;
  assert.equal(check(true), false, 'same-extension editor detail is not the sidebar');
  title = 'Explorer';
  assert.equal(check(false), true, 'visible editor detail must not block Explorer foreground');
  frame.getBoundingClientRect = () => treeRect;
  assert.equal(check(false), false, 'USB sidebar overlay still visible blocks the away observation');
  title = 'USB Device Tree';
  frame.src += '-details';
  assert.equal(check(true), false, 'extension ID must match exactly');
  frame.src = 'vscode-webview://fixture/?extensionId=brian-chang.usb-device-tree';
  frame.checkVisibility = () => false;
  assert.equal(check(true), false, 'hidden tree does not count as foreground');
});

test('selection readiness accepts a source-backed null-owner detail only when the actual selected label is rendered', async () => {
  const targets = [
    { id: 'tree', type: 'iframe', url: 'vscode-webview://tree/?extensionId=brian-chang.usb-device-tree' },
    { id: 'other', type: 'iframe', url: 'vscode-webview://other/?extensionId=unrelated.extension' },
    { id: 'detail', type: 'iframe', url: 'vscode-webview://detail/?extensionId=nullExtensionDescription' },
  ];
  let complete = false;
  let label = 'Wrong fixture';
  const frame = { contentDocument: { get readyState() { return complete ? 'complete' : 'loading'; },
    querySelector: () => ({ get textContent() { return label; } }) },
    getBoundingClientRect: () => ({ width: 700, height: 600 }), checkVisibility: () => true };
  const context = { document: { querySelector: () => frame }, getComputedStyle: () => ({ visibility: 'visible' }) };
  const clientFor = async target => ({ evaluate: expression => target.id === 'detail' ? vm.runInNewContext(expression, context) : false });
  const expected = 'Synthetic controller 1';
  assert.equal(await findDetailTarget(targets, clientFor, expected), null);
  complete = true;
  assert.equal(await findDetailTarget(targets, clientFor, expected), null);
  label = expected;
  assert.equal((await findDetailTarget(targets, clientFor, expected))?.id, 'detail');
  frame.checkVisibility = () => false;
  assert.equal(vm.runInNewContext(detailExpression(expected), context), false);
});
