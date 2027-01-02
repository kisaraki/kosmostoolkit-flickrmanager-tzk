// The desktop process chooses one language before creating windows or starting OAuth.
use std::sync::{LazyLock, OnceLock};

static ENGLISH: OnceLock<bool> = OnceLock::new();
static CATALOG: LazyLock<serde_json::Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/messages.json")).expect("invalid messages.json")
});

pub fn initialize(english: bool) {
    let _ = ENGLISH.set(english);
}

pub fn language() -> &'static str {
    if ENGLISH.get() == Some(&true) {
        "en"
    } else {
        "zh-Hant"
    }
}

pub fn label(key: &str) -> &'static str {
    CATALOG["ui"][key][language()]
        .as_str()
        .expect("missing desktop label")
}
