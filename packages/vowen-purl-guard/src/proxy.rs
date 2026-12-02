use std::sync::Arc;

use hudsucker::{
    Body, HttpContext, HttpHandler, Proxy, RequestOrResponse,
    certificate_authority::RcgenAuthority,
    hyper::{Request, Response, StatusCode, header},
    hyper_util::client::legacy::connect::{Connect, HttpConnector, proxy::Tunnel},
    rcgen::{Issuer, KeyPair},
    rustls::{ClientConfig, crypto::aws_lc_rs},
};
use hyper_rustls::{ConfigBuilderExt, HttpsConnector};
use tokio::net::TcpListener;
use url::Url;

use crate::{
    api::{PurlClient, Verdict, VerdictKind},
    purl::{canonicalize_registry_path, from_registry_url},
    upstream_proxy::UpstreamProxy,
};

fn upstream_tunnel(
    upstream: UpstreamProxy,
    tls: ClientConfig,
) -> Tunnel<HttpsConnector<HttpConnector>> {
    let mut http = HttpConnector::new();
    http.enforce_http(false);
    let proxy_connector = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(tls)
        .https_or_http()
        .enable_http1()
        .enable_http2()
        .wrap_connector(http);
    let mut tunnel = Tunnel::new(upstream.uri, proxy_connector);
    if let Some(authorization) = upstream.authorization {
        tunnel = tunnel.with_auth(authorization);
    }
    tunnel
}

#[derive(Clone)]
pub struct ScannerHandler {
    client: Arc<PurlClient>,
    has_upstream: bool,
}

impl ScannerHandler {
    pub fn new(client: Arc<PurlClient>) -> Self {
        Self::with_upstream(client, false)
    }

    pub fn with_upstream(client: Arc<PurlClient>, has_upstream: bool) -> Self {
        Self {
            client,
            has_upstream,
        }
    }

    fn should_intercept_request(&self, request: &Request<Body>) -> bool {
        if self.has_upstream {
            return true;
        }
        !is_tls_passthrough_host(connect_host(request))
    }
}

fn is_tls_passthrough_host(host: &str) -> bool {
    const TLS_PASSTHROUGH_HOSTS: &[&str] = &[
        "static.rust-lang.org",
        "dev-static.rust-lang.org",
    ];
    TLS_PASSTHROUGH_HOSTS
        .iter()
        .any(|known| host.eq_ignore_ascii_case(known))
}

fn connect_host(request: &Request<Body>) -> &str {
    request
        .uri()
        .host()
        .or_else(|| {
            request
                .headers()
                .get(header::HOST)
                .and_then(|value| value.to_str().ok())
                .map(|host| host.split(':').next().unwrap_or(host))
        })
        .unwrap_or_default()
}

fn target_url(request: &Request<Body>) -> Option<Url> {
    let uri = request.uri();
    if uri.scheme().is_some() {
        return Url::parse(&uri.to_string()).ok();
    }
    let host = request.headers().get(header::HOST)?.to_str().ok()?;
    Url::parse(&format!("https://{host}{}", uri)).ok()
}

fn is_known_registry(host: &str) -> bool {
    const KNOWN_REGISTRIES: &[&str] = &[
        "registry.npmjs.org",
        "registry.yarnpkg.com",
        "registry.npmjs.eu",
        "pypi.org",
        "files.pythonhosted.org",
        "proxy.golang.org",
        "sum.golang.org",
        "static.crates.io",
        "crates.io",
        "index.crates.io",
        "api.nuget.org",
        "repo.maven.apache.org",
        "repo1.maven.org",
        "rubygems.org",
    ];
    KNOWN_REGISTRIES
        .iter()
        .any(|known| host.eq_ignore_ascii_case(known))
}

fn ends_with_ignore_ascii_case(haystack: &str, suffix: &str) -> bool {
    haystack
        .len()
        .checked_sub(suffix.len())
        .and_then(|start| haystack.get(start..))
        .is_some_and(|tail| tail.eq_ignore_ascii_case(suffix))
}

fn looks_like_package_artifact_path(path: &str) -> bool {
    const ARTIFACT_SUFFIXES: &[&str] = &[
        ".tgz",
        ".tar.gz",
        ".whl",
        ".whl.metadata",
        ".crate",
        ".download",
        "/download",
        ".nupkg",
        ".gem",
        ".gemspec.rz",
        ".jar",
        ".zip",
    ];
    ARTIFACT_SUFFIXES
        .iter()
        .any(|suffix| ends_with_ignore_ascii_case(path, suffix))
}

#[cfg(test)]
fn looks_like_package_artifact(url: &Url) -> bool {
    canonicalize_registry_path(url.path())
        .is_ok_and(|decoded| looks_like_package_artifact_path(&decoded))
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum InspectionTarget {
    Passthrough,
    Package(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ProxyDecision {
    Forward,
    Warn(String),
    Block(String),
}

impl InspectionTarget {
    #[cfg(test)]
    fn from_url(url: &Url) -> Result<Self, ProxyDecision> {
        Self::from_url_and_raw_path(url, url.path())
    }

    fn from_url_and_raw_path(url: &Url, raw_path: &str) -> Result<Self, ProxyDecision> {
        if is_known_registry(url.host_str().unwrap_or_default()) {
            if let Err(err) = canonicalize_registry_path(raw_path) {
                return Err(ProxyDecision::Block(format!(
                    "malformed registry path ({err})"
                )));
            }
            let decoded = canonicalize_registry_path(url.path())
                .map_err(|err| ProxyDecision::Block(format!("malformed registry path ({err})")))?;
            if let Some(purl) = from_registry_url(url.as_str()) {
                return Ok(Self::Package(purl.as_string()));
            }
            if looks_like_package_artifact_path(&decoded) {
                return Err(ProxyDecision::Block(
                    "unknown package artifact: the registry artifact path could not be parsed"
                        .to_owned(),
                ));
            }
            return Ok(Self::Passthrough);
        }
        if let Some(purl) = from_registry_url(url.as_str()) {
            return Ok(Self::Package(purl.as_string()));
        }
        Ok(Self::Passthrough)
    }
}

impl ProxyDecision {
    fn from_verdict(purl: &str, verdict: &Verdict) -> Self {
        match verdict.kind() {
            VerdictKind::Allow => Self::Forward,
            VerdictKind::Warn => Self::Warn(format!("{purl}: {}", verdict.detail)),
            VerdictKind::Block => Self::Block(format!("{purl}: {}", verdict.detail)),
        }
    }

    fn enforce(self, request: Request<Body>) -> RequestOrResponse {
        match self {
            Self::Forward | Self::Warn(_) => request.into(),
            Self::Block(reason) => blocked_response(&reason).into(),
        }
    }
}

fn blocked_response(reason: &str) -> Response<Body> {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header("x-vowen-purl-guard", "blocked")
        .body(Body::from(format!("Vowen Guard blocked {reason}\n")))
        .expect("valid static response")
}

impl HttpHandler for ScannerHandler {
    async fn should_intercept_connect(
        &mut self,
        _ctx: &HttpContext,
        request: &Request<Body>,
    ) -> bool {
        self.should_intercept_request(request)
    }

    async fn handle_request(
        &mut self,
        _ctx: &HttpContext,
        request: Request<Body>,
    ) -> RequestOrResponse {
        if request.method() == "CONNECT" {
            return request.into();
        }
        let raw_path = request.uri().path().to_owned();
        let Some(url) = target_url(&request) else {
            return Response::builder()
                .status(StatusCode::BAD_REQUEST)
                .body(Body::from(
                    "Vowen Guard could not parse the registry URL\n",
                ))
                .expect("valid response")
                .into();
        };
        let decision = match InspectionTarget::from_url_and_raw_path(&url, &raw_path) {
            Ok(InspectionTarget::Passthrough) => ProxyDecision::Forward,
            Ok(InspectionTarget::Package(purl)) => {
                let verdict = self.client.check(&purl).await;
                ProxyDecision::from_verdict(&purl, &verdict)
            }
            Err(decision) => decision,
        };
        decision.enforce(request)
    }
}

pub async fn start(
    listener: TcpListener,
    ca_cert: &str,
    ca_key: &str,
    client: Arc<PurlClient>,
    upstream: Option<UpstreamProxy>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let key_pair = KeyPair::from_pem(ca_key)?;
    let issuer = Issuer::from_ca_cert_pem(ca_cert, key_pair)?;
    let ca = RcgenAuthority::new(issuer, 1_000, aws_lc_rs::default_provider());
    let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()?
        .with_webpki_roots()
        .with_no_client_auth();
    let connector_builder = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(tls.clone())
        .https_or_http()
        .enable_http1()
        .enable_http2();
    if let Some(upstream) = upstream {
        let tunnel = upstream_tunnel(upstream, tls);
        serve(
            listener,
            ca,
            connector_builder.wrap_connector(tunnel),
            client,
            true,
        )
        .await
    } else {
        serve(listener, ca, connector_builder.build(), client, false).await
    }
}

async fn serve<C>(
    listener: TcpListener,
    ca: RcgenAuthority,
    connector: C,
    client: Arc<PurlClient>,
    has_upstream: bool,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>>
where
    C: Connect + Clone + Send + Sync + 'static,
{
    let address = listener.local_addr()?;
    let proxy = Proxy::builder()
        .with_listener(listener)
        .with_ca(ca)
        .with_http_connector(connector)
        .with_http_handler(ScannerHandler::with_upstream(client, has_upstream))
        .build()?;
    eprintln!("VOWEN_PURL_GUARD_URL=http://{address}");
    proxy.start().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use hudsucker::{
        Body,
        hyper::{Request, StatusCode, Uri, header},
        rcgen::generate_simple_self_signed,
        rustls::{
            ClientConfig, RootCertStore, ServerConfig,
            crypto::aws_lc_rs,
            pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
        },
    };
    use hyper_rustls::ConfigBuilderExt;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    use tower_service::Service;
    use url::Url;

    use crate::{
        api::{PurlClient, Verdict},
        upstream_proxy::UpstreamProxy,
    };

    use super::{
        InspectionTarget, ProxyDecision, ScannerHandler, blocked_response, connect_host,
        ends_with_ignore_ascii_case, is_known_registry, is_tls_passthrough_host,
        looks_like_package_artifact, start, target_url, upstream_tunnel,
    };

    #[tokio::test]
    async fn opens_connect_tunnel_through_tls_proxy() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let cert = generate_simple_self_signed(vec!["localhost".into()]).unwrap();
        let certificate = CertificateDer::from(cert.cert.der().to_vec());
        let private_key =
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der()));
        let server_config = ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![certificate.clone()], private_key)
            .unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server_config));
            let mut stream = acceptor.accept(stream).await.unwrap();
            let mut request = Vec::new();
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let mut chunk = [0; 1024];
                let read = stream.read(&mut chunk).await.unwrap();
                assert_ne!(read, 0);
                request.extend_from_slice(&chunk[..read]);
            }
            let request = String::from_utf8(request).unwrap();
            assert!(request.starts_with("CONNECT registry.example:443 HTTP/1.1\r\n"));
            assert!(request.contains("Proxy-Authorization: Basic dXNlcjpwYXNz\r\n"));
            stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
        });

        let mut roots = RootCertStore::empty();
        roots.add(certificate).unwrap();
        let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let proxy = UpstreamProxy::parse(&format!("https://user:pass@localhost:{port}")).unwrap();
        let mut tunnel = upstream_tunnel(proxy, tls);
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

    #[tokio::test]
    async fn opens_connect_tunnel_without_authorization() {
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
            assert!(request.starts_with("CONNECT registry.example:80 HTTP/1.1\r\n"));
            assert!(!request.contains("Proxy-Authorization:"));
            stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
        });

        let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_webpki_roots()
            .with_no_client_auth();
        let proxy = UpstreamProxy::parse(&format!("http://{address}")).unwrap();
        let mut tunnel = upstream_tunnel(proxy, tls);
        std::future::poll_fn(|context| tunnel.poll_ready(context))
            .await
            .unwrap();
        let connection = tunnel
            .call(Uri::from_static("http://registry.example:80"))
            .await
            .unwrap();
        drop(connection);
        server.await.unwrap();
    }

    #[test]
    fn extracts_target_url_from_absolute_host_and_missing_host() {
        let abs = Request::builder()
            .uri("http://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            target_url(&abs).unwrap().as_str(),
            "http://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"
        );

        let with_host = Request::builder()
            .uri("/lodash/-/lodash-4.17.21.tgz")
            .header(header::HOST, "registry.npmjs.org")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            target_url(&with_host).unwrap().as_str(),
            "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz"
        );

        let missing_host = Request::builder()
            .uri("/lodash/-/lodash-4.17.21.tgz")
            .body(Body::empty())
            .unwrap();
        assert!(target_url(&missing_host).is_none());

        let invalid_host = Request::builder()
            .uri("/lodash")
            .header(header::HOST, "not a valid host")
            .body(Body::empty())
            .unwrap();
        assert!(target_url(&invalid_host).is_none());
    }

    #[test]
    fn recognizes_known_registries_and_artifact_suffixes() {
        assert!(is_known_registry("registry.npmjs.org"));
        assert!(is_known_registry("REGISTRY.NPMJS.ORG"));
        assert!(is_known_registry("files.pythonhosted.org"));
        assert!(is_known_registry("repo1.maven.org"));
        assert!(!is_known_registry("example.com"));

        assert!(ends_with_ignore_ascii_case("foo.TGZ", ".tgz"));
        assert!(!ends_with_ignore_ascii_case("a", ".tgz"));
        assert!(!ends_with_ignore_ascii_case("foo.txt", ".tgz"));

        for url in [
            "https://registry.npmjs.org/a/-/a-1.0.0.tgz",
            "https://files.pythonhosted.org/packages/a-1.0.tar.gz",
            "https://files.pythonhosted.org/packages/a-1.0-py3-none-any.whl",
            "https://static.crates.io/crates/a/a-1.0.0.crate",
            "https://api.nuget.org/v3-flatcontainer/a/1.0.0/a.1.0.0.nupkg",
            "https://rubygems.org/gems/a-1.0.0.gem",
            "https://rubygems.org/quick/Marshal.4.8/a-1.0.0.gemspec.rz",
            "https://repo1.maven.org/maven2/g/a/1.0/a-1.0.jar",
            "https://proxy.golang.org/example.com/m/@v/v1.0.0.zip",
        ] {
            assert!(
                looks_like_package_artifact(&Url::parse(url).unwrap()),
                "expected artifact for {url}"
            );
        }
        assert!(!looks_like_package_artifact(
            &Url::parse("https://registry.npmjs.org/lodash").unwrap()
        ));
    }

    #[test]
    fn builds_blocked_response_with_expected_headers_and_body() {
        let _handler = ScannerHandler::new(Arc::new(PurlClient::with_token(None).unwrap()));
        let response = blocked_response("pkg:npm/evil@1.0.0: known malware");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/plain; charset=utf-8"
        );
        assert_eq!(
            response.headers().get("x-vowen-purl-guard").unwrap(),
            "blocked"
        );
    }

    #[test]
    fn classifies_inspection_targets_and_enforces_proxy_decisions() {
        use hudsucker::RequestOrResponse;

        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://static.crates.io/crates/color_quant/2.0.0/download").unwrap()
            ),
            Ok(InspectionTarget::Package(
                "pkg:cargo/color_quant@2.0.0".to_owned()
            ))
        );
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz").unwrap()
            ),
            Ok(InspectionTarget::Package(
                "pkg:npm/lodash@4.17.21".to_owned()
            ))
        );
        assert_eq!(
            InspectionTarget::from_url(&Url::parse("https://registry.npmjs.org/lodash").unwrap()),
            Ok(InspectionTarget::Passthrough)
        );
        assert_eq!(
            InspectionTarget::from_url(&Url::parse("https://example.com/archive.tgz").unwrap()),
            Ok(InspectionTarget::Passthrough)
        );
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://registry.npmjs.org/invalid/path.tgz").unwrap()
            ),
            Err(ProxyDecision::Block(
                "unknown package artifact: the registry artifact path could not be parsed"
                    .to_owned()
            ))
        );
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://registry.npmjs.org/@scope%2fname").unwrap()
            ),
            Ok(InspectionTarget::Passthrough)
        );
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://registry.npmjs.org/pkg/%2d/pkg-1.0.0.tgz").unwrap()
            ),
            Ok(InspectionTarget::Package("pkg:npm/pkg@1.0.0".to_owned()))
        );
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://registry.npmjs.org/pkg/-/pkg-1.0.0.tg%7a").unwrap()
            ),
            Ok(InspectionTarget::Package("pkg:npm/pkg@1.0.0".to_owned()))
        );
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://registry.npmjs.org/invalid/path.tg%7a").unwrap()
            ),
            Err(ProxyDecision::Block(
                "unknown package artifact: the registry artifact path could not be parsed"
                    .to_owned()
            ))
        );

        let bogus_urls = [
            "https://registry.npmjs.org/pkg/%252d/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz;v=1",
            "https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz%3bv=1",
            "https://registry.npmjs.org/pkg/-/%2e%2e/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%3f/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg/%23/pkg-1.0.0.tgz",
            "https://registry.npmjs.org/pkg//-/pkg-1.0.0.tgz",
        ];
        for bogus in bogus_urls {
            assert!(
                matches!(
                    InspectionTarget::from_url(&Url::parse(bogus).unwrap()),
                    Err(ProxyDecision::Block(_))
                ),
                "{bogus}"
            );
        }
        assert!(matches!(
            InspectionTarget::from_url_and_raw_path(
                &Url::parse("https://registry.npmjs.org/pkg/pkg-1.0.0.tgz").unwrap(),
                "/pkg/-/../pkg-1.0.0.tgz",
            ),
            Err(ProxyDecision::Block(_))
        ));
        assert!(matches!(
            InspectionTarget::from_url_and_raw_path(
                &Url::parse("https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz").unwrap(),
                "/pkg/-/%2e/pkg-1.0.0.tgz",
            ),
            Err(ProxyDecision::Block(_))
        ));
        assert!(matches!(
            InspectionTarget::from_url_and_raw_path(
                &Url::parse("https://registry.npmjs.org/pkg/%252d/pkg-1.0.0.tgz").unwrap(),
                "/lodash",
            ),
            Err(ProxyDecision::Block(_))
        ));
        assert_eq!(
            InspectionTarget::from_url(
                &Url::parse("https://mirror.example.com/lodash/-/lodash-4.17.21.tgz").unwrap()
            ),
            Ok(InspectionTarget::Package(
                "pkg:npm/lodash@4.17.21".to_owned()
            ))
        );

        let purl = "pkg:npm/lodash@4.17.21";
        let forward = ProxyDecision::from_verdict(purl, &Verdict::allow("clean"));
        assert_eq!(forward, ProxyDecision::Forward);
        assert!(matches!(
            forward.enforce(Request::new(Body::empty())),
            RequestOrResponse::Request(_)
        ));

        let warn = ProxyDecision::from_verdict(purl, &Verdict::warn("deprecated"));
        assert_eq!(
            warn,
            ProxyDecision::Warn("pkg:npm/lodash@4.17.21: deprecated".to_owned())
        );
        assert!(matches!(
            warn.enforce(Request::new(Body::empty())),
            RequestOrResponse::Request(_)
        ));

        let block = ProxyDecision::from_verdict(purl, &Verdict::block("malware", true));
        assert_eq!(
            block,
            ProxyDecision::Block("pkg:npm/lodash@4.17.21: malware".to_owned())
        );
        assert!(matches!(
            block.enforce(Request::new(Body::empty())),
            RequestOrResponse::Response(resp) if resp.status() == StatusCode::FORBIDDEN
        ));
    }

    #[tokio::test]
    async fn start_rejects_invalid_ca_key_and_cert() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Arc::new(PurlClient::with_token(None).unwrap());
        assert!(
            start(listener, "not-a-cert", "not-a-key", client.clone(), None)
                .await
                .is_err()
        );

        let cert = generate_simple_self_signed(vec!["localhost".into()]).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        assert!(
            start(
                listener,
                "not-a-cert",
                &cert.signing_key.serialize_pem(),
                client,
                None,
            )
            .await
            .is_err()
        );
    }

    #[test]
    fn tls_passthrough_only_skips_mitm_for_rustup_hosts_without_upstream() {
        assert!(is_tls_passthrough_host("static.rust-lang.org"));
        assert!(is_tls_passthrough_host("STATIC.RUST-LANG.ORG"));
        assert!(is_tls_passthrough_host("dev-static.rust-lang.org"));
        assert!(!is_tls_passthrough_host("static.crates.io"));
        assert!(!is_tls_passthrough_host("crates.io"));
        assert!(!is_tls_passthrough_host("registry.npmjs.org"));

        let connect_rust = Request::builder()
            .method("CONNECT")
            .uri("static.rust-lang.org:443")
            .body(Body::empty())
            .unwrap();
        assert_eq!(connect_host(&connect_rust), "static.rust-lang.org");

        let connect_host_hdr = Request::builder()
            .method("CONNECT")
            .uri("/")
            .header(header::HOST, "static.rust-lang.org:443")
            .body(Body::empty())
            .unwrap();
        assert_eq!(connect_host(&connect_host_hdr), "static.rust-lang.org");

        let connect_crates = Request::builder()
            .method("CONNECT")
            .uri("static.crates.io:443")
            .body(Body::empty())
            .unwrap();

        let client = Arc::new(PurlClient::with_token(None).unwrap());
        let direct = ScannerHandler::new(client.clone());
        assert!(!direct.should_intercept_request(&connect_rust));
        assert!(direct.should_intercept_request(&connect_crates));

        let via_upstream = ScannerHandler::with_upstream(client, true);
        assert!(via_upstream.should_intercept_request(&connect_rust));
    }
}
