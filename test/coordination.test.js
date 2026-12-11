const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');


test('public labels omit a known serial embedded in product text without hiding normal product names', async t => {
  for (const name of ['Camera SYNTHETIC-A', 'Camera synthetic-a edition']) {
    const app = host(t); await app.scan(topology('SYNTHETIC-A', name));
    const description = await app.call({ version: 1, action: 'describe' });
    assert.doesNotMatch(JSON.stringify(description), /synthetic-a/i);
    const target = description.targets.find(item => item.label.includes('Camera'));
    assert.ok(target);
    const result = await app.call({ version: 1, action: 'query', target: target.id });
    assert.doesNotMatch(JSON.stringify(result), /synthetic-a/i);
    assert.equal(result.status, 'completed');
    const again = await app.call({ version: 1, action: 'describe' });
    assert.equal(again.targets.find(item => item.label.includes('Camera')).id, target.id);
  }
  const app = host(t); await app.scan(topology('SYNTHETIC-A', 'Camera Model 1234'));
  const description = await app.call({ version: 1, action: 'describe', selector: 'Camera Model 1234' });
  assert.equal(description.targets[0].label, 'Camera Model 1234');
});

function topology(serial = 'SYNTHETIC-A', name = 'Camera') {
  return { controllers: [{ type: 'controller', name: 'Host', instanceId: 'PCI\\SYNTHETIC', ports: [
    { type: 'port', port: 1, status: 'connected', children: [{ type: 'device', product: name,
      vendorId: 0x1234, productId: 0x5678, serialNumber: serial, instanceId: `USB\\${serial}` }] },
  ] }] };
}

function host(t) {
  const commands = new Map(); let next, provider, detail;
  class EventEmitter {
    constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return { dispose() {} }; }; }
    fire(x) { for (const fn of this.listeners) fn(x); } dispose() {}
  }
  const vscode = { EventEmitter, ViewColumn: { Beside: 2 }, ProgressLocation: { Window: 10 },
    Uri: { joinPath: (...xs) => xs.join('/') },
    window: {
      registerWebviewViewProvider(_id, p) { provider = p; return { dispose() {} }; },
      createWebviewPanel() { detail = { webview: { asWebviewUri: x => x, onDidReceiveMessage() {} }, onDidDispose() {}, reveal() {} }; return detail; },
      withProgress(_o, run) { return run(); }, showErrorMessage() {},
    },
    workspace: { isTrusted: true, getConfiguration() { return { get: (_k, fallback) => fallback }; }, onDidChangeConfiguration() { return { dispose() {} }; } },
    commands: { registerCommand(id, run) { commands.set(id, run); return { dispose() {} }; }, executeCommand(id, ...args) { return Promise.resolve(commands.get(id)?.(...args)); } },
  };
  const load = Module._load;
  Module._load = function(request, parent, main) {
    if (request === 'vscode') return vscode;
    if (request === './native' && parent.filename.endsWith('extension.js')) return { queryUsbTopology: async () => { if (next instanceof Error) throw next; return next; } };
    return load.call(this, request, parent, main);
  };
  delete require.cache[require.resolve('../source/extension')];
  let extension;
  try { extension = require('../source/extension'); } finally { Module._load = load; }
  const context = { extensionPath: 'fixture', extensionUri: 'fixture', subscriptions: [] };
  extension.activate(context);
  t.after(() => context.subscriptions.forEach(x => x.dispose?.()));
  return {
    call: request => commands.get('usbDeviceTree.coordinate')(request),
    next(value) { next = value; },
    async scan(value) { next = value; await commands.get('usbDeviceTree.refresh')(); },
    get html() { return detail?.webview.html; }, get selected() { return provider.selectedId; },
  };
}

test('public coordination searches devices, exposes safe observations and opens exact details', async t => {
  const app = host(t); await app.scan(topology());
  const description = await app.call({ version: 1, action: 'describe', selector: 'Camera' });
  assert.equal(description.targets.length, 1);
  const target = description.targets[0];
  assert.doesNotMatch(JSON.stringify(description), /SYNTHETIC-A|USB\\|PCI\\|0\.0/);
  const result = await app.call({ version: 1, action: 'query', target: target.id });
  assert.equal(result.status, 'completed'); assert.equal(result.summary.vendorId, '1234');
  assert.equal(result.summary.productId, '5678'); assert.ok(result.observedAt);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC-A|serialNumber|instanceId/);
  const opened = await app.call({ version: 1, action: 'open', target: target.id });
  assert.equal(opened.status, 'completed'); assert.match(app.html, /Camera/);
});

test('coordination can refresh an initially unopened tree without selecting a nonexistent device', async t => {
  const app = host(t);
  const list = (await app.call({ version: 1, action: 'describe' })).targets.find(x => x.selected);
  assert.ok(list);
  assert.equal((await app.call({ version: 1, action: 'query', target: list.id })).status, 'unknown');
  app.next(topology());
  const result = await app.call({ version: 1, action: 'refresh', target: list.id });
  assert.equal(result.status, 'completed'); assert.equal(result.summary.count, 2);
});

test('replacing a device at the same topology position invalidates the original target', async t => {
  const app = host(t); await app.scan(topology());
  const old = (await app.call({ version: 1, action: 'describe', selector: 'Camera' })).targets[0];
  await app.scan(topology('SYNTHETIC-B'));
  const result = await app.call({ version: 1, action: 'open', target: old.id });
  assert.equal(result.status, 'unavailable'); assert.equal(app.html, undefined);
  const current = (await app.call({ version: 1, action: 'describe', selector: 'Camera' })).targets[0];
  assert.notEqual(current.id, old.id);
});

test('observed disconnect invalidates handles even if the same device reconnects before the next request', async t => {
  const app = host(t); await app.scan(topology());
  const old = (await app.call({ version: 1, action: 'describe', selector: 'Camera' })).targets[0];
  const disconnected = topology(); disconnected.controllers[0].ports[0].children = [];
  await app.scan(disconnected); await app.scan(topology());
  assert.equal((await app.call({ version: 1, action: 'query', target: old.id })).status, 'unavailable');
});

test('same-name devices stay separate targets and failed refresh preserves stale observations', async t => {
  const app = host(t); const pair = topology();
  pair.controllers[0].ports.push({ type: 'port', port: 2, status: 'connected', children: [
    { type: 'device', product: 'Camera', vendorId: 0x1234, productId: 0x5678, serialNumber: 'SYNTHETIC-B' },
  ] });
  await app.scan(pair);
  const rows = (await app.call({ version: 1, action: 'describe', selector: 'Camera' })).targets;
  assert.equal(rows.length, 2); assert.notEqual(rows[0].id, rows[1].id);
  await app.scan(Object.assign(new Error('synthetic failure'), { code: 'PROCESS_TIMEOUT' }));
  const result = await app.call({ version: 1, action: 'query', target: rows[0].id });
  assert.equal(result.status, 'unknown'); assert.equal(result.summary.stale, true);
});

test('a device beneath a failed ancestor is not presented as a fresh successful observation', async t => {
  const app = host(t); const partial = topology();
  partial.controllers[0].error = 'synthetic enumeration failure'; partial.partialFailures = 1;
  await app.scan(partial);
  const target = (await app.call({ version: 1, action: 'describe', selector: 'Camera' })).targets[0];
  const result = await app.call({ version: 1, action: 'query', target: target.id });
  assert.equal(result.status, 'unknown'); assert.equal(result.summary.stale, true);
});

test('a strongly identified device remains the same target after controller reordering', async t => {
  const app = host(t); await app.scan(topology());
  const target = (await app.call({ version: 1, action: 'describe', selector: 'Camera' })).targets[0];
  const reordered = topology(); reordered.controllers.unshift({ type: 'controller', name: 'Other host', instanceId: 'PCI\\OTHER-SYNTHETIC', ports: [] });
  await app.scan(reordered);
  const result = await app.call({ version: 1, action: 'query', target: target.id });
  assert.equal(result.status, 'completed'); assert.equal(result.target.id, target.id);
});
