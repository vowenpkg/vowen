use std::{collections::HashSet, sync::LazyLock};

use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};
use url::Url;

mod common;
pub use common::{PathValidationError, canonicalize_registry_path};
use common::{
    decode_go_module_path, filename, has_version_shape, package, path_segments,
    split_filename_version, strip_known_suffix,
};

const PURL_ENCODE: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'!')
    .add(b'"')
    .add(b'#')
    .add(b'$')
    .add(b'%')
    .add(b'&')
    .add(b'\'')
    .add(b'(')
    .add(b')')
    .add(b'*')
    .add(b'+')
    .add(b',')
    .add(b';')
    .add(b'<')
    .add(b'=')
    .add(b'>')
    .add(b'`')
    .add(b'?')
    .add(b'@')
    .add(b'[')
    .add(b'\\')
    .add(b']')
    .add(b'^')
    .add(b'{')
    .add(b'|')
    .add(b'}');

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageUrl {
    pub ecosystem: &'static str,
    pub name: String,
    pub version: String,
}

impl PackageUrl {
    pub fn as_string(&self) -> String {
        format!(
            "pkg:{}/{}@{}",
            self.ecosystem,
            utf8_percent_encode(&self.name, PURL_ENCODE),
            utf8_percent_encode(&self.version, PURL_ENCODE)
        )
    }
}

fn decoded_path(url: &Url) -> Option<String> {
    canonicalize_registry_path(url.path()).ok()
}

static NPM_BUILTIN_NAMES: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    let names: Vec<&'static str> =
        serde_json::from_str(include_str!("../data/npm/builtin-names.json"))
            .expect("valid builtin-names.json");
    names.into_iter().collect()
});

static NPM_LEGACY_NAMES: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    let names: Vec<&'static str> =
        serde_json::from_str(include_str!("../data/npm/legacy-names.generated.json"))
            .expect("valid legacy-names.generated.json");
    names.into_iter().collect()
});

pub fn is_npm_builtin_name(name: &str) -> bool {
    NPM_BUILTIN_NAMES.contains(name)
}

pub fn is_npm_legacy_name(name: &str) -> bool {
    NPM_LEGACY_NAMES.contains(name)
}

fn parse_npm(path: &str) -> Option<PackageUrl> {
    let path = path.strip_prefix('/')?;
    let (pkg_path, filename) = path.rsplit_once("/-/")?;
    let (name, package_name) = if let Some(scoped) = pkg_path.strip_prefix('@') {
        let (scope, name) = scoped.split_once('/')?;
        if scope.is_empty() || scope.starts_with(['.', '_']) {
            return None;
        }
        (format!("@{scope}/{name}"), name)
    } else {
        (pkg_path.to_owned(), pkg_path)
    };
    if package_name.is_empty()
        || package_name.contains('/')
        || package_name.starts_with(['.', '_'])
        || name.eq_ignore_ascii_case("favicon.ico")
        || name.eq_ignore_ascii_case("node_modules")
        || filename.contains('/')
    {
        return None;
    }
    if !is_npm_legacy_name(&name)
        && (name.len() > 214
            || name.bytes().any(|byte| byte.is_ascii_uppercase())
            || package_name
                .bytes()
                .any(|byte| matches!(byte, b'~' | b'\'' | b'!' | b'(' | b')' | b'*'))
            || is_npm_builtin_name(&name))
    {
        return None;
    }
    let stem = filename.strip_suffix(".tgz")?;
    let prefix = format!("{package_name}-");
    let version = stem.strip_prefix(&prefix)?;
    has_version_shape(version)
        .then(|| package("npm", &name, version))
        .flatten()
}

fn normalize_python_name(name: &str) -> String {
    name.to_ascii_lowercase()
        .chars()
        .map(|ch| if matches!(ch, '_' | '.') { '-' } else { ch })
        .collect()
}

fn parse_python(path: &str) -> Option<PackageUrl> {
    let filename = filename(path)?;
    if let Some((name, version)) = split_filename_version(filename, &[".tar.gz", ".zip"]) {
        return package("pypi", &normalize_python_name(name), version);
    }
    let filename = strip_known_suffix(filename, &[".metadata"]).unwrap_or(filename);
    let filename = filename.strip_suffix(".whl")?;
    let fields: Vec<_> = filename.split('-').collect();
    if fields.len() < 5 {
        return None;
    }
    let version_index = fields.len() - 4;
    let (name, version) = if version_index > 1 && has_version_shape(fields[version_index - 1]) {
        (
            fields[..version_index - 1].join("-"),
            fields[version_index - 1],
        )
    } else {
        (fields[..version_index].join("-"), fields[version_index])
    };
    if !has_version_shape(version) {
        return None;
    }
    package("pypi", &normalize_python_name(&name), version)
}

fn parse_cargo(path: &str) -> Option<PackageUrl> {
    let parts = path_segments(path);
    if parts.len() == 4 && parts[0] == "crates" && parts[3] == "download" {
        return has_version_shape(parts[2])
            .then(|| package("cargo", parts[1], parts[2]))
            .flatten();
    }
    if parts.len() >= 3 && parts[parts.len() - 3] == "crates" {
        let name = parts[parts.len() - 2];
        let artifact = parts[parts.len() - 1];
        let artifact = artifact
            .strip_suffix(".crate")
            .or_else(|| artifact.strip_suffix(".download"))?;
        let version = artifact.strip_prefix(&format!("{name}-"))?;
        return has_version_shape(version)
            .then(|| package("cargo", name, version))
            .flatten();
    }
    if parts.len() == 6 && parts[0..3] == ["api", "v1", "crates"] && parts[5] == "download" {
        return has_version_shape(parts[4])
            .then(|| package("cargo", parts[3], parts[4]))
            .flatten();
    }
    None
}

// Emit `pkg:golang/` for current API compatibility while preserving module casing
// and supporting 0-segment Go module paths (pending the greenfield `pkg:go` type).
fn parse_go(path: &str) -> Option<PackageUrl> {
    let (module, tail) = path.strip_prefix('/')?.split_once("/@v/")?;
    let (raw_version, extension) = tail.rsplit_once('.')?;
    let version = decode_go_module_path(raw_version)?;
    if !matches!(extension, "zip" | "mod" | "info")
        || !version.starts_with('v')
        || !has_version_shape(version.strip_prefix('v')?)
    {
        return None;
    }
    package("golang", &decode_go_module_path(module)?, &version)
}

fn parse_nuget(path: &str) -> Option<PackageUrl> {
    let mut parts = path.strip_prefix("/v3-flatcontainer/")?.split('/');
    let name = parts.next()?;
    let version = parts.next()?;
    let filename = parts.next()?;
    if parts.next().is_some() || !has_version_shape(version) {
        return None;
    }
    let expected = format!("{name}.{version}.nupkg");
    filename
        .eq_ignore_ascii_case(&expected)
        .then(|| package("nuget", &name.to_ascii_lowercase(), version))
        .flatten()
}

fn parse_maven(path: &str) -> Option<PackageUrl> {
    let path = path.strip_prefix("/maven2").unwrap_or(path);
    let parts: Vec<_> = path.strip_prefix('/')?.split('/').collect();
    if parts.len() < 4 {
        return None;
    }
    let file = parts.last()?;
    let version = parts.get(parts.len() - 2)?;
    let artifact = parts.get(parts.len() - 3)?;
    if !has_version_shape(version) {
        return None;
    }
    let group = parts[..parts.len() - 3].join(".");
    let expected_prefix = format!("{artifact}-{version}");
    if !file.starts_with(&expected_prefix) || !file[expected_prefix.len()..].starts_with('.') {
        return None;
    }
    package("maven", &format!("{group}/{artifact}"), version)
}

fn parse_gem(path: &str) -> Option<PackageUrl> {
    let path = path
        .strip_prefix("/gems/")
        .or_else(|| path.strip_prefix("/quick/Marshal"))?;
    let filename = path.rsplit('/').next()?;
    let stem = strip_known_suffix(filename, &[".gemspec.rz", ".gem"])?;
    let mut version_start = None;
    let mut version_end = None;
    for (index, part) in stem.split('-').enumerate() {
        if version_start.is_none() {
            if has_version_shape(part) {
                version_start = Some(index);
                version_end = Some(index);
            }
        } else if part
            .bytes()
            .all(|byte| byte.is_ascii_digit() || byte == b'.')
        {
            version_end = Some(index);
        } else {
            break;
        }
    }
    let start = version_start?;
    let end = version_end?;
    let parts: Vec<_> = stem.split('-').collect();
    let name = parts[..start].join("-");
    let version = parts[start..=end].join("-");
    package("gem", &name, &version)
}

/// Parse a package archive URL into its PURL. A `None` result means the URL
/// did not match one of the supported package archive layouts.
pub fn from_registry_url(input: &str) -> Option<PackageUrl> {
    let url = Url::parse(input).ok()?;
    let path = decoded_path(&url)?;
    parse_npm(&path)
        .or_else(|| parse_python(&path))
        .or_else(|| parse_cargo(&path))
        .or_else(|| parse_go(&path))
        .or_else(|| parse_nuget(&path))
        .or_else(|| parse_maven(&path))
        .or_else(|| parse_gem(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_supported_registry_artifacts() {
        let cases = [
            (
                "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz",
                "pkg:npm/lodash@4.17.21",
            ),
            (
                "https://registry.npmjs.org/@scope/name/-/name-1.2.3.tgz",
                "pkg:npm/%40scope/name@1.2.3",
            ),
            (
                "https://files.pythonhosted.org/packages/foo-1.2.3.tar.gz",
                "pkg:pypi/foo@1.2.3",
            ),
            (
                "https://files.pythonhosted.org/packages/aa/requests-2.32.0-py3-none-any.whl",
                "pkg:pypi/requests@2.32.0",
            ),
            (
                "https://files.pythonhosted.org/packages/aa/acme_tools-1.4.0rc2-py3-none-any.whl",
                "pkg:pypi/acme-tools@1.4.0rc2",
            ),
            (
                "https://files.pythonhosted.org/packages/aa/acme-tools-2.0.0.post1.tar.gz",
                "pkg:pypi/acme-tools@2.0.0.post1",
            ),
            (
                "https://files.pythonhosted.org/packages/aa/acme_tools-1.2.3-1-py3-none-any.whl",
                "pkg:pypi/acme-tools@1.2.3",
            ),
            (
                "https://files.pythonhosted.org/packages/aa/acme_tools-1.2.3-1-py3-none-any.whl.metadata",
                "pkg:pypi/acme-tools@1.2.3",
            ),
            (
                "https://static.crates.io/crates/serde/serde-1.0.2.crate",
                "pkg:cargo/serde@1.0.2",
            ),
            (
                "https://static.crates.io/crates/serde/serde-1.0.2.download",
                "pkg:cargo/serde@1.0.2",
            ),
            (
                "https://crates.io/api/v1/crates/serde/1.0.2/download",
                "pkg:cargo/serde@1.0.2",
            ),
            (
                "https://static.crates.io/crates/serde/1.0.2/download",
                "pkg:cargo/serde@1.0.2",
            ),
            (
                "https://static.crates.io/crates/color_quant/2.0.0/download",
                "pkg:cargo/color_quant@2.0.0",
            ),
            (
                "https://proxy.golang.org/github.com/!azure/uuid/@v/v1.2.3.zip",
                "pkg:golang/github.com/Azure/uuid@v1.2.3",
            ),
            (
                "https://proxy.golang.org/github.com/!azure/uuid/@v/v1.2.3.mod",
                "pkg:golang/github.com/Azure/uuid@v1.2.3",
            ),
            (
                "https://proxy.golang.org/github.com/!azure/uuid/@v/v1.2.3.info",
                "pkg:golang/github.com/Azure/uuid@v1.2.3",
            ),
            (
                "https://proxy.golang.org/scenery.sh/@v/v1.0.0.zip",
                "pkg:golang/scenery.sh@v1.0.0",
            ),
            (
                "https://proxy.golang.org/hakurei.app/@v/v0.3.1.mod",
                "pkg:golang/hakurei.app@v0.3.1",
            ),
            (
                "https://api.nuget.org/v3-flatcontainer/newtonsoft.json/13.0.1/newtonsoft.json.13.0.1.nupkg",
                "pkg:nuget/newtonsoft.json@13.0.1",
            ),
            (
                "https://api.nuget.org/v3-flatcontainer/runtime/4.0.0.0/runtime.4.0.0.0.nupkg",
                "pkg:nuget/runtime@4.0.0.0",
            ),
            (
                "https://repo.maven.apache.org/maven2/org/apache/logging/log4j/log4j-core/2.23.1/log4j-core-2.23.1.jar",
                "pkg:maven/org.apache.logging.log4j/log4j-core@2.23.1",
            ),
            (
                "https://rubygems.org/gems/rails-7.1.0.gem",
                "pkg:gem/rails@7.1.0",
            ),
            (
                "https://rubygems.org/gems/nokogiri-1.16.0-x86_64-linux.gem",
                "pkg:gem/nokogiri@1.16.0",
            ),
            (
                "https://rubygems.org/gems/foo-1.2.0-1-x86_64-linux.gem",
                "pkg:gem/foo@1.2.0-1",
            ),
            (
                "https://rubygems.org/quick/Marshal.4.8/rails-7.1.2.gemspec.rz",
                "pkg:gem/rails@7.1.2",
            ),
        ];
        for (url, expected) in cases {
            assert_eq!(
                from_registry_url(url)
                    .map(|purl| purl.as_string())
                    .as_deref(),
                Some(expected),
                "{url}"
            );
        }
    }

    #[test]
    fn rejects_incomplete_or_malformed_artifact_paths() {
        let invalid = [
            "not-a-url",
            "https://registry.npmjs.org/%FF/-/a-1.0.0.tgz",
            "https://registry.npmjs.org/lodash/-/lodash-latest.tgz",
            "https://registry.npmjs.org/@scope//-/foo-1.0.0.tgz",
            "https://registry.npmjs.org/a/b/-/b-1.0.0.tgz",
            "https://registry.npmjs.org/lodash/-/lodash-1.0.0.tgz/extra",
            "https://files.pythonhosted.org/packages/foo-1.0.0-py3.whl",
            "https://files.pythonhosted.org/packages/foo-latest-py3-none-any.whl",
            "https://static.crates.io/crates/serde/serde-latest.crate",
            "https://static.crates.io/crates/serde/latest/download",
            "https://crates.io/api/v1/crates/serde/latest/download",
            "https://proxy.golang.org/github.com/!Azure/uuid/@v/v1.2.3.zip",
            "https://proxy.golang.org/github.com/pkg/errors/@v/v1.2.3.txt",
            "https://proxy.golang.org/github.com/pkg/errors/@v/latest.zip",
            "https://api.nuget.org/v3-flatcontainer/foo/1.2.3/not-foo.1.2.3.nupkg",
            "https://api.nuget.org/v3-flatcontainer/foo/latest/foo.latest.nupkg",
            "https://api.nuget.org/v3-flatcontainer/foo/1.2.3/foo.1.2.3.nupkg/extra",
            "https://repo.maven.apache.org/maven2/foo/1.0.0/foo-1.0.0.jar",
            "https://repo.maven.apache.org/maven2/org/example/foo/latest/foo-latest.jar",
            "https://repo.maven.apache.org/maven2/org/example/foo/1.0.0/bar-1.0.0.jar",
            "https://rubygems.org/gems/1.0.0.gem",
            "https://rubygems.org/gems/rails-latest.gem",
            "https://registry.npmjs.org/pkg/%252d/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz;v=1",
            "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz%3bv=1",
            "https://registry.npmjs.org/pkg/-/%2e%2e/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%3f/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%23/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%5c/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%00/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg//-/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%2f-/pkg-1.0.0.tgz",
        ];
        for url in invalid {
            assert!(from_registry_url(url).is_none(), "{url}");
        }
    }

    #[test]
    fn parses_single_encoded_delimiters_extensions_and_prefixes() {
        let cases = [
            (
                "https://registry.npmjs.org/pkg/%2d/pkg-1.0.0.tgz",
                "pkg:npm/pkg@1.0.0",
            ),
            (
                "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tg%7a",
                "pkg:npm/pkg@1.0.0",
            ),
            (
                "https://files.pythonhosted.org/packages/aa/requests-2.32.0-py3-none-any.wh%6c",
                "pkg:pypi/requests@2.32.0",
            ),
            (
                "https://crates.io/%61pi/v1/crates/serde/1.0.2/downloa%64",
                "pkg:cargo/serde@1.0.2",
            ),
            (
                "https://rubygems.org/%67ems/rails-7.1.0.ge%6d",
                "pkg:gem/rails@7.1.0",
            ),
            (
                "https://proxy.golang.org/github.com/!azure/uuid/@v/v1.2.3.zi%70",
                "pkg:golang/github.com/Azure/uuid@v1.2.3",
            ),
            (
                "https://repo.maven.apache.org/%6daven2/org/apache/logging/log4j/log4j-core/2.23.1/log4j-core-2.23.1.ja%72",
                "pkg:maven/org.apache.logging.log4j/log4j-core@2.23.1",
            ),
            (
                "https://api.nuget.org/%763-flatcontainer/newtonsoft.json/13.0.1/newtonsoft.json.13.0.1.nupk%67",
                "pkg:nuget/newtonsoft.json@13.0.1",
            ),
            (
                "https://proxy.golang.org/github.com/!azure/uuid/@v/v1.0.0-!r!c1.zip",
                "pkg:golang/github.com/Azure/uuid@v1.0.0-RC1",
            ),
        ];
        for (url, expected) in cases {
            assert_eq!(
                from_registry_url(url)
                    .map(|purl| purl.as_string())
                    .as_deref(),
                Some(expected),
                "{url}"
            );
        }
    }

    #[test]
    fn enforces_npm_names_and_spec_purl_encoding() {
        assert_eq!(
            from_registry_url("https://registry.npmjs.org/JSONStream/-/JSONStream-1.3.5.tgz")
                .map(|purl| purl.as_string())
                .as_deref(),
            Some("pkg:npm/JSONStream@1.3.5")
        );

        for bad in [
            "https://registry.npmjs.org/node_modules/-/node_modules-1.0.0.tgz",
            "https://registry.npmjs.org/favicon.ico/-/favicon.ico-1.0.0.tgz",
            "https://registry.npmjs.org/.hidden/-/.hidden-1.0.0.tgz",
            "https://registry.npmjs.org/_private/-/_private-1.0.0.tgz",
            "https://registry.npmjs.org/@_scope/pkg/-/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/NotALegacyPkg/-/NotALegacyPkg-1.0.0.tgz",
            "https://registry.npmjs.org/worker_threads/-/worker_threads-1.0.0.tgz",
            "https://registry.npmjs.org/bad~name/-/bad~name-1.0.0.tgz",
            &format!(
                "https://registry.npmjs.org/{0}/-/{0}-1.0.0.tgz",
                "a".repeat(215)
            ),
        ] {
            assert!(from_registry_url(bad).is_none(), "{bad}");
        }

        let purl = PackageUrl {
            ecosystem: "generic",
            name: "foo:bar!()' *".to_owned(),
            version: "1.0.0:rc1".to_owned(),
        };
        assert_eq!(
            purl.as_string(),
            "pkg:generic/foo:bar%21%28%29%27%20%2A@1.0.0:rc1"
        );
    }
}
