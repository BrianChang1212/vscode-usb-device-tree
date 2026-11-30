# 20261013_VSCode_USB_Device_Tree — Agent Instructions

Parent rules come from the workspace root `AGENTS.md`, which preflight loads level by level along the path. This file records only rules specific to this project. Project status and verification results belong in `README.md`.

## Purpose

A VS Code extension for Windows x64. A bundled native helper queries the USB topology through Windows USB device interfaces and read-only USB IOCTLs, and VS Code shows controllers, hubs, physical ports, and devices, with search, details, refresh, and XML snapshot export.

## Red lines

- Do not add third-party USB tree tools, their executables, or their proprietary report formats as runtime dependencies (`CONTRIBUTING.md`).
- The native enumerator reads data only through public Windows device interfaces and USB IOCTLs. Keep the limits on run time, output size, node count, and depth. Do not infer data a device does not report (`CONTRIBUTING.md`).
- Public documents, test fixtures, issues, and PRs must not contain real device serial numbers, device paths, or host-identifying information. Use synthetic data or redact before reporting (`CONTRIBUTING.md`, `SECURITY.md`).
- When adding a JSON field, update JavaScript validation, tree rendering, XML output, and synthetic tests together. Keep the schema version explicit (`CONTRIBUTING.md`).
- Do not commit generated `.obj`, `.pdb`, or `.vsix` files (`CONTRIBUTING.md`, `.gitignore`).
- The Marketplace PAT is stored only as the GitHub Actions secret `VSCE_PAT`. Never commit or print it (`CONTRIBUTING.md`).
- Automated tests and the native build do not replace verification on real Windows controller and hub topologies (`README.md`, `CONTRIBUTING.md`).
- Project documents are written in English, keeping technical identifiers, paths, commands, and URLs (`CONTRIBUTING.md`).

## Directories and Git boundaries

- This dated folder is an independent Git root.
- `source/`: extension JavaScript source. `resources/`: webview assets and icons. `l10n/`, `package.nls*.json`: localized strings.
- `native/`: `usb-topology.cpp` and `build.ps1`. Output is `native/bin/win32-x64/usb-topology.exe` (`.gitignore` excludes `native/bin/`).
- `test/`: `node --test` tests and `test/fixtures/`. `scripts/`: helper scripts such as `verify-vsix.ps1`.
- `.github/workflows/`: CI and the VSIX packaging and publishing workflows.
- `.gitignore` excludes `release/`, `node_modules/`, `*.vsix`, `*.xml`, `*.log`, `captures/`, `evidence/`, and `.env*`.

## Common operations

- Requirements: Node.js 24, npm, Visual Studio 2022 C++ x64 Build Tools, and the Windows SDK (`README.md`).
- `npm.cmd ci`, `npm.cmd test`, `npm.cmd run build:native`, `npm.cmd run package:verify`. The last one produces `release/usb-device-tree.vsix` (`README.md`).
- Publishing: push a `v<package.json version>` tag on the release commit to trigger the workflow. Every Marketplace update needs a new version number and a matching tag (`CONTRIBUTING.md`).

## References

- [README.md](README.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [SECURITY.md](SECURITY.md)
- [docs/changelog.md](docs/changelog.md)
- [docs/detail-coverage.md](docs/detail-coverage.md)
