//! Uses the character art in `../assets/avatar` when it is there; without it `avatar.rs` draws a ring.
fn main() {
    println!("cargo:rustc-check-cfg=cfg(avatar_art)");
    // The folder above, because the art can be added later.
    println!("cargo:rerun-if-changed=..");
    if std::path::Path::new("../assets/avatar/idle.png").exists() {
        println!("cargo:rustc-cfg=avatar_art");
    }
}
