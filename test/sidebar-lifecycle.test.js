const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { AutoRefreshScheduler } = require('../source/auto-refresh');

const topology = () => ({ controllers: [{ type: 'controller', name: 'Synthetic controller', ports: [] }] });
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup({ automatic = false } = {}) {
  const commands = new Map();
  const pendingTimers = new Map();
  const counts = { registrations: 0, queries: 0, visibilityListeners: 0, messageListeners: 0 };
  let query = async () => topology();
  let registration;
  let receiver;
  let document = { serial: 1, search: '', expanded: [], selected: '', scroll: 0 };
  let serial = 1;
  let suspended = false;
  const visibility = new Set();
  const posts = [];
  class EventEmitter {
    constructor() { this.listeners = new Set(); this.event = listener => {
      this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) };
    }; }
    fire(value) { for (const listener of this.listeners) listener(value); }
    dispose() { this.listeners.clear(); }
  }
  const view = {
    visible: false,
    onDidChangeVisibility(listener) {
      counts.visibilityListeners++;
      visibility.add(listener);
      return { dispose: () => visibility.delete(listener) };
    },
    webview: {
      html: '', cspSource: 'vscode-resource:', asWebviewUri: uri => uri,
      onDidReceiveMessage(listener) { counts.messageListeners++; receiver = listener; },
      postMessage(message) {
        posts.push(message);
        if (message.type === 'state') {
          document.search = message.query;
          if (message.selectedId !== undefined) document.selected = message.selectedId;
        }
        if (message.type === 'expandAll') document.expanded = ['0'];
        return Promise.resolve(true);
      },
    },
  };
  const vscode = {
    EventEmitter, ViewColumn: { Beside: 2 }, ProgressLocation: { Window: 1 },
    Uri: { joinPath: (...parts) => parts.join('/') },
    env: { language: 'en' },
    window: {
      registerWebviewViewProvider(id, provider, options) {
        counts.registrations++;
        registration = { id, provider, options };
        return { dispose() {} };
      },
      createWebviewPanel() {
        return { webview: { asWebviewUri: value => value, onDidReceiveMessage() {} }, onDidDispose() {}, reveal() {} };
      },
      withProgress: async (_options, work) => work(),
      showErrorMessage: async () => {},
    },
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => key === 'autoRefreshEnabled' ? automatic : fallback }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    commands: {
      registerCommand(id, action) { commands.set(id, action); return { dispose() {} }; },
      executeCommand(id, ...args) { return Promise.resolve(commands.get(id)?.(...args)); },
    },
  };
  const originalLoad = Module._load;
  const entry = require.resolve('../source/extension');
  delete require.cache[entry];
  Module._load = function load(request, parent, isMain) {
    if (request === 'vscode') return vscode;
    if (parent?.filename === entry && request === './native') return {
      queryUsbTopology: async () => { counts.queries++; return query(); },
    };
    if (parent?.filename === entry && request === './device-watch') return {
      DeviceChangeWatcher: class { start() {} stop() {} dispose() {} },
    };
    if (parent?.filename === entry && request === './auto-refresh') return {
      AutoRefreshScheduler: class extends AutoRefreshScheduler {
        constructor(refresh) {
          super(refresh, {
            setTimeoutImpl(callback) { const token = {}; pendingTimers.set(token, callback); return token; },
            clearTimeoutImpl(token) { pendingTimers.delete(token); },
          });
        }
      },
    };
    return originalLoad.call(this, request, parent, isMain);
  };
  let extension;
  try { extension = require(entry); } finally { Module._load = originalLoad; }
  const context = { extensionPath: 'synthetic-extension', extensionUri: 'synthetic-extension', subscriptions: [] };
  extension.activate(context);
  registration.provider.resolveWebviewView(view);
  function setVisible(visible) {
    if (visible && suspended) {
      document = { ...document, serial: ++serial, expanded: [...document.expanded], scroll: 0 };
      suspended = false;
    }
    view.visible = visible;
    for (const listener of visibility) listener({ visible });
    if (!visible && !registration.options?.webviewOptions?.retainContextWhenHidden) suspended = true;
  }
  return {
    counts, posts, view, commands, pendingTimers,
    get document() { return document; },
    provider: registration.provider.provider, treeView: registration.provider,
    send: message => receiver(message), setVisible,
    setQuery: value => { query = value; },
    dispose: () => { for (const disposable of context.subscriptions) disposable.dispose?.(); },
  };
}

test('hidden tree changes update the host without UI work and return publishes the latest state', () => {
  const env = setup();
  try {
    env.setVisible(true);
    env.provider.setTopology(topology());
    env.setVisible(false);
    const posted = env.posts.length;
    env.provider.setTopology({ controllers: [{ type: 'controller', name: 'Updated synthetic controller', ports: [] }] });
    env.send({ type: 'search', query: 'updated' });
    assert.equal(env.posts.length, posted);
    assert.equal(env.provider.searchQuery, 'updated');
    env.setVisible(true);
    const shown = env.posts.at(-1);
    assert.equal(shown.query, 'updated');
    assert.match(shown.nodes[0].label, /Updated synthetic controller/);
    assert.equal(env.counts.queries, 0);
  } finally { env.dispose(); }
});

test('disposed USB presentation no longer posts UI updates', () => {
  const env = setup();
  env.setVisible(true);
  env.dispose();
  const posted = env.posts.length;
  env.treeView.update();
  assert.equal(env.posts.length, posted);
});

test('switching away and back preserves the USB document, scroll, search and tree interaction state', () => {
  const env = setup();
  try {
    env.provider.setTopology(topology());
    env.setVisible(true);
    env.send({ type: 'search', query: 'synthetic' });
    env.commands.get('usbDeviceTree.expandAll')();
    env.send({ type: 'select', id: '0' });
    env.document.selected = '0';
    env.document.scroll = 120;
    const before = structuredClone(env.document);
    for (let i = 0; i < 3; i++) { env.setVisible(false); env.setVisible(true); }
    assert.deepEqual(env.document, before);
    assert.deepEqual(env.counts, { registrations: 1, queries: 0, visibilityListeners: 1, messageListeners: 1 });
  } finally { env.dispose(); }
});

test('manual-mode switching does not query USB while an explicit refresh still works', async () => {
  const env = setup();
  try {
    for (let i = 0; i < 3; i++) { env.setVisible(true); env.setVisible(false); }
    await flush();
    assert.equal(env.counts.queries, 0);
    assert.equal(env.pendingTimers.size, 0);
    await env.commands.get('usbDeviceTree.refresh')();
    assert.equal(env.counts.queries, 1);
    assert.equal(env.provider.allNodes.length, 1);
  } finally { env.dispose(); }
});

test('automatic returns share an in-flight query and stop scheduling when hidden', async () => {
  const env = setup({ automatic: true });
  let finish;
  env.setQuery(() => new Promise(resolve => { finish = resolve; }));
  try {
    env.setVisible(true);
    await flush();
    env.setVisible(false);
    assert.equal(env.pendingTimers.size, 0);
    env.setVisible(true);
    await flush();
    assert.equal(env.counts.queries, 1);
    finish(topology());
    await flush();
    assert.equal(env.pendingTimers.size, 1);
    const posted = env.posts.length;
    env.setVisible(false);
    assert.equal(env.pendingTimers.size, 0);
    assert.equal(env.posts.length, posted);
  } finally { env.dispose(); }
});

test('pause and resume keep their existing visibility-controlled refresh behavior', async () => {
  const env = setup({ automatic: true });
  try {
    env.setVisible(true);
    await flush();
    await env.commands.get('usbDeviceTree.pauseAutoRefresh')();
    const pausedCount = env.counts.queries;
    assert.equal(env.pendingTimers.size, 0);
    env.setVisible(false);
    env.setVisible(true);
    await flush();
    assert.equal(env.counts.queries, pausedCount);
    await env.commands.get('usbDeviceTree.resumeAutoRefresh')();
    assert.equal(env.counts.queries, pausedCount + 1);
    assert.equal(env.pendingTimers.size, 1);
  } finally { env.dispose(); }
});
