use vowen_purl_guard::purl::{canonicalize_registry_path, from_registry_url};

struct XorShift64(u64);

impl XorShift64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_usize(&mut self, upper: usize) -> usize {
        (self.next_u64() as usize) % upper
    }
}

const SEED_URLS: &[&str] = &[
    "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz",
    "https://registry.npmjs.org/@scope/name/-/name-1.2.3.tgz",
    "https://files.pythonhosted.org/packages/aa/requests-2.32.0-py3-none-any.whl",
    "https://static.crates.io/crates/serde/serde-1.0.2.crate",
    "https://crates.io/api/v1/crates/serde/1.0.2/download",
    "https://proxy.golang.org/github.com/!azure/uuid/@v/v1.2.3.zip",
    "https://proxy.golang.org/scenery.sh/@v/v1.0.0.zip",
    "https://api.nuget.org/v3-flatcontainer/newtonsoft.json/13.0.1/newtonsoft.json.13.0.1.nupkg",
    "https://repo.maven.apache.org/maven2/org/apache/logging/log4j/log4j-core/2.23.1/log4j-core-2.23.1.jar",
    "https://rubygems.org/gems/rails-7.1.0.gem",
];

const ADVERSARIAL_TOKENS: &[&str] = &[
    "%252d",
    "%257a",
    ";v=1",
    "%3bv=1",
    "/../",
    "/%2e%2e/",
    "//",
    "%3f",
    "%23",
    "%5c",
    "%00",
    "%ZZ",
];

const FUZZ_ALPHABET: &[u8] =
    b"abcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()/@:%?;#\\ \t\n\x7f";

fn random_string(rng: &mut XorShift64, max_len: usize) -> String {
    let len = rng.next_usize(max_len + 1);
    let mut out = String::with_capacity(len);
    for _ in 0..len {
        let byte = FUZZ_ALPHABET[rng.next_usize(FUZZ_ALPHABET.len())];
        out.push(byte as char);
    }
    out
}

#[test]
fn fuzz_canonicalize_registry_path_invariants() {
    let mut rng = XorShift64(0x9e37_79b9_7f4a_7c15);
    for _ in 0..10_000 {
        let candidate = if rng.next_usize(4) == 0 {
            let mut s = random_string(&mut rng, 48);
            let token = ADVERSARIAL_TOKENS[rng.next_usize(ADVERSARIAL_TOKENS.len())];
            let pos = rng.next_usize(s.len() + 1);
            s.insert_str(pos, token);
            s
        } else {
            format!("/{}", random_string(&mut rng, 64))
        };

        if let Ok(decoded) = canonicalize_registry_path(&candidate) {
            assert!(
                !decoded.bytes().any(|b| b < 0x20 || b == 0x7f),
                "control byte in {decoded:?}"
            );
            assert!(
                !decoded.contains(['?', '#', '\\', ';']),
                "delimiter in {decoded:?}"
            );
            assert!(!decoded.contains("//"), "duplicate slash in {decoded:?}");
            assert!(
                !decoded.split('/').any(|seg| seg == "." || seg == ".."),
                "dot segment in {decoded:?}"
            );
            assert!(
                !decoded.as_bytes().windows(3).any(|w| {
                    w[0] == b'%' && w[1].is_ascii_hexdigit() && w[2].is_ascii_hexdigit()
                }),
                "multi-encoded escape in {decoded:?}"
            );
            assert_eq!(canonicalize_registry_path(&decoded), Ok(decoded));
        }
    }
}

#[test]
fn fuzz_from_registry_url_never_panics_and_holds_invariants() {
    let mut rng = XorShift64(0x517c_c1b7_2722_0a95);
    for _ in 0..10_000 {
        let url = if rng.next_usize(2) == 0 {
            let base = SEED_URLS[rng.next_usize(SEED_URLS.len())];
            let mut mutated = base.to_owned();
            let op = rng.next_usize(3);
            if op == 0 {
                let extra = random_string(&mut rng, 16);
                let pos = 8 + rng.next_usize(mutated.len().saturating_sub(8) + 1);
                if mutated.is_char_boundary(pos) {
                    mutated.insert_str(pos, &extra);
                }
            } else if op == 1 && mutated.len() > 12 {
                let cut = 8 + rng.next_usize(mutated.len() - 8);
                if mutated.is_char_boundary(cut) {
                    mutated.truncate(cut);
                }
            } else {
                let token = ADVERSARIAL_TOKENS[rng.next_usize(ADVERSARIAL_TOKENS.len())];
                mutated.push_str(token);
            }
            mutated
        } else {
            format!("https://registry.npmjs.org/{}", random_string(&mut rng, 64))
        };

        if let Some(purl) = from_registry_url(&url) {
            let formatted = purl.as_string();
            assert!(formatted.starts_with("pkg:"), "{formatted}");
            assert!(formatted.contains('@'), "{formatted}");
            assert!(purl.name.len() <= 512, "name too long: {}", purl.name.len());
            assert!(
                purl.version.len() <= 256,
                "version too long: {}",
                purl.version.len()
            );
            assert_eq!(purl.name.trim(), purl.name);
            assert_eq!(purl.version.trim(), purl.version);
            assert!(!purl.name.is_empty());
            assert!(!purl.version.is_empty());
        }
    }
}

#[test]
fn fuzz_adversarial_mutations_never_bypass_path_validation() {
    let mut rng = XorShift64(0xa076_1d64_78bd_642f);
    for base in SEED_URLS {
        let path_start = base.find(".org").or_else(|| base.find(".io")).unwrap() + 4;
        let raw_path = &base[path_start..];
        for token in ADVERSARIAL_TOKENS {
            let pos = rng.next_usize(raw_path.len() + 1);
            let mut mutated_path = raw_path.to_owned();
            mutated_path.insert_str(pos, token);
            assert!(
                canonicalize_registry_path(&mutated_path).is_err(),
                "expected Err for {mutated_path:?}"
            );
        }
    }
}
