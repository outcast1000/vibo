/// A URL as typed by the user, with a scheme: trimmed, an explicit scheme kept
/// (lowercased, so `Https://` passes the `https://` checks), and a missing one
/// assumed — `http://` for this machine (`localhost`, `127.0.0.1`, `[::1]`,
/// which rarely serve TLS), `https://` for everything else. Path and trailing
/// slashes are left alone: a manifest URL's trailing slash decides how its
/// relative track refs resolve.
pub fn assume_scheme(url: &str) -> String {
    let url = url.trim();
    if url.is_empty() {
        return String::new();
    }
    if let Some(len) = scheme_len(url) {
        return format!("{}{}", url[..len].to_ascii_lowercase(), &url[len..]);
    }
    let scheme = if is_loopback_host(url) { "http" } else { "https" };
    format!("{}://{}", scheme, url)
}

/// [`assume_scheme`], then trailing slashes removed so path joins never double
/// a `/`. For base URLs (servers, publish targets), not for manifest URLs.
pub fn normalize_user_url(url: &str) -> String {
    let url = assume_scheme(url);
    // Trim only after the `://`, so a bare `https://` stays recognisable.
    let start = scheme_len(&url).map_or(0, |len| len + 3);
    let rest = url[start..].trim_end_matches('/');
    format!("{}{}", &url[..start], rest)
}

/// [`normalize_user_url`] for a media server's base URL, forgiving what a user
/// copies out of the browser's address bar: the `#…` fragment and `?…` query
/// are dropped, and so is the web client's path — Jellyfin / Emby's `/web/…`
/// (`http://nas:8096/web/index.html#/home`), Navidrome's `/app/…`, and a
/// pasted Subsonic API path (`/rest/…`). A reverse-proxy prefix before it is
/// kept (`https://host/jellyfin/web/` → `https://host/jellyfin`).
pub fn normalize_server_url(url: &str) -> String {
    // A media server on the home network almost never serves TLS (Jellyfin,
    // Emby and Navidrome all default to plain http), so a scheme-less address
    // naming one gets `http://` — `nonas:8097` must not become an https
    // handshake against an http port.
    let trimmed = url.trim();
    let url = if scheme_len(trimmed).is_none() && is_local_network_host(trimmed) {
        format!("http://{}", trimmed)
    } else {
        assume_scheme(trimmed)
    };
    let Some(len) = scheme_len(&url) else { return normalize_user_url(&url) };
    let start = len + 3;
    let rest = &url[start..];
    let mut parts = rest.splitn(2, ['#', '?']);
    let rest = parts.next().unwrap_or_default();
    let had_suffix = parts.next().is_some();
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let trailing_slash = path.len() > 1 && path.ends_with('/');
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    // Only a *trailing* client path, and only with evidence it is one: a client
    // file follows it (`index.html`, `ping.view`), or it is last and the URL
    // went on past it (`/web/`, `/app/#/album`). A bare `https://host/app` or
    // `https://host/app/navidrome` is a proxy prefix and stays.
    let is_file = |s: &&str| {
        let s = s.to_ascii_lowercase();
        s.ends_with(".html") || s.ends_with(".htm") || s.ends_with(".view")
    };
    let is_client = |i: usize| {
        let after = &segments[i + 1..];
        ["web", "app", "rest"].iter().any(|ui| segments[i].eq_ignore_ascii_case(ui))
            && if after.is_empty() { had_suffix || trailing_slash } else { after.iter().all(is_file) }
    };
    let keep = (0..segments.len()).find(|&i| is_client(i)).unwrap_or(segments.len());
    let mut out = format!("{}{}", &url[..start], authority);
    for s in &segments[..keep] {
        out.push('/');
        out.push_str(s);
    }
    out
}

/// Which API a media server speaks, for the credential-free check
/// [`resolve_server_url`] makes before choosing a scheme.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerApi {
    Subsonic,
    /// Jellyfin and Emby (the same public `/System/Info/Public`).
    Jellyfin,
}

/// [`normalize_server_url`], and when the user typed no scheme, the one the
/// server is actually on — so nobody has to type `http://` or `https://`.
///
/// `https://` is tried first; `http://` only when https isn't the server.
/// Each try asks the server's own public, credential-free endpoint (Subsonic's
/// `/rest/ping.view`, Jellyfin / Emby's `/System/Info/Public`) and must get an
/// answer *from that server* — so a password goes over plain http only once
/// the http address is confirmed to be the media server, never on a guess
/// (a proxy's "plain HTTP sent to an HTTPS port" page or a redirect to https
/// is not the server). When neither confirms, `https://` is returned and the
/// sign-in reports what went wrong there (a certificate error, a timeout).
/// A typed scheme is used as is, without asking anything. `on_try` hears each
/// address just before it is asked, so a dialog can say what it waits on (a
/// try that gets no answer costs up to 8s).
pub fn resolve_server_url(url: &str, api: ServerApi, on_try: impl Fn(&str)) -> String {
    resolve_server_url_with(url, |candidate| {
        on_try(candidate);
        probe_is_server(candidate, api)
    })
}

/// [`resolve_server_url`] with the check passed in (tests use a fake).
pub fn resolve_server_url_with(url: &str, is_server: impl Fn(&str) -> bool) -> String {
    let normalized = normalize_server_url(url);
    let trimmed = url.trim();
    if trimmed.is_empty() || scheme_len(trimmed).is_some() {
        return normalized;
    }
    let Some(len) = scheme_len(&normalized) else { return normalized };
    let rest = &normalized[len + 3..];
    let https = format!("https://{}", rest);
    if is_server(&https) {
        return https;
    }
    let http = format!("http://{}", rest);
    if is_server(&http) {
        return http;
    }
    https
}

/// Whether the media server answers at `base` — its own public endpoint, no
/// credentials, no redirects followed, short timeouts. A refused connection,
/// a TLS handshake against a plain-http port (or the reverse), a timeout and
/// any answer that isn't the server's all count as "no".
fn probe_is_server(base: &str, api: ServerApi) -> bool {
    use std::sync::OnceLock;
    use std::time::Duration;
    // Built once and never dropped: a blocking client owns a runtime.
    static CLIENT: OnceLock<Option<reqwest::blocking::Client>> = OnceLock::new();
    let Some(client) = CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| log::error!("Server URL probe: couldn't build the HTTP client: {}", e))
            .ok()
    }) else {
        return false;
    };
    let path = match api {
        ServerApi::Subsonic => "/rest/ping.view?f=json",
        ServerApi::Jellyfin => "/System/Info/Public",
    };
    let shown = without_userinfo(base);
    let resp = match client.get(format!("{}{}", base, path)).send() {
        Ok(resp) => resp,
        Err(e) => {
            log::info!("Server URL probe: {} didn't answer ({})", shown, crate::error_chain::err_chain(&e.without_url()));
            return false;
        }
    };
    let status = resp.status();
    let body = resp.text().unwrap_or_default();
    let found = is_server_answer(api, status.is_success(), &body);
    log::info!(
        "Server URL probe: {} answered {} — {}",
        shown,
        status,
        if found { "the server" } else { "not the server" }
    );
    found
}

/// Whether a probe's answer came from the server itself. Subsonic answers an
/// unauthenticated ping with a `subsonic-response` (an error one, JSON or
/// XML — whatever the status); Jellyfin / Emby's public info is JSON with an
/// `Id`.
fn is_server_answer(api: ServerApi, success: bool, body: &str) -> bool {
    match api {
        ServerApi::Subsonic => body.contains("subsonic-response"),
        ServerApi::Jellyfin => {
            success
                && serde_json::from_str::<serde_json::Value>(body)
                    .ok()
                    .is_some_and(|v| v["Id"].as_str().is_some_and(|id| !id.is_empty()))
        }
    }
}

/// `url` with any `user:pass@` taken out of its authority, for logs and UI.
pub fn without_userinfo(url: &str) -> String {
    let start = scheme_len(url).map_or(0, |len| len + 3);
    let rest = &url[start..];
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    match rest[..authority_end].rfind('@') {
        Some(at) => format!("{}{}", &url[..start], &rest[at + 1..]),
        None => url.to_string(),
    }
}

/// Length of a leading `scheme` (RFC 3986: a letter, then letters, digits,
/// `+`, `-`, `.`) followed by `://`. A `://` later in the string — a query
/// parameter holding another URL — is not a scheme.
fn scheme_len(url: &str) -> Option<usize> {
    let end = url.find("://")?;
    let scheme = &url[..end];
    let mut chars = scheme.chars();
    let first = chars.next()?;
    (first.is_ascii_alphabetic()
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')))
    .then_some(end)
}

/// Whether a scheme-less URL names a host on the local network: this machine,
/// a bare name with no dot (`nonas`), a `.local` / `.lan` / `.home` /
/// `.internal` / `.home.arpa` / Tailscale `.ts.net` name, a private, link-local
/// or carrier-grade-NAT (Tailscale) IPv4 address, or a unique-local /
/// link-local IPv6 address.
fn is_local_network_host(url: &str) -> bool {
    if is_loopback_host(url) {
        return true;
    }
    let authority = url.split(['/', '?', '#']).next().unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    if let Some(v6) = host_port.strip_prefix('[') {
        // Unique-local (fc00::/7) and link-local (fe80::/10). A zone id
        // (`fe80::1%en0`, or `%25en0` as a URL spells it) isn't part of the
        // address and won't parse.
        let addr = v6.split(']').next().unwrap_or_default();
        let addr = addr.split('%').next().unwrap_or_default();
        return addr.parse::<std::net::Ipv6Addr>().is_ok_and(|ip| {
            let first = ip.segments()[0];
            (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        });
    }
    let host = host_port.split(':').next().unwrap_or_default().to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        // 100.64.0.0/10 is carrier-grade NAT, where Tailscale addresses live.
        let [a, b, ..] = ip.octets();
        return ip.is_private() || ip.is_link_local() || (a == 100 && (64..128).contains(&b));
    }
    !host.contains('.')
        || [".local", ".lan", ".home", ".internal", ".home.arpa", ".ts.net"].iter().any(|s| host.ends_with(s))
}

/// Whether a scheme-less URL names this machine.
fn is_loopback_host(url: &str) -> bool {
    let authority = url.split(['/', '?', '#']).next().unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    let host = if host_port.starts_with('[') {
        host_port.split(']').next().map(|h| &h[1..]).unwrap_or_default()
    } else {
        host_port.split(':').next().unwrap_or_default()
    };
    host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_user_url() {
        assert_eq!(normalize_user_url(" music.example.com/ "), "https://music.example.com");
        assert_eq!(normalize_user_url("192.168.1.5:4533"), "https://192.168.1.5:4533");
        assert_eq!(normalize_user_url("http://nas.local:4533/"), "http://nas.local:4533");
        assert_eq!(normalize_user_url("  https://music.example.com//  "), "https://music.example.com");
        assert_eq!(normalize_user_url("   "), "");
    }

    #[test]
    fn test_server_url_drops_the_web_client_path() {
        assert_eq!(normalize_server_url("http://nonas:8097/web/index.html#/home"), "http://nonas:8097");
        assert_eq!(normalize_server_url("http://nonas:8096/web/#/home.html"), "http://nonas:8096");
        assert_eq!(normalize_server_url("https://host/jellyfin/web/index.html"), "https://host/jellyfin");
        assert_eq!(normalize_server_url("http://nas:4533/app/#/album/all"), "http://nas:4533");
        assert_eq!(normalize_server_url("http://nas:4533/music/rest/ping.view?u=x"), "http://nas:4533/music");
        assert_eq!(normalize_server_url("nas.local:8096/"), "http://nas.local:8096");
        assert_eq!(normalize_server_url("http://host/emby"), "http://host/emby");
        assert_eq!(normalize_server_url("http://host:8096#/home"), "http://host:8096");
        assert_eq!(normalize_server_url("   "), "");
        // A home-network server without a scheme is plain http; a public
        // name still assumes https, and an explicit scheme always wins.
        assert_eq!(normalize_server_url("nonas:8097"), "http://nonas:8097");
        assert_eq!(normalize_server_url("nonas:8097/web/index.html#/home"), "http://nonas:8097");
        assert_eq!(normalize_server_url("192.168.1.5:4533"), "http://192.168.1.5:4533");
        assert_eq!(normalize_server_url("10.0.0.2:8096"), "http://10.0.0.2:8096");
        assert_eq!(normalize_server_url("media.home.arpa:8096"), "http://media.home.arpa:8096");
        assert_eq!(normalize_server_url("music.example.com"), "https://music.example.com");
        assert_eq!(normalize_server_url("8.8.8.8:4533"), "https://8.8.8.8:4533");
        assert_eq!(normalize_server_url("https://nonas:8920"), "https://nonas:8920");
        // A proxy prefix that happens to share a client segment's name stays.
        assert_eq!(normalize_server_url("https://host/app/navidrome"), "https://host/app/navidrome");
        assert_eq!(normalize_server_url("https://host/web/jellyfin/web/index.html"), "https://host/web/jellyfin");
        assert_eq!(normalize_server_url("https://host/app"), "https://host/app");
        assert_eq!(normalize_server_url("https://host/app/navidrome.v2"), "https://host/app/navidrome.v2");
        assert_eq!(normalize_server_url("https://host/jellyfin/web/"), "https://host/jellyfin");
        assert_eq!(normalize_server_url("http://host:8096/web#/home"), "http://host:8096");
    }

    #[test]
    fn test_a_bare_scheme_is_not_mangled() {
        assert_eq!(normalize_user_url("https://"), "https://");
        assert_eq!(normalize_user_url("https:///"), "https://");
    }

    #[test]
    fn test_only_a_leading_scheme_counts() {
        assert_eq!(
            assume_scheme("example.com/manifest.json?src=https://cdn/x"),
            "https://example.com/manifest.json?src=https://cdn/x"
        );
        assert_eq!(assume_scheme("1http://x"), "https://1http://x");
    }

    #[test]
    fn test_the_scheme_is_lowercased() {
        assert_eq!(normalize_user_url("Https://Music.example.com/"), "https://Music.example.com");
        assert_eq!(assume_scheme("HTTP://x/y/"), "http://x/y/");
    }

    #[test]
    fn test_localhost_assumes_http() {
        assert_eq!(normalize_user_url("localhost:4533/"), "http://localhost:4533");
        assert_eq!(normalize_user_url("LocalHost"), "http://LocalHost");
        assert_eq!(normalize_user_url("127.0.0.1:8080/music"), "http://127.0.0.1:8080/music");
        assert_eq!(normalize_user_url("[::1]:4533"), "http://[::1]:4533");
        assert_eq!(normalize_user_url("localhost.example.com"), "https://localhost.example.com");
        // An explicit scheme still wins.
        assert_eq!(normalize_user_url("https://localhost:4533"), "https://localhost:4533");
    }

    #[test]
    fn test_assume_scheme_keeps_trailing_slashes() {
        assert_eq!(assume_scheme(" host/mix/ "), "https://host/mix/");
        assert_eq!(assume_scheme("https://host/mix/"), "https://host/mix/");
    }

    #[test]
    fn test_resolve_tries_https_then_a_confirmed_http() {
        // A typed scheme is never probed.
        let never = |_: &str| -> bool { panic!("probed a typed scheme") };
        assert_eq!(resolve_server_url_with("https://nonas:8920", never), "https://nonas:8920");
        assert_eq!(resolve_server_url_with("http://music.example.com", never), "http://music.example.com");
        // https first, for every host; http only when it is the server.
        let asked = std::cell::RefCell::new(Vec::new());
        let https_only = |u: &str| {
            asked.borrow_mut().push(u.to_string());
            u.starts_with("https:")
        };
        assert_eq!(resolve_server_url_with("nas.local:443", https_only), "https://nas.local:443");
        assert_eq!(*asked.borrow(), ["https://nas.local:443"]);
        let http_only = |u: &str| u.starts_with("http:");
        assert_eq!(resolve_server_url_with("nonas:8096/web/", http_only), "http://nonas:8096");
        assert_eq!(resolve_server_url_with("music.example.com:4533", http_only), "http://music.example.com:4533");
        // Neither confirms: https, so the sign-in reports what failed there.
        assert_eq!(resolve_server_url_with("nonas:8096", |_: &str| false), "https://nonas:8096");
        assert_eq!(resolve_server_url_with("music.example.com", |_: &str| false), "https://music.example.com");
    }

    #[test]
    fn test_only_the_server_itself_confirms_an_address() {
        use ServerApi::*;
        assert!(is_server_answer(Subsonic, true, r#"{"subsonic-response":{"status":"failed","error":{"code":10}}}"#));
        assert!(is_server_answer(Subsonic, false, r#"<subsonic-response status="failed"><error code="40"/></subsonic-response>"#));
        assert!(is_server_answer(Jellyfin, true, r#"{"Id":"abc","ProductName":"Jellyfin Server"}"#));
        // A TLS port answering plain http, an error status, an unrelated site.
        let nginx = "<html><head><title>400 The plain HTTP request was sent to HTTPS port</title></head></html>";
        assert!(!is_server_answer(Subsonic, false, nginx));
        assert!(!is_server_answer(Jellyfin, false, nginx));
        assert!(!is_server_answer(Jellyfin, false, r#"{"Id":"abc"}"#));
        assert!(!is_server_answer(Jellyfin, true, "<html>Router login</html>"));
        assert!(!is_server_answer(Jellyfin, true, r#"{"Id":""}"#));
    }

    #[test]
    fn test_logged_urls_carry_no_credentials() {
        assert_eq!(without_userinfo("http://alex:secret@nas:4533"), "http://nas:4533");
        assert_eq!(without_userinfo("https://nas:4533/music"), "https://nas:4533/music");
        assert_eq!(without_userinfo("http://nas/a@b"), "http://nas/a@b");
    }

    #[test]
    fn test_the_probe_confirms_a_plain_http_server() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            // The https try fails its handshake here; the http try gets Jellyfin.
            for stream in listener.incoming().take(2) {
                let Ok(mut s) = stream else { continue };
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).unwrap_or(0);
                if buf[..n].starts_with(b"GET /System/Info/Public") {
                    let body = r#"{"Id":"x1","ProductName":"Jellyfin Server"}"#;
                    let _ = write!(
                        s,
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                }
            }
        });
        assert_eq!(
            resolve_server_url(&format!("localhost:{}", port), ServerApi::Jellyfin, |_| {}),
            format!("http://localhost:{}", port)
        );
        // A port nothing listens on confirms neither way: https stays.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert!(!probe_is_server(&format!("http://127.0.0.1:{}", closed), ServerApi::Subsonic));
        assert_eq!(
            resolve_server_url(&format!("127.0.0.1:{}", closed), ServerApi::Subsonic, |_| {}),
            format!("https://127.0.0.1:{}", closed)
        );
    }

    #[test]
    fn test_tailscale_and_ipv6_local_hosts_assume_http() {
        assert_eq!(normalize_server_url("100.101.102.103:8096"), "http://100.101.102.103:8096");
        assert_eq!(normalize_server_url("nas.tail1234.ts.net:4533"), "http://nas.tail1234.ts.net:4533");
        assert_eq!(normalize_server_url("[fd12::5]:8096"), "http://[fd12::5]:8096");
        assert_eq!(normalize_server_url("[fe80::1]:8096"), "http://[fe80::1]:8096");
        assert_eq!(normalize_server_url("[fe80::1%en0]:8096"), "http://[fe80::1%en0]:8096");
        assert_eq!(normalize_server_url("[fe80::1%25en0]:8096"), "http://[fe80::1%25en0]:8096");
        assert_eq!(normalize_server_url("100.128.0.1:8096"), "https://100.128.0.1:8096");
        assert_eq!(normalize_server_url("[2001:db8::1]:8096"), "https://[2001:db8::1]:8096");
    }
}
