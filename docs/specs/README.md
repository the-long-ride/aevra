# Aevra Software Specs

For engineers and AI agents. Each file answers one question in ≤ 2 minutes. Current source: `1.4.0`. Individual specs record the version they were last verified against.

| #   | File                                                           | Answers the question                                      |
| --- | -------------------------------------------------------------- | --------------------------------------------------------- |
| 01  | [system-overview](01-system-overview.md)                       | What are the moving parts and the central invariant?      |
| 02  | [security-model](02-security-model.md)                         | Who gets in, and what are they allowed to do?             |
| 03  | [mcp-protocol](03-mcp-protocol.md)                             | What does the MCP surface look like exactly?              |
| 04  | [connectors](04-connectors.md)                                 | How do connector-token URLs work and how are they stored? |
| 05  | [skills-instructions](05-skills-instructions.md)               | How are skills and AGENTS.md served to the AI?            |
| 06  | [workspaces-execution](06-workspaces-execution.md)             | How do files and commands actually execute?               |
| 07  | [state-migration](07-state-migration.md)                       | What lives on disk and how does the Aevra schema evolve?  |
| 08  | [audit-recovery](08-audit-recovery.md)                         | How are actions recorded and crashes recovered?           |
| 09  | [configuration](09-configuration.md)                           | Every env var, port, CLI command in one table?            |
| 10  | [package-and-test-runners](10-package-and-test-runners.md)     | How do packaging, test temp files, and release CI work?   |
| 11  | [token-efficiency-and-usage](11-token-efficiency-and-usage.md) | How are results compacted and token usage measured?       |

Release feature contracts:

- [Local Code Mode](03-mcp-protocol.md#local-code-mode-experimental): opt-in read-only composition, [live authorization](02-security-model.md#local-code-mode-read-boundary), and [validated packages](10-package-and-test-runners.md#local-code-mode-runner-packaging).

- [Custom startup ports](12-custom-startup-ports.md): listener blocks, aliases, validation, discovery and service persistence.
- [File transfer user manual](../user-manual/24-file-transfer.md): binary/streaming files_download and files_upload, limits, one-time link routes.

- [Browser control](../browser-control.md) and [browser user manual](../user-manual/18-browser-control.md)
- [Canvas control reliability design](../superpowers/specs/2026-09-27-browser-canvas-control-reliability-design.md) and [native coordinate input design](../superpowers/specs/2026-09-27-browser-native-coordinate-input-design.md)
- [Desktop control user manual](../user-manual/19-desktop-control.md)
- [Control-efficiency implementation contract](../superpowers/specs/2026-09-22-control-efficiency-design.md)
- [Desktop control design](2026-09-07-aevra-desktop-control-design.md)
- [Background desktop automation design](2026-09-18-background-desktop-automation-design.md)
- [MCP upstream servers user manual](../user-manual/20-mcp-upstreams.md)
- [Workspace manifest design](2026-09-12-aevra-manifest-design.md)

**Reading order:** top to bottom. **How-to counterparts:** [`../user-manual/`](../user-manual/README.md).

Start: [01-system-overview](01-system-overview.md) →
