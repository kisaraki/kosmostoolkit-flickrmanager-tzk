// Validate the exact manifest, key, version and signed packages consumers receive.
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use serde_json::Value;
use std::{fs, path::PathBuf};

fn decode(v: &Value) -> String {
    String::from_utf8(STANDARD.decode(v.as_str().unwrap()).unwrap()).unwrap()
}
fn main() {
    let dir = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .expect("provide a release directory"),
    );
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let meta = fs::read_to_string(dir.join("latest.json")).unwrap();
    let parsed: tauri_plugin_updater::RemoteRelease = serde_json::from_str(&meta).unwrap();
    let data: Value = serde_json::from_str(&meta).unwrap();
    let version = env!("CARGO_PKG_VERSION");
    assert_eq!(config["version"], version);
    assert_eq!(parsed.version.to_string(), version);
    let public = PublicKey::decode(&decode(&config["plugins"]["updater"]["pubkey"])).unwrap();
    for (platform, name) in [
        ("darwin-aarch64", "tzKflickrmanager-macOS-arm64.app.tar.gz"),
        ("windows-x86_64", "tzKflickrmanager-Windows-x64-setup.exe"),
    ] {
        let artifact = &data["platforms"][platform];
        assert_eq!(artifact["url"],format!("https://github.com/kisaraki/kosmostoolkit-flickrmanager-tzk/releases/download/v{version}/{name}"));
        let signature = Signature::decode(&decode(&artifact["signature"])).unwrap();
        let mut bytes = fs::read(dir.join(name)).unwrap();
        public
            .verify(&bytes, &signature, true)
            .expect("invalid updater signature");
        assert!(signature
            .trusted_comment()
            .split_whitespace()
            .any(|x| x == format!("version:{version}")));
        bytes[0] ^= 1;
        assert!(public.verify(&bytes, &signature, true).is_err());
        println!("{platform}: verified {version}");
    }
}
