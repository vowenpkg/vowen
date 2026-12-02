#![no_main]

use libfuzzer_sys::fuzz_target;
use vowen_purl_guard::purl::canonicalize_registry_path;

fuzz_target!(|data: &[u8]| {
    let Ok(raw_path) = std::str::from_utf8(data) else {
        return;
    };
    if let Ok(decoded) = canonicalize_registry_path(raw_path) {
        assert!(!decoded.bytes().any(|b| b < 0x20 || b == 0x7f));
        assert!(!decoded.contains(['?', '#', '\\', ';']));
        assert!(!decoded.contains("//"));
        assert!(!decoded.split('/').any(|seg| seg == "." || seg == ".."));
        assert!(!decoded.as_bytes().windows(3).any(|w| {
            w[0] == b'%' && w[1].is_ascii_hexdigit() && w[2].is_ascii_hexdigit()
        }));
        assert_eq!(canonicalize_registry_path(&decoded), Ok(decoded));
    }
});
