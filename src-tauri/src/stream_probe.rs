//! Why a remote stream couldn't be opened. mpv reports every failed open as
//! `loading failed`, whether the station is gone, the server errored, or a
//! corporate proxy refused the connection before it reached the station. The
//! webview can't tell either: a `no-cors` fetch gets an opaque answer, so a
//! proxy's 403 block page looked like a healthy source and the user was told
//! only that "the track couldn't be opened" (issue #176).
//!
//! [`probe`] asks once more, from here, where the answer can be read: one GET
//! for the first two bytes, its status and headers (and a short HTML page's
//! text) classified into a [`StreamProbe`]. Nothing of the body leaves this
//! module. The stream itself is never read: a live station answers a range
//! request with an endless 200, and its headers are all that is needed.
//!
//! The request is made the way mpv makes it, so it meets the same network and
//! the same server: no system proxy, only the `http_proxy` / `no_proxy`
//! environment variables (FFmpeg reads nothing else), redirects followed, and
//! the request headers the engine was given for that URL — with mpv's own
//! `User-Agent: libmpv` when they name none. A signed stream bound to its
//! resolver's User-Agent answers a bare request with 403, which would blame
//! the source for what is really a content failure.
//!
//! **Only a URL the engine was given can be probed** ([`remember_engine_source`],
//! called by `engine_play` / `engine_preload`). The answer is exactly what CORS
//! hides from the webview — a status, or "refused" vs "no such host" — so an
//! open probe would let any script in the webview, a plugin's included, map
//! hosts and ports on the local network.

use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// How many of the engine's recent http sources stay probeable. A failure is
/// probed right after it happens; this covers a play, its preload and a few
/// retries with fresh URLs.
const REMEMBERED_SOURCES: usize = 16;

/// mpv's `user-agent` default in libmpv: what the engine sends when the
/// resolver named none.
const MPV_USER_AGENT: &str = "libmpv";

struct GivenSource {
    url: String,
    headers: Option<HashMap<String, String>>,
}

fn given_sources() -> &'static Mutex<VecDeque<GivenSource>> {
    static GIVEN: OnceLock<Mutex<VecDeque<GivenSource>>> = OnceLock::new();
    GIVEN.get_or_init(|| Mutex::new(VecDeque::with_capacity(REMEMBERED_SOURCES)))
}

/// Record an http(s) URL handed to the engine, with the request headers it was
/// given, so a failure on it can be probed the way mpv asked. Anything else
/// (a file, a mixtape slice) is ignored.
pub fn remember_engine_source(url: &str, headers: Option<&HashMap<String, String>>) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    let mut given = given_sources().lock().unwrap_or_else(|e| e.into_inner());
    given.retain(|g| g.url != url);
    given.push_back(GivenSource { url: url.to_string(), headers: headers.cloned() });
    while given.len() > REMEMBERED_SOURCES {
        given.pop_front();
    }
}

/// The headers the engine was given for `url` — `None` when the engine was
/// never given it.
fn given_headers(url: &str) -> Option<Option<HashMap<String, String>>> {
    let given = given_sources().lock().unwrap_or_else(|e| e.into_inner());
    given.iter().rev().find(|g| g.url == url).map(|g| g.headers.clone())
}

/// What the source's network answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StreamProbe {
    /// The source answered with something that isn't an error; whatever went
    /// wrong is about the content, so the engine's own diagnosis stands.
    Ok,
    /// A firewall or proxy between this machine and the source refused it.
    /// `vendor` is the product its answer named, when it named one.
    ProxyBlocked { vendor: Option<String> },
    /// The source (or a server in front of it) answered with an HTTP error.
    Http { status: u16 },
    /// The host name didn't resolve.
    Dns,
    /// The server didn't answer in time.
    Timeout,
    /// The server refused the connection.
    Refused,
    /// The secure connection couldn't be made (certificate, handshake).
    Tls,
    /// The connection couldn't be made for another reason (no route, reset).
    Unreachable,
    /// Something this module doesn't classify — an answer that isn't HTTP
    /// (`ICY 200 OK` from an old Shoutcast), a bad URL. Says nothing about
    /// the cause, so the engine's diagnosis stands.
    Other,
}

/// Products whose name in a response means the answer is the proxy's own
/// page, not the source's. Matched in the lowercased `Server` header and (for
/// the distinctive ones) in a short HTML body. The first spelling is shown.
const PROXY_VENDORS: &[(&str, &[&str], bool)] = &[
    // (shown name, spellings, also matched in the body)
    ("Zscaler", &["zscaler"], true),
    ("Netskope", &["netskope"], true),
    ("Forcepoint", &["forcepoint", "websense"], true),
    ("Blue Coat", &["bluecoat", "blue coat", "proxysg"], true),
    ("Cisco Umbrella", &["cisco umbrella", "opendns"], true),
    ("FortiGuard", &["fortiguard", "fortigate", "fortinet"], true),
    ("Palo Alto Networks", &["palo alto networks", "pan-os"], true),
    ("Sophos", &["sophos"], true),
    ("Barracuda", &["barracuda"], true),
    // A Squid cache names itself in `Server` on its own pages; its name in a
    // page proves nothing (a page can be about anything called squid).
    ("Squid", &["squid"], false),
];

/// How much of an HTML answer is read to look for a proxy's name. Block pages
/// carry it near the top; a station's page is never read past this.
const BODY_SNIFF_BYTES: u64 = 32 * 1024;

fn vendor_in(text: &str, in_body: bool) -> Option<&'static str> {
    PROXY_VENDORS
        .iter()
        .filter(|(_, _, body_ok)| !in_body || *body_ok)
        .find(|(_, spellings, _)| spellings.iter().any(|s| text.contains(s)))
        .map(|(name, _, _)| *name)
}

/// Headers only a proxy's *own* error carries (not ones it adds to every
/// answer it relays).
const PROXY_ERROR_HEADERS: &[(&str, &str)] = &[("x-squid-error", "Squid")];

/// The proxy a response's headers say produced it: its `Server` header, or an
/// error header only that proxy's own pages carry (`X-Squid-Error`).
///
/// Never `Via`, nor a vendor's other `X-…` headers: a forward proxy adds those
/// to every answer it relays (`Via: 1.1 proxy (squid/5.7)`, `X-BlueCoat-Via`),
/// so a full station's 403 or a dead one's 404 would read as a firewall block.
fn vendor_in_headers(headers: &[(String, String)]) -> Option<&'static str> {
    headers.iter().find_map(|(name, value)| {
        let name = name.to_ascii_lowercase();
        if name == "server" {
            vendor_in(&value.to_ascii_lowercase(), false)
        } else {
            PROXY_ERROR_HEADERS.iter().find(|(h, _)| *h == name).map(|(_, vendor)| *vendor)
        }
    })
}

fn is_html(headers: &[(String, String)]) -> bool {
    headers.iter().any(|(name, value)| {
        name.eq_ignore_ascii_case("content-type") && value.to_ascii_lowercase().contains("text/html")
    })
}

/// Whether the body is worth reading for [`classify_response`]: only an HTML
/// answer can be a block page, and a 2xx one only when it is HTML (a
/// proxy's "caution" interstitial is a 200 page; a station's audio is not).
pub fn wants_body(headers: &[(String, String)]) -> bool {
    is_html(headers)
}

/// Classify an answer. `body` is the start of an HTML answer, lowercased or
/// not (empty when none was read).
///
/// A plain 403 is **not** a proxy block: Icecast answers 403 with an HTML page
/// when a station is full. Only a proxy that names itself, or a 407 (proxy
/// authentication required), counts.
pub fn classify_response(status: u16, headers: &[(String, String)], body: &str) -> StreamProbe {
    let body = body.to_lowercase();
    let vendor = vendor_in_headers(headers).or_else(|| {
        if is_html(headers) {
            vendor_in(&body, true)
        } else {
            None
        }
    });
    if status == 407 {
        return StreamProbe::ProxyBlocked { vendor: vendor.map(str::to_string) };
    }
    if status >= 400 {
        return match vendor {
            Some(v) => StreamProbe::ProxyBlocked { vendor: Some(v.to_string()) },
            None => StreamProbe::Http { status },
        };
    }
    // A success that is the proxy's own HTML page (a warning interstitial).
    if is_html(headers) {
        if let Some(v) = vendor {
            return StreamProbe::ProxyBlocked { vendor: Some(v.to_string()) };
        }
    }
    StreamProbe::Ok
}

/// Classify a request that got no answer, from reqwest's flags and its error
/// chain (`err_chain`): the chain's wording is the only place the OS's reason
/// (refused, no such host) survives.
pub fn classify_error(is_timeout: bool, is_connect: bool, chain: &str) -> StreamProbe {
    let chain = chain.to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| chain.contains(n));
    if has(&["dns error", "failed to lookup address", "nodename nor servname", "name or service not known", "no such host", "no address associated"]) {
        return StreamProbe::Dns;
    }
    if has(&["connection refused", "actively refused"]) {
        return StreamProbe::Refused;
    }
    if is_timeout || has(&["timed out"]) {
        return StreamProbe::Timeout;
    }
    if has(&["certificate", "tls", "ssl", "handshake"]) {
        return StreamProbe::Tls;
    }
    if is_connect {
        return StreamProbe::Unreachable;
    }
    StreamProbe::Other
}

/// The proxy FFmpeg would use: `http_proxy` (lowercase; FFmpeg reads no other
/// spelling, and uses it for https too), minus `no_proxy`.
fn ffmpeg_proxy() -> Option<reqwest::Proxy> {
    let url = std::env::var("http_proxy").ok()?;
    let url = url.trim();
    if url.is_empty() {
        return None;
    }
    match reqwest::Proxy::all(url) {
        Ok(proxy) => Some(proxy.no_proxy(reqwest::NoProxy::from_env())),
        Err(e) => {
            log::warn!("Stream probe: ignoring an http_proxy that isn't a URL ({e})");
            None
        }
    }
}

fn client() -> Option<&'static reqwest::blocking::Client> {
    // Built once and never dropped: a blocking client owns a runtime.
    static CLIENT: OnceLock<Option<reqwest::blocking::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            let mut builder = reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(6))
                .redirect(reqwest::redirect::Policy::limited(5))
                .no_proxy();
            if let Some(proxy) = ffmpeg_proxy() {
                builder = builder.proxy(proxy);
            }
            builder
                .build()
                .map_err(|e| log::error!("Stream probe: couldn't build the HTTP client: {e}"))
                .ok()
        })
        .as_ref()
}

/// `host:port` of a URL, for the log — never its user, path or query (a
/// Subsonic stream URL carries the credentials in its query).
fn shown_host(url: &reqwest::Url) -> String {
    let host = url.host_str().unwrap_or("?");
    match url.port_or_known_default() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

fn describe(probe: &StreamProbe) -> String {
    match probe {
        StreamProbe::Ok => "answered, no network error".into(),
        StreamProbe::ProxyBlocked { vendor: Some(v) } => format!("blocked by a proxy ({v})"),
        StreamProbe::ProxyBlocked { vendor: None } => "blocked by a proxy".into(),
        StreamProbe::Http { status } => format!("HTTP {status}"),
        StreamProbe::Dns => "host name didn't resolve".into(),
        StreamProbe::Timeout => "no answer in time".into(),
        StreamProbe::Refused => "connection refused".into(),
        StreamProbe::Tls => "secure connection failed".into(),
        StreamProbe::Unreachable => "couldn't connect".into(),
        StreamProbe::Other => "not classified".into(),
    }
}

/// The probe's request: the engine's headers for the source (CR/LF-bearing
/// values dropped, as `http_headers` does for mpv), mpv's User-Agent when they
/// name none, and a two-byte range.
fn request(
    client: &reqwest::blocking::Client,
    url: reqwest::Url,
    headers: Option<&HashMap<String, String>>,
) -> reqwest::blocking::RequestBuilder {
    let mut req = client.get(url).header(reqwest::header::RANGE, "bytes=0-1");
    let mut has_agent = false;
    for (name, value) in headers.into_iter().flatten() {
        let (Ok(name), Ok(value)) = (
            reqwest::header::HeaderName::from_bytes(name.as_bytes()),
            reqwest::header::HeaderValue::from_str(value),
        ) else {
            continue;
        };
        has_agent |= name == reqwest::header::USER_AGENT;
        req = req.header(name, value);
    }
    if !has_agent {
        req = req.header(reqwest::header::USER_AGENT, MPV_USER_AGENT);
    }
    req
}

/// Ask `url` (http or https, one the engine was given) what is wrong. Blocking: up to ~6 s.
pub fn probe(url: &str) -> Result<StreamProbe, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "Not a URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http and https sources can be probed".into());
    }
    let headers = given_headers(url).ok_or_else(|| "Not a source the playback engine was given".to_string())?;
    let shown = shown_host(&parsed);
    let Some(client) = client() else {
        return Ok(StreamProbe::Other);
    };
    let result = match request(client, parsed, headers.as_ref()).send() {
        Ok(mut resp) => {
            let status = resp.status().as_u16();
            let headers: Vec<(String, String)> = resp
                .headers()
                .iter()
                .map(|(k, v)| (k.as_str().to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned()))
                .collect();
            let mut body = Vec::new();
            if wants_body(&headers) {
                if let Err(e) = (&mut resp).take(BODY_SNIFF_BYTES).read_to_end(&mut body) {
                    // The status and headers still classify it.
                    log::info!("Stream probe: {shown} — couldn't read the answer's page ({e})");
                }
            }
            classify_response(status, &headers, &String::from_utf8_lossy(&body))
        }
        Err(e) => {
            let (is_timeout, is_connect) = (e.is_timeout(), e.is_connect());
            let chain = crate::error_chain::err_chain(&e.without_url());
            let probe = classify_error(is_timeout, is_connect, &chain);
            log::info!("Stream probe: {shown} — {chain}");
            probe
        }
    };
    log::info!("Stream probe: {shown} → {}", describe(&result));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn a_zscaler_block_page_is_a_proxy_block() {
        // What the network answered for `http://s3.yesstreaming.net:7062/stream`.
        let headers = h(&[
            ("Content-Type", "text/html"),
            ("Server", "Zscaler/6.2"),
            ("Cache-Control", "no-cache"),
        ]);
        let body = "<html><title>Website blocked</title>Blocked by Firewall rule Default Firewall Filtering Rule</html>";
        assert_eq!(
            classify_response(403, &headers, body),
            StreamProbe::ProxyBlocked { vendor: Some("Zscaler".into()) }
        );
    }

    #[test]
    fn a_proxy_error_header_names_the_proxy() {
        let headers = h(&[("X-Squid-Error", "ERR_ACCESS_DENIED 0"), ("Content-Type", "text/plain")]);
        assert_eq!(classify_response(403, &headers, ""), StreamProbe::ProxyBlocked { vendor: Some("Squid".into()) });
    }

    #[test]
    fn a_station_error_relayed_by_a_proxy_is_the_station() {
        // A forward proxy stamps every answer it passes on. The station's own
        // 403 (full) or 404 (gone) must keep its status, not become a block.
        let relayed = h(&[
            ("Content-Type", "text/html"),
            ("Server", "Icecast 2.4.4"),
            ("Via", "1.1 proxy.corp (squid/5.7)"),
            ("X-BlueCoat-Via", "abc123"),
            ("X-Zscaler-Transaction-Id", "xyz"),
        ]);
        assert_eq!(classify_response(403, &relayed, "<b>Too many clients</b>"), StreamProbe::Http { status: 403 });
        assert_eq!(classify_response(404, &relayed, ""), StreamProbe::Http { status: 404 });
    }

    #[test]
    fn a_block_page_naming_its_vendor_in_the_text_is_a_proxy_block() {
        let headers = h(&[("Content-Type", "text/html; charset=utf-8")]);
        let body = "<html><body>This page has been blocked by your organisation. Powered by Netskope</body></html>";
        assert_eq!(
            classify_response(403, &headers, body),
            StreamProbe::ProxyBlocked { vendor: Some("Netskope".into()) }
        );
    }

    #[test]
    fn an_icecast_403_is_the_station_not_a_proxy() {
        // Icecast refuses a listener over its limit with an HTML 403 — that
        // clears by itself, and must not be called a firewall.
        let headers = h(&[("Content-Type", "text/html"), ("Server", "Icecast 2.4.4")]);
        let body = "<html><head><title>Error 403</title></head><body><b>403 - Too many clients connected</b></body></html>";
        assert_eq!(classify_response(403, &headers, body), StreamProbe::Http { status: 403 });
    }

    #[test]
    fn squid_named_only_in_a_page_proves_nothing() {
        let headers = h(&[("Content-Type", "text/html")]);
        assert_eq!(classify_response(404, &headers, "<p>Squid recipes</p>"), StreamProbe::Http { status: 404 });
    }

    #[test]
    fn proxy_authentication_required_is_a_proxy_block() {
        assert_eq!(classify_response(407, &[], ""), StreamProbe::ProxyBlocked { vendor: None });
    }

    #[test]
    fn a_stream_answer_is_ok() {
        let audio = h(&[("Content-Type", "audio/mpeg"), ("icy-name", "Some Station")]);
        assert_eq!(classify_response(200, &audio, ""), StreamProbe::Ok);
        assert_eq!(classify_response(206, &audio, ""), StreamProbe::Ok);
        assert!(!wants_body(&audio), "a stream's body is never read");
    }

    #[test]
    fn a_proxy_caution_page_with_a_200_is_a_proxy_block() {
        let headers = h(&[("Content-Type", "text/html"), ("Server", "Zscaler/6.2")]);
        assert_eq!(
            classify_response(200, &headers, "<html>Caution</html>"),
            StreamProbe::ProxyBlocked { vendor: Some("Zscaler".into()) }
        );
        // A plain HTML 200 is the source's own page: the engine's diagnosis
        // (an unrecognized format) stands.
        assert_eq!(classify_response(200, &h(&[("Content-Type", "text/html")]), "<html>hi</html>"), StreamProbe::Ok);
    }

    #[test]
    fn server_errors_keep_their_status() {
        assert_eq!(classify_response(503, &[], ""), StreamProbe::Http { status: 503 });
        assert_eq!(classify_response(404, &[], ""), StreamProbe::Http { status: 404 });
    }

    #[test]
    fn errors_classify_from_the_chain() {
        assert_eq!(
            classify_error(false, true, "error sending request: client error (Connect): dns error: failed to lookup address information: nodename nor servname provided, or not known"),
            StreamProbe::Dns
        );
        assert_eq!(
            classify_error(false, true, "error sending request: client error (Connect): tcp connect error: Connection refused (os error 61)"),
            StreamProbe::Refused
        );
        assert_eq!(classify_error(true, true, "error sending request: operation timed out"), StreamProbe::Timeout);
        assert_eq!(
            classify_error(false, true, "error sending request: client error (Connect): invalid peer certificate: UnknownIssuer"),
            StreamProbe::Tls
        );
        assert_eq!(
            classify_error(false, true, "error sending request: client error (Connect): tcp connect error: Network is unreachable (os error 51)"),
            StreamProbe::Unreachable
        );
        // An `ICY 200 OK` status line isn't HTTP: nothing is known about the cause.
        assert_eq!(
            classify_error(false, false, "error sending request: client error (SendRequest): invalid HTTP version parsed"),
            StreamProbe::Other
        );
    }

    #[test]
    fn the_log_never_shows_a_path_query_or_user() {
        let url = reqwest::Url::parse("https://user:pw@music.example:4533/rest/stream.view?u=me&t=secret&s=salt").unwrap();
        assert_eq!(shown_host(&url), "music.example:4533");
        let plain = reqwest::Url::parse("http://s3.yesstreaming.net/stream").unwrap();
        assert_eq!(shown_host(&plain), "s3.yesstreaming.net:80");
    }

    #[test]
    fn only_a_source_the_engine_was_given_can_be_probed() {
        let url = "http://probe-test.invalid/never-given";
        assert!(probe(url).unwrap_err().contains("engine"), "no request is made for it");
        assert!(given_headers(url).is_none());
        let headers: HashMap<String, String> = [("User-Agent".to_string(), "Resolver/1.0".to_string())].into();
        remember_engine_source("http://probe-test.invalid/given", Some(&headers));
        assert_eq!(given_headers("http://probe-test.invalid/given"), Some(Some(headers)));
        // Files and slices are never remembered.
        remember_engine_source("/music/a.flac", None);
        assert!(given_headers("/music/a.flac").is_none());
    }

    #[test]
    fn the_request_carries_the_engines_headers_or_mpvs_agent() {
        let client = reqwest::blocking::Client::new();
        let url = reqwest::Url::parse("https://cdn.example/stream").unwrap();
        let bound: HashMap<String, String> = [
            ("User-Agent".to_string(), "Resolver/1.0".to_string()),
            ("Referer".to_string(), "https://site.example/".to_string()),
            ("X-Bad".to_string(), "a\r\nInjected: yes".to_string()),
        ]
        .into();
        let req = request(&client, url.clone(), Some(&bound)).build().unwrap();
        assert_eq!(req.headers()["user-agent"], "Resolver/1.0");
        assert_eq!(req.headers()["referer"], "https://site.example/");
        assert_eq!(req.headers()["range"], "bytes=0-1");
        assert!(req.headers().get("x-bad").is_none(), "a CR/LF value is dropped");
        let bare = request(&client, url, None).build().unwrap();
        assert_eq!(bare.headers()["user-agent"], MPV_USER_AGENT);
    }

    /// Probe a real source from this machine:
    /// `STREAM_PROBE_URL=http://… cargo test --lib probe_a_real_url -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn probe_a_real_url() {
        let url = std::env::var("STREAM_PROBE_URL").expect("set STREAM_PROBE_URL");
        remember_engine_source(&url, None);
        println!("{:?}", probe(&url));
    }

    #[test]
    fn the_answer_serializes_with_a_kind_tag() {
        assert_eq!(serde_json::to_string(&StreamProbe::Http { status: 403 }).unwrap(), r#"{"kind":"http","status":403}"#);
        assert_eq!(
            serde_json::to_string(&StreamProbe::ProxyBlocked { vendor: None }).unwrap(),
            r#"{"kind":"proxyBlocked","vendor":null}"#
        );
        assert_eq!(serde_json::to_string(&StreamProbe::Ok).unwrap(), r#"{"kind":"ok"}"#);
    }
}
