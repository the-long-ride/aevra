# Local Code Mode runner: protocol v1

Build the fixed `guest` for `wasm32-wasip1` with Cargo.lock. Build the runner's `aevra-code-mode-compile` host binary with `compile-guest` and use it to precompile the known guest Wasm for the same target and engine settings. Build `aevra-code-mode` with `embedded-guest` and `AEVRA_CODE_MODE_PRECOMPILED` pointing to that generated artifact. `npm run build:code-mode` automates all steps for the host it runs on. The production launcher is built without the compiler feature; the two stages keep JIT out of the runtime entirely. Never precompile or load caller-provided Wasm.

Compatible Aevra applications can build the pinned sources/lock files and embed the trusted module; Rust apps call `aevra_code_mode::execute_embedded()` from a dedicated child entry. Do not give the child a host terminal or expose unframed sockets. The compiled guest bytes are part of the app executable covered by the package's normal trust boundary; never add them as separately editable runtime assets.

Each execution spawns a fixed app-installed binary with empty environment, stdin and stdout pipes, no shell, and a private deadline. All frames are UTF-8 JSON lines with a 64 KiB frame limit:

- Host starts with `{"v":1,"type":"run","code":"return 1;","methods":["aevra_status"]}`
- Runner may send `{"v":1,"type":"call","id":1,"method":"aevra_status","args":{}}`
- Host replies `{"v":1,"type":"reply","id":1,"ok":true,"value":{"ready":true}}` or `{"v":1,"type":"reply","id":1,"ok":false,"error":"Read unavailable."}`
- Runner terminates with `{"v":1,"type":"result","ok":true,"value":1}` or the same error shape (without ID). The parent releases results only after successful child exit and its live authorization check.

Call IDs strictly increase from 1; one call may be outstanding. The host checks the approved static capability list, schemas and live authorization on **every** call. It does not route a name to a general tool dispatcher. Indirect content is data, not executable host code. The runner has no WASI filesystem preopens, network permissions, environment variables or client secrets. Harden normal product package integrity; a hash in its installed manifest detects corruption, not a compromised package.

Runtime and broker operation deadlines are enforced outside the sandbox, in addition to sandbox fuel/memory/stack limits. Standard output is protocol only, standard error is not returned, no console is exported, and result data is limited to 8 KiB (hosts may impose stricter caps). No state is reused across runs.
