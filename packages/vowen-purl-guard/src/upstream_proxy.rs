use base64::Engine;
use hudsucker::hyper::{Uri, header::HeaderValue};
use percent_encoding::percent_decode_str;
use url::Url;

#[derive(Clone, Debug)]
pub struct UpstreamProxy {
    pub uri: Uri,
    pub authorization: Option<HeaderValue>,
}

impl UpstreamProxy {
    pub fn from_environment() -> Result<Option<Self>, String> {
        Self::from_env_lookup(&|key| std::env::var(key).ok())
    }

    fn from_env_lookup(lookup: &dyn Fn(&str) -> Option<String>) -> Result<Option<Self>, String> {
        for key in [
            "HTTPS_PROXY",
            "https_proxy",
            "ALL_PROXY",
            "all_proxy",
            "HTTP_PROXY",
            "http_proxy",
        ] {
            if let Some(value) = lookup(key) {
                if value.trim().is_empty() {
                    continue;
                }
                return Self::parse(&value).map(Some);
            }
        }
        Ok(None)
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        let url =
            Url::parse(value).map_err(|error| format!("Invalid upstream proxy URL: {error}"))?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(format!(
                "Unsupported upstream proxy scheme {}; VPG supports HTTP and HTTPS CONNECT proxies",
                url.scheme()
            ));
        }
        let host = url.host_str();
        let port = url.port_or_known_default();
        let credentials = if url.username().is_empty() && url.password().is_none() {
            None
        } else {
            let username = percent_decode_str(url.username()).decode_utf8_lossy();
            let password =
                percent_decode_str(url.password().unwrap_or_default()).decode_utf8_lossy();
            Some(format!("{username}:{password}"))
        };
        Self::from_parts(url.scheme(), host, port, credentials.as_deref())
    }

    fn from_parts(
        scheme: &str,
        host: Option<&str>,
        port: Option<u16>,
        credentials: Option<&str>,
    ) -> Result<Self, String> {
        let host = host
            .filter(|host| !host.is_empty())
            .ok_or("Upstream proxy URL must include a host")?
            .to_owned();
        let port = port.ok_or("Upstream proxy URL must include a valid port")?;

        let authorization = match credentials {
            None => None,
            Some(credentials) => {
                let encoded = base64::engine::general_purpose::STANDARD.encode(credentials);
                Some(
                    HeaderValue::from_str(&format!("Basic {encoded}"))
                        .map_err(|error| format!("Invalid upstream proxy credentials: {error}"))?,
                )
            }
        };

        let authority = format!("{host}:{port}");
        let uri = format!("{scheme}://{authority}")
            .parse()
            .map_err(|error| format!("Invalid upstream proxy authority: {error}"))?;
        Ok(Self { uri, authorization })
    }
}

#[cfg(test)]
mod tests {
    use super::UpstreamProxy;
    use hudsucker::{
        hyper::Uri,
        hyper_util::client::legacy::connect::{HttpConnector, proxy::Tunnel},
    };
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    use tower_service::Service;

    #[test]
    fn parses_http_proxy_and_discards_path_and_query() {
        let proxy = UpstreamProxy::parse("http://proxy.example:8080/path?q=secret").unwrap();
        assert_eq!(proxy.uri.to_string(), "http://proxy.example:8080/");
        assert!(proxy.authorization.is_none());
        let cloned = proxy.clone();
        assert!(format!("{cloned:?}").contains("proxy.example:8080"));
    }

    #[tokio::test]
    async fn opens_unauthenticated_connect_tunnel_through_http_proxy() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let mut chunk = [0; 1024];
                let read = stream.read(&mut chunk).await.unwrap();
                assert_ne!(read, 0);
                request.extend_from_slice(&chunk[..read]);
            }
            let request = String::from_utf8(request).unwrap();
            assert!(request.starts_with("CONNECT registry.example:443 HTTP/1.1\r\n"));
            assert!(!request.contains("Proxy-Authorization:"));
            stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
        });

        let proxy = UpstreamProxy::parse(&format!("http://{address}")).unwrap();
        assert!(proxy.authorization.is_none());
        let mut tunnel = Tunnel::new(proxy.uri, HttpConnector::new());
        std::future::poll_fn(|context| tunnel.poll_ready(context))
            .await
            .unwrap();
        let connection = tunnel
            .call(Uri::from_static("https://registry.example:443"))
            .await
            .unwrap();
        drop(connection);
        server.await.unwrap();
    }

    #[test]
    fn parses_ipv6_proxy_authority() {
        let proxy = UpstreamProxy::parse("http://[::1]:3128").unwrap();
        assert_eq!(proxy.uri.to_string(), "http://[::1]:3128/");
    }

    #[test]
    fn encodes_proxy_credentials_without_retaining_them_in_uri() {
        let proxy = UpstreamProxy::parse("http://build%3Auser:p%40ss@proxy.example:8080").unwrap();
        assert_eq!(proxy.uri.to_string(), "http://proxy.example:8080/");
        assert_eq!(
            proxy.authorization.unwrap().to_str().unwrap(),
            "Basic YnVpbGQ6dXNlcjpwQHNz"
        );
    }

    #[test]
    fn accepts_tls_proxy_and_rejects_unsupported_schemes() {
        assert_eq!(
            UpstreamProxy::parse("https://proxy.example:8443")
                .unwrap()
                .uri
                .to_string(),
            "https://proxy.example:8443/"
        );
        assert!(UpstreamProxy::parse("socks5://proxy.example:1080").is_err());
        assert!(UpstreamProxy::parse("not a proxy url").is_err());
        assert!(UpstreamProxy::parse("http://:8080").is_err());
    }

    #[test]
    fn uses_default_ports_and_partial_credentials() {
        let http_default = UpstreamProxy::parse("http://user@proxy.example").unwrap();
        assert_eq!(http_default.uri.to_string(), "http://proxy.example:80/");
        assert_eq!(
            http_default.authorization.unwrap().to_str().unwrap(),
            "Basic dXNlcjo="
        );

        let https_default = UpstreamProxy::parse("https://:secret@proxy.example").unwrap();
        assert_eq!(https_default.uri.to_string(), "https://proxy.example:443/");
        assert_eq!(
            https_default.authorization.unwrap().to_str().unwrap(),
            "Basic OnNlY3JldA=="
        );

        let ipv6_auth =
            UpstreamProxy::parse("https://alice:s%2Fp@[::1]:8443/ignored#frag").unwrap();
        assert_eq!(ipv6_auth.uri.to_string(), "https://[::1]:8443/");
        assert_eq!(
            ipv6_auth.authorization.unwrap().to_str().unwrap(),
            "Basic YWxpY2U6cy9w"
        );

        let no_auth_fragment =
            UpstreamProxy::parse("http://127.0.0.1:8080/foo/bar?a=1#frag").unwrap();
        assert_eq!(no_auth_fragment.uri.to_string(), "http://127.0.0.1:8080/");
        assert!(no_auth_fragment.authorization.is_none());

        assert!(UpstreamProxy::parse("http://proxy.example:99999").is_err());
        assert!(UpstreamProxy::parse("ftp://proxy.example:21").is_err());

        assert!(UpstreamProxy::from_parts("http", None, Some(8080), None).is_err());
        assert!(UpstreamProxy::from_parts("http", Some(""), Some(8080), None).is_err());
        assert!(UpstreamProxy::from_parts("http", Some("proxy.example"), None, None).is_err());
        assert!(
            UpstreamProxy::from_parts("bad scheme", Some("proxy.example"), Some(8080), None)
                .is_err()
        );
    }

    #[test]
    fn resolves_proxy_from_environment_in_priority_order() {
        let _ = UpstreamProxy::from_environment();

        let lookup = |entries: &[(&str, &str)]| {
            let map: std::collections::HashMap<&str, &str> = entries.iter().copied().collect();
            UpstreamProxy::from_env_lookup(&|key| map.get(key).map(|v| (*v).to_owned()))
        };

        assert!(lookup(&[("HTTPS_PROXY", "   ")]).unwrap().is_none());
        assert!(lookup(&[]).unwrap().is_none());

        let selected = lookup(&[
            ("HTTPS_PROXY", "  "),
            ("https_proxy", "https://secure.example:8443"),
            ("HTTP_PROXY", "http://fallback.example:8080"),
        ])
        .unwrap()
        .unwrap();
        assert_eq!(selected.uri.to_string(), "https://secure.example:8443/");

        let http_fallback = lookup(&[("http_proxy", "http://fallback.example:3128")])
            .unwrap()
            .unwrap();
        assert_eq!(
            http_fallback.uri.to_string(),
            "http://fallback.example:3128/"
        );

        let all_proxy = lookup(&[("ALL_PROXY", "http://all.example:3128")])
            .unwrap()
            .unwrap();
        assert_eq!(all_proxy.uri.to_string(), "http://all.example:3128/");

        let invalid = lookup(&[("ALL_PROXY", "socks5://bad.example:1080")]);
        assert!(invalid.is_err());
    }

    #[tokio::test]
    async fn opens_authenticated_connect_tunnel_through_http_proxy() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let mut chunk = [0; 1024];
                let read = stream.read(&mut chunk).await.unwrap();
                assert_ne!(read, 0);
                request.extend_from_slice(&chunk[..read]);
            }
            let request = String::from_utf8(request).unwrap();
            assert!(request.starts_with("CONNECT registry.example:443 HTTP/1.1\r\n"));
            assert!(request.contains("Proxy-Authorization: Basic YnVpbGQ6dXNlcjpwQHNz\r\n"));
            stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
        });

        let proxy = UpstreamProxy::parse(&format!("http://build%3Auser:p%40ss@{address}")).unwrap();
        let mut tunnel =
            Tunnel::new(proxy.uri, HttpConnector::new()).with_auth(proxy.authorization.unwrap());
        std::future::poll_fn(|context| tunnel.poll_ready(context))
            .await
            .unwrap();
        let connection = tunnel
            .call(Uri::from_static("https://registry.example:443"))
            .await
            .unwrap();
        drop(connection);
        server.await.unwrap();
    }
}
