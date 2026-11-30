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
/// `.internal` / `.home.arpa` name, or a private IPv4 address.
fn is_local_network_host(url: &str) -> bool {
    if is_loopback_host(url) {
        return true;
    }
    let authority = url.split(['/', '?', '#']).next().unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    if host_port.starts_with('[') {
        return false;
    }
    let host = host_port.split(':').next().unwrap_or_default().to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return ip.is_private() || ip.is_link_local();
    }
    !host.contains('.')
        || [".local", ".lan", ".home", ".internal", ".home.arpa"].iter().any(|s| host.ends_with(s))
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
}
