# VS Code USB Device Tree

Delivery record (2026-12-24): raw verification receipts and screenshots under docs/verification remain local-only and are not part of this source commit. No Marketplace publication is included. Basic daily switching does not establish full-load latency or long-term memory use.

Coordination release 0.15.0 adds versioned local operations for AI Center. The release passed source tests, package checks and isolated installed fixture acceptance; these remain separate evidence layers. Real Windows dictation and real recording remain manual acceptance; fixture results do not establish either. See the existing coordination sections below.

> **Coordination development (2026-12-12):** the local versioned `usbDeviceTree.coordinate` command supports describe, query, refresh and open. Target handles are opaque and invalidated after observed disconnection or identity changes. Summaries expose only display data, connection state, VID/PID and COM names; raw serial numbers and device paths stay in this extension. Source, packaged payload and isolated installed checks passed, including readonly native enumeration; broad physical-topology coverage remains manual.

![USB Device Tree extension icon](resources/extension-icon.png)

A Windows x64 extension that shows USB host controllers, root hubs, downstream hubs, physical ports, and connected devices in VS Code. Install the VSIX to use it; no separate query tool is required.

The bundled native helper queries the topology through Windows USB device interfaces and read-only USB IOCTL operations, then emits UTF-8 JSON. The extension provides search, detailed information, refresh, and XML snapshots. If one node cannot be queried, the tree retains that node with its error status. If a refresh fails, the last successful tree remains visible.

## Sidebar switching source checks

Version 0.15.2. Restarting auto-refresh during a pending scan now leaves only one polling timer.

The 0.15.1 sidebar lifecycle change retains its renderer context while hidden, keeping the same document and scroll position during extension switching. Existing search, expanded branches and selection continue to use their existing state. Visibility still controls automatic refresh and device watching; manual refresh, pause/resume and in-flight query suppression are unchanged.

Six synthetic fake-host lifecycle tests cover retained documents and scroll, zero hidden state messages, current cached state on return without another query, and no state messages after disposal. The final complete source suite passes 115/115 tests. These checks model host lifecycle behavior; they do not establish real VS Code frame latency, memory cost or physical USB support. Version 0.15.1 has been packaged and installed; two basic daily switching cycles passed. No native helper build or hardware test was performed.

### Isolated source switching probe

`node tools/verify-switching.cjs NEW_WORKSPACE_SCRATCH_RUN_DIR [SOURCE_ROOT]` launches an isolated Extension Development Host with actual VS Code APIs and source/resources. Before activation, its generated probe replaces only the USB native-query and device-watcher imports with synthetic implementations; it refuses activation if either replacement is missing. Automatic refresh is disabled, and the report requires exactly one synthetic query and zero watcher starts. The production extension has no test hook.

The probe switches between Explorer and USB six times (first cycle warmup), checks actual sidebar foreground and its visible owning tree iframe, then observes two renderer callbacks and retained document/search/expansion/selection/scroll state. It separately clears search to verify saved expansion. Output must be a new directory under the workspace `.scratch/run/`; isolated profile, logs, source/resource hashes, counters, records and owned-process cleanup remain there. `USB_SWITCH_EXPECT_PRESERVED=0` permits a non-retaining baseline to record document loss. This is a source-backed synthetic UI check, not packaged-install acceptance, physical USB validation, pure frame latency or a memory benchmark. Nine helper tests pass. The first two GUI attempts timed out before cycles in foreground and selection-detail observation; both are preserved. The observer now supports overlay-mounted sidebar frames and source-backed detail panels labelled `nullExtensionDescription`, requiring a visible, fully loaded detail heading that exactly matches the clicked synthetic node. The corrected source-backed probe subsequently passed six switches with synthetic native-query and watcher implementations. This remains separate from ordinary VSIX native or physical USB acceptance.

## Features

- Shows the controller → hub → physical port topology, including disconnected ports. Connected device and downstream hub information appears on the physical port row to avoid duplicate levels.
- Uses a dark USB topology panel with compact controller, hub, and port rows. The details panel shows a device summary and separate Physical Port, USB Device, Windows PnP, and Raw Data tabs.
- Shows device and hub descriptors, USB and device versions, VID/PID, manufacturer/product/serial strings, BOS capabilities, and available configuration descriptors.
- Decodes configuration, interface, and endpoint descriptors; estimates maximum configuration current; and retains raw hexadecimal data.
- Shows supported USB protocols, SuperSpeed capabilities, user-connectable and debug capabilities, Type-C information, and companion port information for each port.
- Shows available Windows PnP information: device description, manufacturer, service, friendly name, location, instance ID, driver key, class/GUID, enumerator, status/problem codes, container ID, power state, device interface paths, and verified driver INF and binary paths. Present PnP descendants appear below their USB device.
- Lists USB4 host routers and their present PnP children separately from USB 3.x controller and hub ports.
- Finds `COM*` serial ports within each USB device's PnP subtree. Port and device labels, serial-port child nodes, and details show the port number, friendly name, source instance ID, and service name.
- Supports search, manual refresh, automatic refresh while the view is visible, and pause/resume controls. USB device-interface changes trigger an earlier refresh; polling every five seconds remains as a fallback. After a successful query, a connected physical port briefly turns green and a disconnected one briefly turns red, then returns to the theme color after about 1.8 seconds. The initial scan and failed queries do not show connection-change colors.
- Expands every visible branch from the USB Devices view title. While search is active, only the filtered results are expanded.
- Exports the project's `<UsbDeviceTreeSnapshot version="1">` XML format.
- Limits query time, output size, node count, and tree depth.

## Supported platforms

- Windows x64 with VS Code `^1.90.0`.
- ARM64 and other operating systems are currently unsupported.
- Available topology and detail fields depend on what Windows, the controller, hub, and device report. The extension does not invent missing information.
- Available detail fields are listed in [Detail coverage](docs/detail-coverage.md). The implemented functionality meets the agreed scope.

## Usage

1. Install the VSIX and open **USB Device Tree** in the VS Code Activity Bar on Windows x64.
2. Click Refresh or wait for automatic refresh while the view is visible.
3. Select a node to inspect the available details, or use Search to locate a device or port.
4. Use **Expand all** or **Collapse** in the USB Devices panel to change the visible tree. The view title also provides **Expand All**.
5. Run **USB Device Tree: Export XML Snapshot** to save the most recent successful snapshot.

After a failed refresh, the view marks the retained data as stale. XML export is unavailable until a query has succeeded.

An open detail panel follows the selected physical location through manual and automatic refreshes without taking focus. Disconnecting a device clears its live identity; reconnecting or replacing it updates the details. If the location disappears, the panel shows a disconnected message. Query failures retain the last successful details with an explicit stale warning instead of reporting a disconnection.

Partial controller or hub query failures also retain selected details as stale. Background updates preserve the selected detail category, keyboard focus, and scroll position using a bundled runtime restricted by a per-panel script nonce.

## Development, testing, and VSIX packaging

Requirements: Node.js 24, npm, Visual Studio 2022 C++ x64 Build Tools, and the Windows SDK.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build:native
npm.cmd run package:verify
```

`npm run package:verify` runs `vscode:prepublish` to build `native/bin/win32-x64/usb-topology.exe`, then creates a local VSIX at `release/usb-device-tree.vsix`. The VSIX contains the compiled helper, so users do not need development tools. Each controller is queried separately: if one times out, other controllers can still update and the failed controller shows an error. If all controllers fail, the last successful data remains visible. A Windows x64 native build and package-content check do not establish that every physical hub topology has been verified.

## Documentation

- [Changelog](docs/changelog.md): version history and manual verification records.
- [Detail coverage](docs/detail-coverage.md): available fields and current scope.
- [Contributing](CONTRIBUTING.md), [Security](SECURITY.md), and [License](LICENSE).
