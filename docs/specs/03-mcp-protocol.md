# 03 — MCP Protocol

**Audience:** engineers & AI agents · **Scope:** transport, session lifecycle, tools, errors · **Verified against:** `1.4.0`

## Transport

Streamable HTTP JSON-RPC 2.0 over TLS at `https://localhost:47830/mcp` (or `/mcp/<connector-token>`, or over loopback HTTP if `localProtocol: http` is configured), protocol version `2025-06-18`. Requests: `POST` (JSON-RPC body), `DELETE` (session disconnect). `GET /health` is unauthenticated `{ok:true}`. Max request body: 1 MB, except `tools/call` of `files_download`, which may carry the inline transfer limit plus base64 overhead (OAuth routes stay at 1 MB). `GET /files/<secret>` serves one-time `files_upload` links on the same origin; it is not an MCP route.

Aevra does not keep a tool HTTP request open for the lifetime of a long-running command. Long work returns a managed process ID and is observed through bounded follow-up tool calls, so an MCP client may reconnect at the transport level without depending on one multi-minute response.

## Session lifecycle

1. `initialize` -> server creates a fresh session, returns header `mcp-session-id: ses_<uuid>` and `serverInfo {name:"Aevra", version:"1.4.0"}`.
2. Every subsequent `POST` carries that header; `DELETE` disconnects. The session's admission identity (actor + subject + durable OAuth connection when present) must match on every call.
3. OAuth reconnects create a fresh MCP session. Remembered connection-scoped workspace grants are restored automatically; session-only workspace leases are restored only while their original expiry is still valid.
4. A normal reconnect never auto-replays a mutating request whose response was lost. `operation_get` and `operation_list` let the same OAuth connection inspect durable operation outcomes before deciding what to do next. Managed process records likewise outlive one HTTP request.

## Tool vocabulary (79 discoverable tools)

| Group      | Tools                                                                                                                                                                                                                                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status     | `aevra_status` (reports session, leases, capabilities, and `execution.system` host capability snapshot) `control_access_status` (reports host-control connection grants `browser.control` and `desktop.control`)                                                                                                     |
| Workspace  | `workspace_list` `workspace_select` `workspace_current`                                                                                                                                                                                                                                                              |
| Files      | `file_list` `file_read_many` `file_search` `search` `file_write_many` `file_move` `file_delete` `files_download` `files_upload`                                                                                                                                                                                      |
| Command    | `command_run_many` `shell_run`                                                                                                                                                                                                                                                                                       |
| Git        | `git_status` `git_add` `git_diff` `git_log` `git_branch` `git_commit` `git_push`                                                                                                                                                                                                                                     |
| Processes  | `process_start` `process_list` `process_status` `process_wait` `process_logs` `process_stop` `process_restart`                                                                                                                                                                                                       |
| Operations | `operation_get` `operation_list`                                                                                                                                                                                                                                                                                     |
| Changes    | `change_begin` `change_status` `change_commit` `change_rollback`                                                                                                                                                                                                                                                     |
| Approvals  | `approval_status` `approval_wait` `approval_cancel`                                                                                                                                                                                                                                                                  |
| Skills     | `skills_list` `skill_read` `skill_write` `instructions_read` `instructions_write`                                                                                                                                                                                                                                    |
| Browser    | `browser_connect` `browser_status` `browser_disconnect` `browser_tabs` `browser_navigate` `browser_snapshot` `browser_read` `browser_act_many` `browser_execute_script` `browser_logs`                                                                                                                               |
| Control    | `control_observe` `control_execute` `control_plan_status` `control_plan_cancel` `desktop_act_many`                                                                                                                                                                                                                   |
| Desktop    | `desktop_status` `desktop_connect` `desktop_disconnect` `desktop_apps` `desktop_request_access` `desktop_windows` `desktop_describe` `desktop_capture` `desktop_click` `desktop_type` `desktop_key` `desktop_scroll` `desktop_invoke` `desktop_set_value` `desktop_select` `desktop_toggle` `desktop_release_window` |

The public MCP discovery surface exposes batch tools as the normal interface for file reads, file mutations, and bounded commands, including single-item operations:

- `file_read_many` accepts one to 32 reads, preserves input ordering, uses bounded concurrency, and returns a result for each requested path.
- `file_write_many` accepts one to 32 creates, replacements, or patches. Its item schema is discriminated by operation, duplicate target paths are rejected before dispatch, and each mutation still uses the ordinary approval, recovery, conflict, and workspace-lock path.
- `files_download` and `files_upload` accept one to 64 entries or paths per call, ask for one HIGH `files:transfer` approval per batch (skipped under YOLO risk `do-whatever`), and report per-entry results. Server `_meta` (name, version, description, icon) is sent only on `initialize`, `server/discover`, `tools/list` and base-tool results.
- Globally disabled tools in Settings > Tools (`tools.disabled`) are absent from `tools/list` and refused by name unless overridden on a specific connector profile (`enabledTools` wins over `tools.disabled` and `toolGroups`; `disabledTools` overrides for that connector). Core tools cannot be disabled. The server has no notification stream, so `notifications/tools/list_changed` is not sent; clients see changes on their next `tools/list` or reconnect.
- `command_run_many` accepts one to 16 commands and uses bounded scheduling while serializing commands whose effects may conflict.

The singular primitives `file_read`, `file_create`, `file_write`, `file_patch`, and `command_run` remain internal service operations used by batch delegation and backward-compatible direct calls. They are intentionally omitted from `tools/list` and are not part of model-facing tool selection.

Stable public tools advertise closed `inputSchema` definitions and an `outputSchema`. Results retain text compatibility as `{content:[{type:'text'}]}` and also expose `structuredContent`; array results are represented as `{result:[...]}` in structured content. Tool errors arrive inside a normal result as `{error:{code,message,details}}` with `isError:true`.

### Compact advertised schemas & tool groups

- `tools/list` returns compact advertised definitions (stripping deprecated compatibility properties from host tools, default-false hints, bare `{type:'object'}` output schemas, and shortening repeated workspace descriptions). The full default tool catalog serializes to ≤ 54,000 characters.
- Tools are organized into groups: `core` (always enabled), `files`, `commands`, `git`, `changes`, `skills`, `browser`, `desktop`, `control`, and `upstream`.
- Connector profiles configure enabled groups and `resultFormat` (`both` [default], `text`, or `structured`) per client. Invoking a tool in a disabled group fails with `TOOL_GROUP_DISABLED`.

### Local Code Mode (experimental)

The off-by-default **Settings > Execution** switch requires a verified application-shipped runner before the MCP catalog advertises `code_mode` and `code_mode_search`. Disabling `code_mode` for a connector hides both tools. Disabling only `code_mode_search` leaves execution available. Connector overrides cannot enable a missing runner or override the global off setting. Direct tools are unchanged.

Call `code_mode_search({})` to list both read methods or supply a `query` string (up to 120 UTF-16 code units) to filter them. Send a JavaScript async-function body as `code_mode({code})`. The response wraps the final JSON value in `{ result }`, without exposing intermediate reads or a console stream. Example:

```js
const workspace = await tools.workspace_lease_summary({});
if (workspace.fileReadGrantCount === 0) return { ready: false };
const status = await tools.aevra_status({});
return { ready: status.ready, selection: workspace.selection };
```

The broker projects the current session's active lease counts and selection, never names, paths, credentials, file contents, or any other session. Empty object arguments are required. The broker checks the live opt-in, session identity and observed aggregate snapshot during execution and before returning; a changed snapshot fails closed. No upstream dispatch, write, grant, command, OS, browser, or network operation is exposed.

A fresh process runs a fixed Boa WebAssembly guest under a Wasmtime store for every call. The guest sees only two protocol pipes, no inherited environment, arguments, filesystem mounts, or sockets. The host limits each program to 16 KiB of UTF-8 source, eight method calls, an 8 KiB JSON result and a five-second deadline. At most two programs can run concurrently per gateway process, and only one per session. The host also bounds frame size, execution fuel, stack and memory. Broker errors never disclose internal content. The package-local runtime is optional and never downloaded or searched via PATH at request time.

For development, install the pinned Rust toolchain and the `wasm32-wasip1` target, then run `npm run build:code-mode` before testing. The build stages a native launcher and manifest for this OS/architecture. Release packages bundle validated runners for Linux x64, macOS arm64 and Windows x64; other unbundled platforms continue to use the ordinary tools. No binaries are committed. Unbundled installs leave the feature unavailable even if the switch is on. Restart the daemon after replacing the installed runner. See [authorization](02-security-model.md#local-code-mode-read-boundary), [release packaging](10-package-and-test-runners.md#local-code-mode-runner-packaging), and the [runner protocol](../../tooling/code-mode/README.md).

### Result shaping

Results are compacted once at the MCP edge before serialization:

- Command results unwrap `{ok:true, value:X}` to `X`, drop `signal:null` and empty `stderr:""`, strip whole ANSI escape sequences, normalize CRLF to LF, collapse 3+ repeated lines, and enforce `maxOutputChars` budgets (default 16,000; 256–200,000; keeping first 25% and last 75% with `truncated:true`).
- Batch results (`file_read_many`, `file_write_many`, `command_run_many`) drop array `index`, duplicate inner paths, and `sensitivity: NORMAL`, hoisting untrusted security notices to the top level. Batch summaries omit `failed: 0` and `skipped: 0`.
- Approvals (`approval_status`, `approval_wait`) return concise summaries unless `detail: "full"`.
- Underlying file content (`file_read*` `content`) is strictly preserved byte-for-byte.

### Transport and speed optimizations

- **Serialize once & cached metadata (`McpResponseCache`):** Responses serialize once via canonical JSON/ordering (`canonicalJson`, `sendPrecompressedJsonBody` / `sendJsonBody`). Read-only metadata responses (`tools/list`, `prompts/list`, `server/discover`) cache per actor/profile/global-switch/upstream-fingerprint with weak `ETag` + `If-None-Match` (`304 Not Modified`), memoized per-`id` gzip buffers (capped at 8 slots per entry), and immediate invalidation when connector profiles or global tool switches change.
- **Canonical prompt-prefix stability:** `tools/list` sorts core/proxied tools and JSON schema object keys ordinally so prefix-cached LLM prompts remain stable across upstream discovery order changes.
- **Cross-session file read cache (`ReadVersionCache`):** Caches clean workspace reads per durable connection scope so rotating cloud worker sessions reuse reads. Snapshots are keyed by content hash and LRU-bounded; they only serve as the base of the 3-way merge for stale `expectedHash` writes and patches. Mutations do not evict them, so older versions stay available as merge bases for other sessions until LRU eviction. Successful writes store the new version, and only `NORMAL`-sensitivity content is cached.
- **Compatibility endpoints & timeouts:** JSON-RPC `notifications/*` return HTTP `202`, `ping` returns `{}`, unsupported methods return `405` with `Allow`, OIDC discovery aliases map cleanly, and HTTP listener keep-alive / header timeouts exceed 60 s (`65 s` / `70 s`).
- **Response compression:** JSON responses of 1,024 bytes or more are gzip-compressed when `Accept-Encoding: gzip` is present (`Vary: Accept-Encoding`). SSE streams remain uncompressed.
- **Bounded activity detail:** In-memory activity log structures are depth- and length-bounded before serialization.

### Long-running command pattern

Use `command_run_many` for one or more commands only when each command is expected to complete inside the bounded synchronous command window. For longer work:

1. `process_start` → returns `processId` immediately.
2. `process_wait {processId, timeoutMs?}` → waits at most 30 seconds, returning early on completion.
3. `process_logs {processId, cursor?}` → returns incremental logs plus terminal metadata.
4. `process_status {processId}` → returns the durable status snapshot at any time.
5. Terminal states expose `exitCode`, `signal`, `finishedAt`, and `durationMs`, allowing an AI client to prove whether tests/builds actually succeeded.

`process_wait` returning `state:"running"` is not a timeout error; the client may call it again. Native MCP Tasks can be added later behind negotiated client support, but Aevra's compatibility workflow does not depend on experimental task support.

### Browser pattern

`browser_connect {transport:'extension'|'cdp', cdpPort?}` attaches one session
per Worker for an AI connection with a host browser grant. A paired, authenticated
extension socket is `ready_to_connect` until that call attaches it; `browser_status`
reports the state and next action even when nothing is attached. Browser and
desktop tool schemas accept legacy workspace fields but ignore them for host
authorization. `browser_snapshot` returns an accessibility tree of
`ref_<version>_<index>` handles, or, in `mode:'vision'`, a screenshot plus
labelled boxes and the `devicePixelRatio` those boxes and any `{x, y}` action
coordinates are expressed in. Each snapshot takes the next version, so a ref from
an older one is refused as `BROWSER_REF_STALE` rather than silently rebound to a
different element. `browser_act_many` accepts flat and single-key nested actions,
normalizes and validates them before dispatch, then runs an ordered batch.
Coordinate `click` and `drag` use the last vision image's scale; drag presses,
moves held, and releases within one action on canvas and ordinary pages. The
extension uses a temporary Chrome debugger attachment for vision capture and
native coordinate click or drag, while ref and selector clicks use the DOM path.
Models should try accessibility refs, then stable CSS selectors, and reserve
vision/coordinate input for controls without semantic targets or failed semantic
actions. Action success confirms delivery; observe again to verify page state.
`browser_execute_script` accepts a bounded non-Turing-complete Playwright-like
CSS action grammar and compiles it to that same `browser.act` worker operation;
it never exposes page evaluation and deliberately excludes navigation. CDP keeps a
separate debugger session per target and honors an explicit `tabId` without bringing
that tab to the foreground. Extension snapshot refs resolve through opaque identities
held in Chrome's isolated world, so page-authored DOM attributes cannot retarget an
existing ref. Extension vision capture refuses a named inactive tab instead of
activating it.

Extension vision captures only the selected visible tab and bounds the JPEG
reply to the transport budget. Oversized replies and lost sockets fail promptly;
pending captures retain stage and close-cause diagnostics without page content.

### Desktop pattern

`desktop_connect` starts the packaged native helper for the current platform.
Windows uses UI Automation (UIA); macOS uses Accessibility/AX; Linux uses AT-SPI2.
Capability flags are literal: current source retains shared semantic tree/action support,
first shipped in v1.1.1, on all three platforms. Native capture adapters cover Windows, macOS 13+, X11, GNOME Wayland and KDE KWin 6.6. On X11, the helper reports foreground input unavailable and refuses pointer and keyboard actions; window capture and approved semantic actions remain separate. Wayland requires an explicitly enabled compositor companion and human-approved helper executable path. Private GNOME/KDE native fixtures pass in both consumers; native macOS, physical-GPU capture and production approval/lock acceptance remain pending. Other Wayland compositors remain unsupported. Capture and input booleans describe probed readiness, not just the compiled OS; see [setup and verification limits](../user-manual/22-wayland-desktop.md).
Permission/provider failures are errors, not empty successful trees.

Shared semantic automation uses `desktop_describe(mode:'background')`,
`desktop_invoke`, `desktop_set_value`, `desktop_select`, and
`desktop_toggle`. These provider operations do not synthesize host pointer,
keyboard, or clipboard input. Each native snapshot has an exclusive window lease;
mutations invalidate it, process-instance identity is rechecked before dispatch,
protected text values are neither exposed nor writable, and focus is revalidated
after portable AX/AT-SPI actions.

When an allowlist refuses an attributed app, `desktop_request_access` submits a
pending request for the observed `windowId` and a requested duration. The host
binds it to the requesting actor/session/workspace, target process instance, and
verified host process when the target is WebView2. Requests expire after ten
minutes and require an administrator decision; submission does not grant access.
An approval creates either a session grant or a persistent exact-executable-path
grant. Session grants end with their caller session, and administrators can
revoke persistent grants. Grants do not replace `desktop.control`, window identity,
protected-title, policy, or per-action approval checks.

### Guarded control-plan pattern

`control_observe` returns a bounded owner/surface observation. `control_execute`
accepts only schema-version-1 finite plans: at most 32 typed steps, explicit
dependencies, exact refs or unique exact locators, finite predicates, a 60-second
plan deadline, and bounded output. `desktop_act_many` is the compact desktop
convenience form and uses the same executor.

The executor checks the expected observation before dispatch, serializes conflicting
surface mutations, re-resolves only declared unique locators, runs each browser or
desktop action through its existing policy/approval/DLP/audit path, and verifies the
declared postcondition locally. Failure skips dependent mutations. A successful
dispatch whose resulting state cannot be established is `unknown`; it is never
blindly replayed.

Plan ownership is bound to the exact host-control connection. A durable keyed digest and redacted
dispatch journal deduplicate request IDs across daemon restart. Raw typed/set values
and UI observations are not persisted in the plan journal. Startup converts
incomplete plans to `unknown`; terminal step summaries can be reattached by the
same owner/request/digest. `control_plan_status` and `control_plan_cancel` are
owner checked.

Mode `sharedSemantic` is implemented. Mode `isolated` is deliberately fail-closed
in v1.3.1: unless a separately provisioned runner has verified containment, the
adapter returns `CONTROL_ISOLATION_UNAVAILABLE` with
`chooseIsolatedRunner`. A same-desktop worker is never relabeled as isolated.

Desktop error codes additionally include `DESKTOP_CAPTURE_UNSUPPORTED`,
`DESKTOP_PERMISSION_REQUIRED`, and `DESKTOP_PROVIDER_UNAVAILABLE`. Browser
capture may return `BROWSER_CAPTURE_REQUIRES_ACTIVE_TAB` on the extension
transport when a requested background tab would have to be activated.

### MCP upstream pattern

Operators register HTTP, SSE, or stdio downstream MCP servers through the Admin
UI (presented as a searchable, filterable pagination table under **Settings → MCP servers**)
or `aevra mcp` (with aligned box-table output for `aevra mcp list`). Credentials are referenced
by secret id and are resolved only in the Worker connection path; they never appear in catalogs,
status, or tool results. Each server is catalogued before it is stored, and its tools,
prompts, and resources are republished under a validated namespace such as
`github__tool`, `github__prompt`, or `mcp+github://`.

The configured upstream risk tier applies to every projected tool. Downstream
`readOnlyHint` and `destructiveHint` values are advisory and cannot lower that
tier. Temporary outages remain visible as degraded. A changed catalog enters
Needs review and stops serving until the operator acknowledges the diff. A
disconnect just before a call fails rather than replaying it; reconnect must
validate the catalog first. These dynamic upstream entries are additional to
the 79 discoverable built-in tools listed above.

An operator can disable a registered upstream (`aevra mcp disable <id>`, the
Web UI switch, or `POST /api/mcp/upstreams/{id}/disable`; `enable` reverses
it). A disabled upstream is absent from `tools/list`, `prompts/list`, and
`resources/list`, its worker session is closed, and tool calls, prompt reads,
resource reads, `test`, and refresh are refused with `MCP_UPSTREAM_DISABLED`.
Stored configuration and credentials are kept, an edit of a disabled upstream
persists without connecting, and re-enabling reconnects on first use and
re-validates the catalog fingerprint; `needs-review` still requires
acknowledgement. Each real change is audited as `mcp.upstream.enable` or
`mcp.upstream.disable`. Aevra does not emit `notifications/*/list_changed` for
this change, so a connected client sees it on its next list request.

The management view exposes status and catalog details, including searchable tool descriptions,
parameter documentation, aliases and usage examples when supplied. Viewing those details does
not acknowledge a changed catalog or execute a tool; upstream text stays untrusted. See the
[MCP server guide](../user-manual/20-mcp-upstreams.md).

## Error codes

`CAPABILITY_REQUIRED` · `SESSION_WORKSPACE_REQUIRED` · `TOOL_GROUP_DISABLED` · `CONTROL_ISOLATION_UNAVAILABLE` · `CONTROL_REQUEST_CONFLICT` · `WORKSPACE_ESCAPE` · `WRITE_CONFLICT` · `MERGE_CONFLICT` · `APPROVAL_PENDING` · `APPROVAL_DENIED` · `APPROVAL_TIMEOUT` · `APPROVAL_CONTEXT_CHANGED` · `APPROVAL_SCOPE_MISMATCH` · `EXECUTOR_UNAVAILABLE` · `RECOVERY_REQUIRED` · `EXECUTION_OUTCOME_UNKNOWN` · `INVALID_REQUEST` · `UNAUTHORIZED` · `NOT_FOUND` · `VAULT_LOCKED` · `SKILL_NOT_FOUND` · `SKILL_PATH_ESCAPE` · `SKILL_FILE_TOO_LARGE`

HTTP-level: `401` admission failure · `405` bad method · `503` safe mode · `501` tools not wired.

**Boundaries:** admission mechanics (`02`, `04`); what each tool _does_ (`06`, manual).

**Related:** [`04-connectors`](04-connectors.md) · [`05-skills-instructions`](05-skills-instructions.md) · [`06-workspaces-execution`](06-workspaces-execution.md) · [`11-token-efficiency-and-usage`](11-token-efficiency-and-usage.md)

**Next →** [`04-connectors`](04-connectors.md)
