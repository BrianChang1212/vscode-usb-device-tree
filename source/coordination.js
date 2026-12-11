const { createHash, randomUUID } = require('node:crypto');

// Handles belong to this provider, not to the positional IDs used by the tree renderer.
function createCoordination({ vscode, provider, selected, refresh, open, busy, watch }) {
  const handles = new Map();
  const uncertainNodes = new WeakSet();
  const treeTarget = { id: randomUUID(), label: 'USB devices' };
  function current() {
    const rows = [];
    const visit = (nodes, ancestors = [], ancestorError = false) => {
      for (const node of nodes) {
        const identity = [node.type, node.port, node.instanceId, node.pnpProperties?.instanceId,
          node.symbolicLink, node.driverKeyName, node.serialNumber, node.vendorId, node.productId, node.name, node.product];
        const strong = Boolean(node.instanceId || node.pnpProperties?.instanceId || node.symbolicLink || node.driverKeyName || node.serialNumber);
        const chain = [...ancestors, identity];
        const fingerprint = createHash('sha256').update(JSON.stringify([chain, strong ? null : [provider.generation, node.id]])).digest('hex');
        rows.push({ node, fingerprint });
        const uncertain = ancestorError || Boolean(node.error);
        if (uncertain) uncertainNodes.add(node);
        visit(node.children || [], chain, uncertain);
      }
    };
    visit(provider.allNodes);
    const byFingerprint = new Map();
    for (const row of rows) {
      const matches = byFingerprint.get(row.fingerprint) || [];
      matches.push(row);
      byFingerprint.set(row.fingerprint, matches);
    }
    const byHandle = new Map();
    for (const [id, ref] of handles) {
      const matches = byFingerprint.get(ref.fingerprint) || [];
      if (matches.length !== 1) handles.delete(id);
      else { ref.node = matches[0].node; byHandle.set(ref.fingerprint, [id, ref]); }
    }
    return rows.map(({ node, fingerprint }) => {
      const unique = byFingerprint.get(fingerprint).length === 1;
      let pair = unique && byHandle.get(fingerprint);
      if (!pair) { pair = [randomUUID(), { node, fingerprint }]; handles.set(...pair); }
      return { id: pair[0], label: safeLabel(node), selected: node.id === selected() };
    });
  }
  function safeLabel(node) {
    let value = String(node.product || node.friendlyName || node.name || node.type || 'USB');
    // Friendly strings are untrusted. Paths and identities belong only in original details.
    if (/[\\/]|[\r\n\t]|S-1-5-|USB#/i.test(value)) return String(node.type || 'USB');
    const serial = typeof node.serialNumber === 'string' ? node.serialNumber.trim() : '';
    if (serial) {
      const escaped = serial.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      value = value.replace(new RegExp(escaped, 'gi'), '').replace(/\s+/g, ' ').trim();
    }

    return value.slice(0, 160) || String(node.type || 'USB');
  }
  function summary(node) {
    const hex = value => Number.isInteger(value) && value >= 0 && value <= 65535 ? value.toString(16).padStart(4, '0') : null;
    const port = [node.portName, ...(node.serialPorts || []).map(x => x.portName)].find(x => /^COM\d{1,5}$/.test(x || ''));
    return { type: ['controller', 'hub', 'port', 'device', 'serialPort', 'pnpDevice'].includes(node.type) ? node.type : 'device',
      connected: node.status === 'disconnected' ? false : true, vendorId: hex(node.vendorId), productId: hex(node.productId),
      port: port || null, stale: provider.stale || uncertainNodes.has(node) };
  }
  watch(current);
  return async request => {
    const fail = code => ({ version: 1, status: 'unavailable', code });
    if (vscode.workspace.isTrusted === false) return fail('untrusted');
    if (!request || request.version !== 1) return fail('incompatible');
    if (!['describe', 'query', 'refresh', 'open'].includes(request.action)) return fail('unsupported');
    const devices = current();
    const targets = [{ ...treeTarget, selected: !devices.some(x => x.selected) }, ...devices];
    if (request.action === 'describe') {
      const selector = typeof request.selector === 'string' ? request.selector.trim().toLowerCase() : '';
      return { version: 1, actions: ['query', 'refresh', 'open'].map(id => ({ id, confirm: false, canStop: false })),
        targets: selector ? devices.filter(x => x.label.toLowerCase().includes(selector) || summary(handles.get(x.id).node).port?.toLowerCase() === selector) : targets };
    }
    const target = targets.find(x => x.id === request.target);
    if (!target) return fail('target-unavailable');
    if (busy()) return fail('busy');
    if (request.action === 'refresh') await refresh();
    if (target.id === treeTarget.id) {
      if (request.action === 'open') await vscode.commands.executeCommand('workbench.view.extension.usbDeviceTree');
      return { version: 1, status: provider.stale || !provider.observedAt ? 'unknown' : 'completed', target,
        observedAt: provider.observedAt, summary: request.action === 'open' ? { opened: true }
          : { count: current().length, stale: provider.stale } };
    }
    if (!current().some(x => x.id === request.target)) return fail('target-unavailable');
    const node = handles.get(request.target).node;
    if (request.action === 'open') await open(node);
    return { version: 1, status: provider.stale || uncertainNodes.has(node) ? 'unknown' : 'completed', target,
      observedAt: provider.observedAt || null, summary: request.action === 'open' ? { opened: true } : summary(node) };
  };
}

module.exports = { createCoordination };
