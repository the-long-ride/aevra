//! Run one fixed application-shipped guest in an isolated Wasmtime store.
use anyhow::Result;
#[cfg(feature = "compile-guest")]
use wasmtime::OptLevel;
use wasmtime::{Config, Engine};
#[cfg(feature = "embedded-guest")]
use wasmtime::{Linker, Module, Store, StoreLimits, StoreLimitsBuilder};
#[cfg(feature = "embedded-guest")]
use wasmtime_wasi::{WasiCtxBuilder, p1};

fn configuration() -> wasmtime::Result<Config> {
    let mut config = Config::new();
    config.target(env!("AEVRA_CODE_MODE_TARGET"))?;
    config.consume_fuel(true).max_wasm_stack(512 * 1024);
    Ok(config)
}

/// Build tooling only: the release process compiles the fixed, locked Wasm guest for its target.
#[cfg(feature = "compile-guest")]
pub fn precompile_for_package(wasm: &[u8]) -> Result<Vec<u8>> {
    fn compile(wasm: &[u8]) -> wasmtime::Result<Vec<u8>> {
        let mut config = configuration()?;
        config.cranelift_opt_level(OptLevel::None);
        Engine::new(&config)?.precompile_module(wasm)
    }
    compile(wasm).map_err(|error| anyhow::anyhow!("{error:#}"))
}

#[cfg(feature = "embedded-guest")]
struct State {
    wasi: p1::WasiP1Ctx,
    limits: StoreLimits,
}

/// Run the build-produced guest, never a WebAssembly file or native bytes chosen at runtime.
/// The app distributor builds and embeds it using the same engine version, target and configuration.
#[cfg(feature = "embedded-guest")]
pub fn execute_embedded() -> Result<()> {
    run_embedded().map_err(|error| anyhow::anyhow!("{error:#}"))
}

#[cfg(feature = "embedded-guest")]
fn run_embedded() -> wasmtime::Result<()> {
    let config = configuration()?;
    #[cfg(feature = "compile-guest")]
    let config = {
        let mut config = config;
        config.enable_compiler(false);
        config
    };
    let engine = Engine::new(&config)?;
    let immutable = include_bytes!(env!("AEVRA_CODE_MODE_PRECOMPILED"));
    // SAFETY: this immutable compile-time asset is emitted only by precompile_for_package
    // over the application-owned guest. It is included in the trusted app executable;
    // no client arguments, workspace files, network, or runtime path can replace it.
    let module = unsafe { Module::deserialize(&engine, immutable) }?;
    run(engine, module)
}

/// stdin/stdout are the broker pipes; no network, directory, arguments, or environment
/// capabilities are inherited. The host kills this process on deadline since guest fuel
/// does not interrupt blocked broker pipe I/O.
#[cfg(feature = "embedded-guest")]
fn run(engine: Engine, module: Module) -> wasmtime::Result<()> {
    let mut linker = Linker::<State>::new(&engine);
    p1::add_to_linker_sync(&mut linker, |state| &mut state.wasi)?;
    let wasi = WasiCtxBuilder::new()
        .inherit_stdin()
        .inherit_stdout()
        .allow_tcp(false)
        .allow_udp(false)
        .allow_ip_name_lookup(false)
        .build_p1();
    let mut store = Store::new(
        &engine,
        State {
            wasi,
            limits: StoreLimitsBuilder::new()
                .memory_size(64 * 1024 * 1024)
                .instances(1)
                .memories(1)
                .tables(1)
                .build(),
        },
    );
    store.limiter(|state| &mut state.limits);
    store.set_fuel(150_000_000)?;
    linker
        .instantiate(&mut store, &module)?
        .get_typed_func::<(), ()>(&mut store, "_start")?
        .call(&mut store, ())?;
    Ok(())
}
