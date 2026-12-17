//! Only the build-provided pinned guest is executable; no path can be specified at runtime.
fn main() -> std::process::ExitCode {
    if std::env::args_os().len() == 1 && aevra_code_mode::execute_embedded().is_ok() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}
