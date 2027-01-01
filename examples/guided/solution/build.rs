fn main() {
    // Cargo keeps the symbol names when a package overrides the profile.
    println!("cargo::rustc-link-arg-cdylib=--strip-all");
    // The linker pads addresses and call targets to five bytes unless told not to.
    println!("cargo::rustc-link-arg-cdylib=--compress-relocations");
}
