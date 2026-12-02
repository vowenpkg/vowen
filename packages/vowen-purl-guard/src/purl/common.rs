use std::fmt;

use percent_encoding::percent_decode_str;

use super::PackageUrl;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathValidationError {
    MalformedPercentEncoding,
    MultiEncodedPercentEscape,
    ControlCharacter,
    EncodedDelimiter,
    MatrixParameter,
    DotSegmentTraversal,
    DuplicateSlash,
}

impl fmt::Display for PathValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::MalformedPercentEncoding => "malformed percent-encoding",
            Self::MultiEncodedPercentEscape => "multi-encoded percent-escape",
            Self::ControlCharacter => "control character in path",
            Self::EncodedDelimiter => "encoded query, fragment, or backslash delimiter",
            Self::MatrixParameter => "matrix parameter in path",
            Self::DotSegmentTraversal => "dot-segment traversal in path",
            Self::DuplicateSlash => "duplicate slash in path",
        };
        f.write_str(message)
    }
}

fn has_malformed_percent_escape(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len()
                || !bytes[index + 1].is_ascii_hexdigit()
                || !bytes[index + 2].is_ascii_hexdigit()
            {
                return true;
            }
            index += 3;
        } else {
            index += 1;
        }
    }
    false
}

fn has_dot_segment(path: &str) -> bool {
    path.split('/')
        .any(|segment| segment == "." || segment == "..")
}

pub fn canonicalize_registry_path(raw_path: &str) -> Result<String, PathValidationError> {
    if has_malformed_percent_escape(raw_path) {
        return Err(PathValidationError::MalformedPercentEncoding);
    }
    if raw_path.contains(';') {
        return Err(PathValidationError::MatrixParameter);
    }
    if raw_path.contains("//") {
        return Err(PathValidationError::DuplicateSlash);
    }
    if has_dot_segment(raw_path) {
        return Err(PathValidationError::DotSegmentTraversal);
    }

    let decoded = percent_decode_str(raw_path)
        .decode_utf8()
        .map_err(|_| PathValidationError::MalformedPercentEncoding)?
        .into_owned();

    if decoded.contains('%') {
        return Err(PathValidationError::MultiEncodedPercentEscape);
    }
    if decoded.bytes().any(|byte| byte < 0x20 || byte == 0x7f) {
        return Err(PathValidationError::ControlCharacter);
    }
    if decoded.contains(['?', '#', '\\']) {
        return Err(PathValidationError::EncodedDelimiter);
    }
    if decoded.contains(';') {
        return Err(PathValidationError::MatrixParameter);
    }
    if decoded.contains("//") {
        return Err(PathValidationError::DuplicateSlash);
    }
    if has_dot_segment(&decoded) {
        return Err(PathValidationError::DotSegmentTraversal);
    }

    Ok(decoded)
}

const MAX_NAME_LENGTH: usize = 512;
const MAX_LEAF_NAME_LENGTH: usize = 214;
const MAX_VERSION_LENGTH: usize = 256;

fn has_shell_injection_char(value: &str) -> bool {
    value.bytes().any(|byte| {
        byte <= 0x1f
            || byte == 0x7f
            || matches!(
                byte,
                b'$' | b'&' | b'(' | b')' | b';' | b'<' | b'>' | b'\\' | b'`' | b'|'
            )
    })
}

pub(super) fn package(ecosystem: &'static str, name: &str, version: &str) -> Option<PackageUrl> {
    if name.is_empty()
        || version.is_empty()
        || name.trim() != name
        || version.trim() != version
        || name.len() > MAX_NAME_LENGTH
        || name.rsplit('/').next().unwrap_or(name).len() > MAX_LEAF_NAME_LENGTH
        || version.len() > MAX_VERSION_LENGTH
        || has_shell_injection_char(name)
        || has_shell_injection_char(version)
    {
        return None;
    }
    Some(PackageUrl {
        ecosystem,
        name: name.to_owned(),
        version: version.to_owned(),
    })
}

pub(super) fn path_segments(path: &str) -> Vec<&str> {
    path.split('/')
        .filter(|segment| !segment.is_empty())
        .collect()
}

pub(super) fn filename(path: &str) -> Option<&str> {
    path_segments(path).last().copied()
}

pub(super) fn has_version_shape(value: &str) -> bool {
    value.as_bytes().first().is_some_and(u8::is_ascii_digit)
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".+-_!".contains(&byte))
}

pub(super) fn strip_known_suffix<'a>(value: &'a str, suffixes: &[&str]) -> Option<&'a str> {
    suffixes
        .iter()
        .find_map(|suffix| value.strip_suffix(suffix))
}

pub(super) fn split_filename_version<'a>(
    filename: &'a str,
    suffixes: &[&str],
) -> Option<(&'a str, &'a str)> {
    let stem = strip_known_suffix(filename, suffixes)?;
    let (name, version) = stem.rsplit_once('-')?;
    (!name.is_empty() && has_version_shape(version)).then_some((name, version))
}

pub(super) fn decode_go_module_path(module_path: &str) -> Option<String> {
    let mut decoded = String::with_capacity(module_path.len());
    let mut chars = module_path.chars();
    while let Some(ch) = chars.next() {
        if ch != '!' {
            decoded.push(ch);
            continue;
        }
        let escaped = chars.next()?;
        if !escaped.is_ascii_lowercase() {
            return None;
        }
        decoded.push(escaped.to_ascii_uppercase());
    }
    Some(decoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_package_fields() {
        assert!(package("npm", "", "1.0.0").is_none());
        assert!(package("npm", "lodash", "").is_none());
        assert!(package("npm", " lodash", "1.0.0").is_none());
        assert!(package("npm", "lodash", "1.0.0 ").is_none());
        assert!(package("npm", "lodash$(id)", "1.0.0").is_none());
        assert!(package("npm", "lodash", "1.0.0|cat").is_none());
        assert!(package("npm", &"a".repeat(215), "1.0.0").is_none());
        assert!(package("npm", "lodash", &"1".repeat(257)).is_none());
        assert!(package("golang", &format!("{}/pkg", "a".repeat(510)), "v1.0.0").is_none());
        let purl = package("npm", "lodash", "1.0.0").unwrap();
        assert_eq!(purl.ecosystem, "npm");
        assert_eq!(purl.name, "lodash");
        assert_eq!(purl.version, "1.0.0");
    }

    #[test]
    fn splits_and_decodes_paths_and_go_modules() {
        assert_eq!(path_segments("/a//b/c/"), vec!["a", "b", "c"]);
        assert_eq!(filename("/a/b/c.tgz"), Some("c.tgz"));
        assert_eq!(filename("/"), None);
        assert_eq!(
            split_filename_version("pkg-1.2.3.tar.gz", &[".tar.gz", ".zip"]),
            Some(("pkg", "1.2.3"))
        );
        assert_eq!(split_filename_version("-1.2.3.tar.gz", &[".tar.gz"]), None);
        assert_eq!(
            decode_go_module_path("github.com/!azure/!g!o"),
            Some("github.com/Azure/GO".to_owned())
        );
        assert_eq!(decode_go_module_path("github.com/!"), None);
        assert_eq!(decode_go_module_path("github.com/!A"), None);
    }

    #[test]
    fn canonicalizes_valid_paths_and_rejects_bogus_encodings() {
        assert_eq!(
            canonicalize_registry_path("/@scope%2fname"),
            Ok("/@scope/name".to_owned())
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%2d/pkg-1.0.0.tgz"),
            Ok("/pkg/-/pkg-1.0.0.tgz".to_owned())
        );

        assert_eq!(
            canonicalize_registry_path("/pkg/%2/pkg-1.0.0.tgz"),
            Err(PathValidationError::MalformedPercentEncoding)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%FF/pkg-1.0.0.tgz"),
            Err(PathValidationError::MalformedPercentEncoding)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%252d/pkg-1.0.0.tgz"),
            Err(PathValidationError::MultiEncodedPercentEscape)
        );
        assert_eq!(
            canonicalize_registry_path("/p%25"),
            Err(PathValidationError::MultiEncodedPercentEscape)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%00/pkg-1.0.0.tgz"),
            Err(PathValidationError::ControlCharacter)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%3f/pkg-1.0.0.tgz"),
            Err(PathValidationError::EncodedDelimiter)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%23/pkg-1.0.0.tgz"),
            Err(PathValidationError::EncodedDelimiter)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%5c/pkg-1.0.0.tgz"),
            Err(PathValidationError::EncodedDelimiter)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/-/pkg-1.0.0.tgz;v=1"),
            Err(PathValidationError::MatrixParameter)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/-/pkg-1.0.0.tgz%3bv=1"),
            Err(PathValidationError::MatrixParameter)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/-/../pkg-1.0.0.tgz"),
            Err(PathValidationError::DotSegmentTraversal)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/-/%2e%2e/pkg-1.0.0.tgz"),
            Err(PathValidationError::DotSegmentTraversal)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg//-/pkg-1.0.0.tgz"),
            Err(PathValidationError::DuplicateSlash)
        );
        assert_eq!(
            canonicalize_registry_path("/pkg/%2f-/pkg-1.0.0.tgz"),
            Err(PathValidationError::DuplicateSlash)
        );
        for err in [
            PathValidationError::MalformedPercentEncoding,
            PathValidationError::MultiEncodedPercentEscape,
            PathValidationError::ControlCharacter,
            PathValidationError::EncodedDelimiter,
            PathValidationError::MatrixParameter,
            PathValidationError::DotSegmentTraversal,
            PathValidationError::DuplicateSlash,
        ] {
            assert!(!err.to_string().is_empty());
        }
    }
}
