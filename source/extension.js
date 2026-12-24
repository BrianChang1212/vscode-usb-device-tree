const vscode = require('vscode');
const { createCoordination } = require('./coordination');
const path = require('node:path');

const { AutoRefreshScheduler } = require('./auto-refresh');
const { createAutoRefreshPauseState } = require('./auto-refresh-pause');
const { DetailsPanel } = require('./detail');
const { TransientHighlights } = require('./device-changes');
const { DeviceChangeWatcher } = require('./device-watch');
const { englishT, translator } = require('./l10n');
const { queryUsbTopology } = require('./native');
const { isAutomaticRefresh, viewStatus } = require('./refresh-status');
const { createSnapshot, exportSnapshot } = require('./snapshot');
const { filterTreeNodes, toTreeNodes } = require('./tree');
const { UsbTreeWebview } = require('./webview-tree');

class UsbDeviceTreeProvider {
  constructor(highlights, t = englishT) {
    this.highlights = highlights;
    this.t = t;
    this.nodes = [];
    this.allNodes = [];
    this.nodesById = new Map();
    this.stale = false;
    this.staleReason = undefined;
    this.partialFailures = 0;
    this.searchQuery = '';
    this.generation = 0;
    this.observedAt = null;
    this.onDidChangeTreeDataEmitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;
  }

  setTopology(topology) {
    const nextNodes = toTreeNodes(topology.controllers, '', this.t);
    this.highlights?.apply(this.allNodes, nextNodes);
    this.allNodes = nextNodes;
    this.generation++;
    this.observedAt = new Date().toISOString();
    this.nodes = filterTreeNodes(this.allNodes, this.searchQuery);
    this.rebuildNodeMap();
    this.stale = false;
    this.staleReason = undefined;
    this.partialFailures = topology.partialFailures || 0;
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  setSearchQuery(query) {
    this.searchQuery = query;
    this.nodes = filterTreeNodes(this.allNodes, query);
    this.rebuildNodeMap();
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }

  rebuildNodeMap() {
    this.nodesById.clear();
    const visit = (nodes) => {
      for (const node of nodes) {
        this.nodesById.set(node.id, node);
        visit(node.children);
      }
    };
    visit(this.allNodes);
  }

  markStale(reason) {
    this.stale = true;
    this.staleReason = reason;
    this.onDidChangeTreeDataEmitter.fire(undefined);
  }
}

function friendlyError(error, t = englishT) {
  switch (error.code) {
    case 'UNSUPPORTED_PLATFORM': return t('USB Device Tree currently supports Windows x64.');
    case 'NATIVE_NOT_FOUND': return t('The bundled USB topology helper was not found. Reinstall the extension.');
    case 'PROCESS_TIMEOUT': return t('USB topology query timed out; keeping the last successful data.');
    case 'OUTPUT_TOO_LARGE':
    case 'TOO_MANY_NODES': return t('USB topology exceeded the size limit; keeping the last successful data.');
    case 'MALFORMED_JSON':
    case 'INVALID_TOPOLOGY': return t('The USB topology helper returned invalid data; keeping the last successful data.');
    default: return t('Could not update the USB device tree; keeping the last successful data.');
  }
}

function activate(context) {
  const t = translator(vscode);
  const highlights = new TransientHighlights(() => {
    provider.onDidChangeTreeDataEmitter.fire(undefined);
  });
  const provider = new UsbDeviceTreeProvider(highlights, t);
  const detailsPanel = new DetailsPanel(vscode, context.subscriptions, context.extensionUri);
  const treeView = new UsbTreeWebview(vscode, context.extensionUri, provider, highlights, (action) => {
    const command = action === 'expand' ? 'expandAll' : action === 'pause'
      ? (pauseState.paused ? 'resumeAutoRefresh' : 'pauseAutoRefresh')
      : action === 'export' ? 'exportSnapshot' : action;
    void vscode.commands.executeCommand(`usbDeviceTree.${command}`);
  });
  const autoRefresh = new AutoRefreshScheduler(
    () => vscode.commands.executeCommand('usbDeviceTree.refresh', { automatic: true }),
  );
  const watcher = new DeviceChangeWatcher(path.join(context.extensionPath,
    'native', 'bin', 'win32-x64', 'usb-topology.exe'),
  () => vscode.commands.executeCommand('usbDeviceTree.refresh', { automatic: true }));
  const pauseState = createAutoRefreshPauseState();
  let lastSuccessfulSnapshot;
  let refreshing = false;
  let selectedRoute;
  let selectedPort;
  let selectedSnapshot;

  function detailState(node) {
    const staleReason = provider.staleReason || (node.error
      ? t('USB location query failed; showing last successful data. Details: {0}', node.error) : undefined);
    return { ...node, staleReason };
  }

  function nodeKey(node) {
    if (node.type === 'port') return `port:${node.port}`;
    return `${node.type}:${node.instanceId || node.pnpProperties?.instanceId
      || node.symbolicLink || node.driverKeyName || node.name || node.portName || node.label}`;
  }

  function rememberSelection(node) {
    treeView.selectedId = node.id;
    selectedPort = node.port;
    selectedSnapshot = node;
    selectedRoute = [];
    for (let item = node; item; item = provider.nodesById.get(item.parentId)) {
      selectedRoute.unshift(nodeKey(item));
    }
  }

  function refreshDetails() {
    if (!selectedRoute) return;
    let nodes = provider.allNodes;
    let selected;
    let failedAncestor;
    for (const key of selectedRoute) {
      const matches = nodes.filter(node => nodeKey(node) === key);
      selected = matches.length === 1 ? matches[0] : undefined;
      if (!selected) break;
      if (selected.error) { failedAncestor = selected; break; }
      nodes = selected.children;
    }
    if (failedAncestor) {
      treeView.selectedId = '';
      detailsPanel.update({ ...selectedSnapshot, staleReason: detailState(failedAncestor).staleReason });
      return;
    }
    treeView.selectedId = selected?.id || '';
    if (selected) {
      selectedSnapshot = selected;
      detailsPanel.update(detailState(selected));
    }
    else detailsPanel.update({ status: 'disconnected', port: selectedPort, staleReason: provider.staleReason,
      label: t('Selected USB location is disconnected.'),
      detailText: 'Status: disconnected' });
  }

  context.subscriptions.push({ dispose: () => autoRefresh.stop() }, watcher,
    { dispose: () => highlights.dispose() },
    vscode.window.registerWebviewViewProvider('usbDeviceTree.devices', treeView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    treeView, provider.onDidChangeTreeDataEmitter,
    provider.onDidChangeTreeData(() => updateMessage()));

  treeView.onDidChangeVisibility(({ visible }) => {
    if (visible && isAutoRefreshEnabled()) {
      void vscode.commands.executeCommand('usbDeviceTree.refresh', { automatic: true });
    }
    syncAutoRefresh();
  }, undefined, context.subscriptions);
  treeView.onDidChangeSelection(({ selection }) => {
    if (selection[0]) {
      rememberSelection(selection[0]);
      detailsPanel.show(detailState(selection[0]));
    }
  }, undefined, context.subscriptions);

  context.subscriptions.push(
    vscode.commands.registerCommand('usbDeviceTree.coordinate', createCoordination({
      vscode, provider, selected: () => treeView.selectedId, busy: () => refreshing,
      watch: listener => context.subscriptions.push(provider.onDidChangeTreeData(listener)),
      refresh: () => vscode.commands.executeCommand('usbDeviceTree.refresh'),
      open: async node => { rememberSelection(node); provider.setSearchQuery(''); detailsPanel.show(detailState(node)); treeView.update(); },
    })),
    vscode.commands.registerCommand('usbDeviceTree.expandAll', async () => {
      treeView.expandAll();
    }),
    vscode.commands.registerCommand('usbDeviceTree.refresh', async (options = {}) => {
      if (refreshing) return;
      const automatic = isAutomaticRefresh(options);
      refreshing = true;
      const readTopology = async () => {
        try {
          const topology = await queryUsbTopology(context.extensionPath);
          const snapshot = createSnapshot(topology);
          provider.setTopology(topology);
          refreshDetails();
          lastSuccessfulSnapshot = snapshot;
          updateMessage();
        } catch (error) {
          provider.markStale(friendlyError(error, t));
          refreshDetails();
          updateMessage();
          if (!automatic) await vscode.window.showErrorMessage(friendlyError(error, t));
        }
      };
      try {
        if (automatic) await readTopology();
        else await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Window, title: t('Querying USB device tree') }, readTopology,
        );
      } finally {
        refreshing = false;
        syncAutoRefresh();
      }
    }),
    vscode.commands.registerCommand('usbDeviceTree.pauseAutoRefresh', () => {
      pauseState.pause();
      syncAutoRefresh();
    }),
    vscode.commands.registerCommand('usbDeviceTree.resumeAutoRefresh', async () => {
      pauseState.resume();
      if (treeView.visible) await vscode.commands.executeCommand('usbDeviceTree.refresh', { automatic: true });
      syncAutoRefresh();
    }),
    vscode.commands.registerCommand('usbDeviceTree.search', async () => {
      const query = await vscode.window.showInputBox({
        ignoreFocusOut: true,
        prompt: t('Search USB node names, ports, status, or device details'),
        value: provider.searchQuery,
      });
      if (query === undefined) return;
      provider.setSearchQuery(query);
      updateMessage();
    }),
    vscode.commands.registerCommand('usbDeviceTree.exportSnapshot', async () => {
      if (!lastSuccessfulSnapshot) {
        await vscode.window.showWarningMessage(t('Query the USB device tree before exporting XML.'));
        return;
      }
      try {
        const saved = await exportSnapshot(vscode, lastSuccessfulSnapshot);
        if (saved) await vscode.window.showInformationMessage(t('USB Device Tree XML snapshot exported.'));
      } catch {
        await vscode.window.showErrorMessage(t('Could not export the USB XML snapshot.'));
      }
    }),
  );

  const configSubscription = vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('usbDeviceTree.autoRefreshEnabled')
      || event.affectsConfiguration('usbDeviceTree.refreshIntervalSeconds')) syncAutoRefresh();
  });
  context.subscriptions.push(configSubscription);
  syncAutoRefresh();

  function isAutoRefreshEnabled() {
    return vscode.workspace.getConfiguration('usbDeviceTree').get('autoRefreshEnabled', true)
      && !pauseState.paused;
  }

  function syncAutoRefresh() {
    const config = vscode.workspace.getConfiguration('usbDeviceTree');
    if (isAutoRefreshEnabled() && treeView.visible) {
      autoRefresh.start(config.get('refreshIntervalSeconds', 5) * 1000);
      if (process.platform === 'win32' && process.arch === 'x64') watcher.start();
    } else {
      autoRefresh.stop();
      watcher.stop();
    }
    void vscode.commands.executeCommand('setContext', 'usbDeviceTree.autoRefreshPaused', pauseState.paused);
    treeView.paused = pauseState.paused;
    treeView.running = autoRefresh.running;
    updateMessage();
  }

  function updateMessage() {
    treeView.message = viewStatus({
      searchEmpty: Boolean(provider.searchQuery.trim() && provider.nodes.length === 0),
      stale: provider.stale,
      staleReason: provider.staleReason,
      partialFailures: provider.partialFailures,
      autoRefreshRunning: autoRefresh.running,
      intervalSeconds: vscode.workspace.getConfiguration('usbDeviceTree').get('refreshIntervalSeconds', 5),
      visible: treeView.visible,
      enabled: isAutoRefreshEnabled(),
      t,
    });
    treeView.update();
  }
}

function deactivate() {}

module.exports = { UsbDeviceTreeProvider, activate, deactivate, friendlyError };
