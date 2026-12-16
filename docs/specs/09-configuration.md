# 09 — Configuration

**Audience:** engineers & AI agents · **Scope:** every supported runtime knob in one place · **Verified against:** `1.4.0`

## Ports and listeners (fixed hosts)

| Listener       | Address                                                          | Env override         |
| -------------- | ---------------------------------------------------------------- | -------------------- |
| Public Gateway | `https://localhost:47830` or `http://...` (binds `127.0.0.1`)    | `AEVRA_PUBLIC_PORT`  |
| Admin UI/API   | `https://localhost:47831` (binds `127.0.0.1`)                    | `AEVRA_ADMIN_PORT`   |
| Browser bridge | `ws://127.0.0.1:47833` (extension transport, checked at startup) | `AEVRA_BROWSER_PORT` |
| Remote MCP     | `https://localhost:47832` (binds `127.0.0.1`)                    | `AEVRA_MCP_PORT`     |

## CLI listener overrides

`aevra start --ui --basePort=50000` selects gateway `50000`, UI/admin/pairing
`50001`, MCP `50002`, and WebSocket `50003`. Alternatively select any subset with
`--gateway-port/--gp`, `--ui-port/--up`, `--mcp-port/--mp`, and `--ws-port/--wp`.
Both equals and separate-value syntax work. CLI values override the corresponding
environment values for this invocation; unselected values retain normal resolution.
Base and individual modes cannot be mixed. Ports must be distinct decimal integers
in `1..65535`; the base maximum is `65532`. Duplicate logical flags are rejected.

Service install/start/restart accept and retain the same options. Later UI/status
and agent-management commands follow the live instance in the same state directory
through `listeners.json`. See [the implemented contract](12-custom-startup-ports.md)
for startup propagation, rollback and service-selection retention.

## Environment variables

| Variable                                                                                      | Default                       | Meaning                                                                                                                                      |
| --------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `AEVRA_USERNAME`                                                                              | required                      | Admin username                                                                                                                               |
| `AEVRA_PASSWORD`                                                                              | required                      | Admin password                                                                                                                               |
| `AEVRA_STATE_DIR`                                                                             | platform state dir            | State directory override                                                                                                                     |
| `AEVRA_PUBLIC_PORT`                                                                           | `47830`                       | Public HTTPS/HTTP gateway port                                                                                                               |
| `AEVRA_ADMIN_PORT`                                                                            | `47831`                       | Admin listener port                                                                                                                          |
| `AEVRA_MCP_PORT`                                                                              | `47832`                       | MCP listener port                                                                                                                            |
| `AEVRA_TLS_CERT`                                                                              | managed localhost certificate | Advanced certificate PEM override; requires `AEVRA_TLS_KEY`                                                                                  |
| `AEVRA_TLS_KEY`                                                                               | managed localhost key         | Advanced private-key PEM override; requires `AEVRA_TLS_CERT`                                                                                 |
| `AEVRA_TLS_CA`                                                                                | system/managed trust          | Optional CA PEM used by local CLI HTTPS verification                                                                                         |
| `AEVRA_CF_ISSUER`                                                                             | saved Cloudflare issuer       | Cloudflare Access JWT issuer override                                                                                                        |
| `AEVRA_CF_AUDIENCE`                                                                           | saved Cloudflare audience     | Cloudflare Access audience override                                                                                                          |
| `AEVRA_OAUTH_ACCESS_TOKEN_TTL_MS`                                                             | 1 hour                        | OAuth access-token lifetime                                                                                                                  |
| `AEVRA_OAUTH_REFRESH_TOKEN_TTL_MS`                                                            | 30 days                       | Absolute refresh-family lifetime; must exceed access-token TTL                                                                               |
| `AEVRA_CONNECTION_RECONNECT_GRACE_MS`                                                         | 15 minutes                    | Grace after OAuth transport detach; `0` disables grace                                                                                       |
| `AEVRA_ADMIN_PUBLIC_URL`                                                                      | unset                         | Bootstrap/canonical remote Admin HTTPS URL when no saved Admin URL overrides it                                                              |
| `AEVRA_BROWSER_PORT`                                                                          | `47833`                       | Loopback WebSocket port the paired browser extension connects to                                                                             |
| `AEVRA_DESKTOP_HELPER_PATH`                                                                   | packaged helper               | Native desktop-helper binary override when the file exists; blank is unset, a missing file warns and falls back to the packaged/Cargo helper |
| `AEVRA_TRUSTED_ADMIN_ORIGINS`                                                                 | empty                         | Comma-separated additional exact HTTPS Admin origins; additive to saved trust                                                                |
| `AEVRA_WORKER_ENDPOINT`, `AEVRA_WORKER_SECRET`, `AEVRA_DAEMON_INSTANCE_ID`, `AEVRA_PROCESS_*` | internal                      | Core/Worker and detached-process handshake; never user-set                                                                                   |

Remote Admin origins are normalized to exact HTTPS origins. Wildcards and embedded credentials are rejected. `Forwarded` / `X-Forwarded-*` headers never establish Admin trust. The MCP `publicUrl` is not automatically trusted as an Admin origin.

## Persisted settings

- `exposure.config`: provider (`local|direct|cloudflare|ngrok|external`), optional `localProtocol` (`https|http`, default `https`), canonical MCP/OAuth `publicUrl`, optional independent `adminPublicUrl`, additional `trustedAdminOrigins`, and provider-specific fields.
- Managed ngrok supports `domainMode: automatic|stable`; stable mode requires the configured public URL and refuses a discovered-domain mismatch instead of silently falling back.
- `execution.settings`: sandbox backend (`auto|docker|podman|native`), cache policy, workspace drain timeout (default 60,000 ms), and parallel search limit (default 8, clamped 1..32).
- `execution.settings.codeModeEnabled`: boolean, off by default; changed under **Settings > Execution**. A compatible installed sandbox is also required. A connector can hide either tool without enabling it globally. See [Local Code Mode](03-mcp-protocol.md#local-code-mode-experimental).
- `power.keepAwake`: `off|remote-connections|managed-processes|always`; default `always` (also holds the display on).
- Transport validation checks runtime endpoints against encryption, loopback constraints, and provider requirements, classifying state as `secure`, `local-http`, `action-required`, or `invalid`.
- `policy.desktop`: mode (`allow-all|allowlist|denylist`), allowed/denied `applications` list, `unattributedInput` (`allow|deny`), and desktop path-exposure settings. The authenticated host stores the shared custom app catalog and exact-path grants in SQLite; access requests are temporary, owner-bound SQLite records. The browser-local `aevra.custom_desktop_apps` key is retained only until each entry is imported through Settings.
- `policy.yolo`: `{mode, risk}`. `mode` is the scope (`workspace|unrestricted`, default `workspace`), `risk` is `prevent-high-risk|do-whatever` (default `prevent-high-risk`); both normalized via `normalizeYoloPolicy` across Admin API and runtime and managed through two radio groups in Settings (choosing `do-whatever` asks for confirmation). `PATCH /api/policy/yolo` merges the supplied fields.
- `tools.disabled`: `{names: string[]}`, the tools switched off globally (Aevra built-ins and linked MCP server tools by their namespaced name). Managed via `GET/PUT /api/tool-switches` (body `{disabled: string[]}`; core tools are locked on and rejected with `TOOL_LOCKED`). Disabled tools are absent from `tools/list` and refused by name.
- `files.transfer`: `{maxFileMb, maxBatchMb, inlineMb}`, defaults 200, 500 and 50, each clamped to 1 to 10240 and forced so inline <= file <= batch. Managed via `GET/PATCH /api/files/transfer-settings`.
- `browser.policy`: `loopbackClass` (`BLOCKED` Refuse | `SENSITIVE` Ask every time | `NORMAL` Allow, managed via segmented `SwapControl`), plus `blockedHosts` ("Always refuse these hosts") and `sensitiveHosts` ("Always ask before these hosts") managed in a responsive 2-column card grid.
- Command-family overrides, network rules, environment profiles, secret references, hooks, permissions, and workspace mappings are managed through their dedicated Admin APIs/UI.
- `mcp.connectorProfiles`: maps client actors (`connector:<name>`, `oauth:<client>`, `client:<id>`) to `{ toolGroups?: ToolGroup[], resultFormat?: ('both'|'text'|'structured') }`. Managed via `GET /api/connector-profiles` and `PUT /api/connector-profiles/:actor`.
- Data export & import: `GET /api/data/export` outputs portable JSON configuration; UI `Data` tab manages file-based backup preview and restore.

## CLI (`apps/cli`)

```text
aevra start [--ui]                       foreground daemon; --ui opens the authenticated dashboard when ready
aevra setup                              interactive terminal wizard for exposure and local transport configuration
aevra ui [--logout-all]                  open authenticated dashboard / revoke admin sessions
aevra status [--json]                    display daemon status and health watchdog
aevra connectors list|create|revoke <id> manage static admission connector tokens
aevra connections list|revoke <id>       inspect/revoke durable OAuth connections
aevra sessions list|revoke <id>          inspect/revoke live MCP sessions
aevra sessions revoke-others --yes       revoke other remote/admin sessions with confirmation
aevra mcp list|add|remove|test|enable|disable  manage upstream MCP servers (list renders aligned box table with an Enabled column)
aevra audit clear --yes                   clear audit rows while preserving chain checkpoint semantics
aevra backup verify|restore <file>       verify or restore database backup
aevra extension install [--dir <path>] [--yes]  download and unzip the browser extension for this version
aevra service install|start|stop|restart|status  user-service lifecycle; start/restart require prior installation
aevra completion bash|zsh|powershell     shell autocompletion
aevra about                              display version, capabilities, and aligned metadata table
aevra --version / aevra -v               display version
aevra --help / aevra -h                  display help and usage
```

## Local TLS

Aevra never advertises a plaintext localhost endpoint. With no TLS override it persists a localhost certificate under the state directory with SANs for `localhost`, `127.0.0.1`, and `::1`, and attempts current-user trust installation. Windows uses CurrentUser certificate stores; macOS uses the user login keychain; Linux attempts the user's NSS database when `certutil` is available. Custom certificate/key overrides are never silently downgraded if invalid. Direct public exposure requires a publicly trusted certificate; the managed localhost certificate is not accepted for public Direct mode.

## Timings (defaults)

Lease idle `30 min` · reconnect grace `15 min` · approval fast-wait `20 s` · ticket lifetime `5 min` (HIGH `2 min`, CRITICAL `60 s`) · OAuth access token `1 h` · OAuth refresh family `30 d` · JWKS cache `5 min` · connector `last_used_at` write throttle `1/min` · keep-awake reevaluation `5 s` · token usage flush `30 s` · token hourly rollup threshold `7 d`.

Admin password login is throttled by failure: 5 failures per (client address, username) or 20 per client address inside a 15 minute sliding window lock that key for `1 min`, doubling on each further lockout up to `1 h`, with the level decaying after a quiet window. A successful login clears the (address, username) counter, so ordinary CLI/UI administration does not self-throttle. A locked login returns `429` with `Retry-After`. The client address is the peer address unless `exposure.trustedProxyClientIp` is on and the request came through the trusted gateway. The thresholds are fixed defaults, not settings.

## Background service

Windows: current-user Scheduled Task at logon · Linux: `systemd --user` · macOS: `~/Library/LaunchAgents`. No admin/root elevation. Installers in `installers/` mirror this.

Foreground `aevra start [--ui]` is independent from the installed user service. On Windows, `aevra service start`/`restart` preflight the Scheduled Task and report an install instruction rather than forwarding an opaque `schtasks` “file not found” error.

**Boundaries:** what the values _do_ — see the referenced specs.

**Related:** [`07-state-migration`](07-state-migration.md) · [`11-token-efficiency-and-usage`](11-token-efficiency-and-usage.md) · [`../user-manual/12-service`](../user-manual/12-service.md)

**Next →** back to [`README`](README.md) · manual: [`../user-manual/README`](../user-manual/README.md)
