# Changelog

## 0.15.0 — 2026-12-12

- Add versioned AI Center coordination operations with fixed opaque targets and provider-owned confirmation and results.
- Preserve local data boundaries, operation history, strict CSP, and English/Traditional Chinese UI.
- Keep source tests, package checks, isolated installed acceptance, and manual dictation/recording evidence distinct.

## Unreleased

- Add a read-only versioned coordination endpoint for AI Center, with opaque device handles, same-name selection, safe summaries and exact detail opening.
- Reject replaced and previously disconnected targets, preserve uncertainty after scan failures, and allow refreshing a tree before its view is opened.
- Verify synthetic extension-host scenarios. No native helper or JSON schema changes; installed and real-device acceptance are pending.

## 2026-11-07 — 0.14.0 — UI — Linked detail styling and synchronization

- Unified compact detail styling with the topology sidebar while preserving theme support and all four detail categories.
- Refresh open details from the latest topology while retaining the selected physical location, including through controller reordering and search filters.
- Clear live device identity after disconnection and show explicit stale warnings after query failures. Automatic updates do not reveal the detail panel or take focus.
- Treat partial controller and hub failures as unknown/stale, and preserve detail category, focus, and scroll when fresh data arrives.
- Automated tests cover synthetic extension-host and detail-runtime fixtures. The user confirmed the installed VS Code interface passed actual acceptance on 2026-11-07.

## 2026-10-21 — 0.13.0 — UI — Dark USB workbench

- Redesigned the USB topology sidebar as a compact dark workbench with controller, hub, and port rows, search, and expand/collapse controls.
- Redesigned device details with a summary and Physical Port, USB Device, Windows PnP, and Raw Data tabs.
- Preserved refresh, pause/resume, connection-change highlights, selection, and XML export in the new layout.

## 2026-10-19 — 0.12.0 — Feature — Expand visible USB tree

- Added an **Expand All** action to the USB Devices view title. It expands the currently visible branches, including filtered search results.

## 2026-10-14 — 0.11.1 — Fix — English interface text

- Translated Details headings, field labels, status values, and related tree and command messages into English.
- Updated existing UI expectations and the package version for the next extension release.

## 2026-10-14 — 0.11.0 — Feature — PnP and USB4 detail coverage

- Added the present USB4 host router and its PnP children without claiming USB4 ports that the USB 3.x hub queries cannot supply.
- Added the PnP descendant tree under non-hub USB devices, with instance ID based COM deduplication.
- Added available container IDs, power states, hardware and driver properties, verified INF and service binary paths, and device interface paths to details and project XML snapshots.
- Confirmed controller and root-port data, COM attribution, and PnP relationships on the tested host. Raw device reports remain local. The implemented functionality meets the agreed scope.

## 2026-10-14 — 0.10.1 — UI — Extension icon and documentation

- Added a dedicated USB topology icon for the VS Code extension listing. A controller node and three branches on a dark background represent the controller, hub, and ports.
- Displayed the same extension icon at the beginning of the README.
- Simplified installation and error-reporting guidance shown to users, without requiring a separate query tool or its version.

## 2026-10-14 — 0.10.0 — Feature — USB change notifications and port colors

- The Windows x64 native helper listens for USB device-interface arrival and removal notifications and requests an earlier refresh. Timed polling while the view is visible remains a fallback.
- Changes are determined by comparing the state of the same physical port across successful queries. Newly connected ports briefly appear green; disconnected ports briefly appear red. The color returns to the theme color after about 1.8 seconds. The initial scan and failed queries do not show connection-change colors.
- The user manually confirmed that connection-change refresh and colors meet the requested behavior.

## 2026-10-14 — 0.9.2 — Fix — Manual refresh

- Fixed an error when the manual refresh command received a `null` argument after first opening the USB view. The user manually confirmed that refresh works.

## 2026-10-13 — Feature — Initial Windows USB topology

- Added a project-built Windows x64 native helper to query controllers, hubs, physical ports, and devices, with search, details, automatic refresh, and project-specific XML snapshots.
- If an individual controller query fails, data from available controllers is retained. If all queries fail, the last successful snapshot remains visible and is marked stale.
