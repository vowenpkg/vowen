#![no_main]

use libfuzzer_sys::fuzz_target;
use vowen_purl_guard::purl::from_registry_url;

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else {
        return;
    };
    if let Some(purl) = from_registry_url(input) {
        let formatted = purl.as_string();
        assert!(formatted.starts_with("pkg:"));
        assert!(formatted.contains('@'));
        assert!(purl.name.len() <= 512);
        assert!(purl.version.len() <= 256);
        assert_eq!(purl.name.trim(), purl.name);
        assert_eq!(purl.version.trim(), purl.version);
        assert!(!purl.name.is_empty());
        assert!(!purl.version.is_empty());
    }
});
