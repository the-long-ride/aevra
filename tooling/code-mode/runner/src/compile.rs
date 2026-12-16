//! Build-time helper invoked only with the source-built, application-owned guest.
use anyhow::{Result, ensure};
use std::{env, fs};

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    ensure!(args.len() == 2, "expected INPUT.wasm OUTPUT.cwasm");
    let wasm = fs::read(&args[0])?;
    ensure!(wasm.starts_with(b"\0asm"), "expected a fixed Wasm guest");
    fs::write(&args[1], aevra_code_mode::precompile_for_package(&wasm)?)?;
    Ok(())
}
