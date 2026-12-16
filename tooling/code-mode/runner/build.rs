fn main() {
    let target = std::env::var("TARGET").expect("Cargo supplies a native target");
    println!("cargo:rustc-env=AEVRA_CODE_MODE_TARGET={target}");
    println!("cargo:rerun-if-env-changed=AEVRA_CODE_MODE_PRECOMPILED");
}
