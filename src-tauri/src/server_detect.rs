//! "What kind of music server is this?" — the Add Server dialog's
//! auto-detection, so the user types a URL + sign-in and never picks a tab.
//!
//! Both questions are asked **without credentials**, at the same time:
//!
//! - **Jellyfin / Emby**: `GET /System/Info/Public` is public by design and
//!   answers JSON with an `Id` (the same read `jellyfin.rs` uses to tell the
//!   two apart).
//! - **Subsonic** (Navidrome, Gonic, Airsonic, Ampache, …): `GET
//!   /rest/ping.view` with no `u`/`p` answers a `subsonic-response` *error*
//!   ("required parameter is missing", code 10). The error is the proof — no
//!   other server answers in that envelope. OpenSubsonic servers also name
//!   themselves (`type`, `serverVersion`).
//!
//! Nothing here signs in, so the password never goes to a server whose type
//! we haven't established. Parsing is pure and unit-tested; the requests are
//! one thin function.

use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

/// Each probe's whole budget. A server on the LAN answers in milliseconds; the
/// two run in parallel, so this is also the worst case for the dialog.
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
/// How much of an answer is read. Both real answers are well under 4 KB.
const MAX_BODY_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedServer {
    /// The collection kind to add it as: `"subsonic"` or `"jellyfin"`.
    pub kind: &'static str,
    /// What to show the user: "Navidrome", "Jellyfin", "Emby", "Subsonic".
    pub product: String,
    pub version: Option<String>,
    /// The server's own name, when it says (Jellyfin/Emby `ServerName`) —
    /// a better default display name than the URL.
    pub server_name: Option<String>,
}

/// A `/System/Info/Public` answer → Jellyfin or Emby, else `None`.
/// An `Id` alone is not enough — plenty of JSON APIs (or a proxy's catch-all)
/// answer an unknown path with an object that has one. Both servers always
/// send a string `Id`, a string `Version` and their `ServerName` or
/// `ProductName`.
pub fn parse_public_info(body: &str) -> Option<DetectedServer> {
    let json: Value = serde_json::from_str(body).ok()?;
    let is_media_browser = json["Id"].is_string()
        && json["Version"].is_string()
        && (json["ServerName"].is_string() || json["ProductName"].is_string());
    if !is_media_browser {
        return None;
    }
    let product_name = json["ProductName"].as_str().unwrap_or_default();
    // Jellyfin names itself ("Jellyfin Server"); Emby 4.x sends no ProductName.
    let product = if product_name.to_ascii_lowercase().contains("jellyfin") {
        "Jellyfin"
    } else {
        "Emby"
    };
    Some(DetectedServer {
        kind: "jellyfin",
        product: product.to_string(),
        version: non_empty(json["Version"].as_str()),
        server_name: non_empty(json["ServerName"].as_str()),
    })
}

/// A `ping.view` answer (JSON, or XML from a server that ignores `f=json`) →
/// a Subsonic server, else `None`.
pub fn parse_subsonic_ping(body: &str) -> Option<DetectedServer> {
    if let Ok(json) = serde_json::from_str::<Value>(body) {
        let resp = json.get("subsonic-response")?;
        if !resp.is_object() {
            return None;
        }
        return Some(DetectedServer {
            kind: "subsonic",
            product: product_label(resp["type"].as_str()),
            version: non_empty(resp["serverVersion"].as_str()),
            server_name: None,
        });
    }
    let tag = xml_opening_tag(body)?;
    Some(DetectedServer {
        kind: "subsonic",
        product: product_label(xml_attr(tag, "type").as_deref()),
        version: xml_attr(tag, "serverVersion"),
        server_name: None,
    })
}

/// The attribute text of the `<subsonic-response …>` opening tag, in its
/// original case, when the body's first 2 KB holds one.
fn xml_opening_tag(body: &str) -> Option<&str> {
    let mut end = body.len().min(2048);
    while !body.is_char_boundary(end) {
        end -= 1;
    }
    let head = &body[..end];
    const OPEN: &str = "<subsonic-response";
    // ASCII lowercasing keeps byte offsets, so the index applies to `head`.
    let start = head.to_ascii_lowercase().find(OPEN)? + OPEN.len();
    let close = head[start..].find('>')? + start;
    Some(&head[start..close])
}

/// "navidrome" → "Navidrome"; nothing → "Subsonic".
fn product_label(kind: Option<&str>) -> String {
    match kind.map(str::trim).filter(|s| !s.is_empty()) {
        None => "Subsonic".to_string(),
        Some(t) => {
            let mut c = t.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => "Subsonic".to_string(),
            }
        }
    }
}

fn non_empty(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The value of attribute `name` in an opening tag's attribute text: the name
/// matched whole (so `type` never matches `contentType`) and case-insensitively,
/// the value as written, in double or single quotes.
fn xml_attr(tag: &str, name: &str) -> Option<String> {
    let mut rest = tag;
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            return None;
        }
        let eq = rest.find('=')?;
        let key = rest[..eq].trim();
        let after = rest[eq + 1..].trim_start();
        let quote = after.chars().next().filter(|c| *c == '"' || *c == '\'')?;
        let value_end = after[1..].find(quote)? + 1;
        if key.eq_ignore_ascii_case(name) {
            return non_empty(Some(&after[1..value_end]));
        }
        rest = &after[value_end + 1..];
    }
}

enum Probe {
    Found(DetectedServer),
    /// The host answered, but not as this kind of server.
    Answered,
    /// No answer at all (DNS, refused, timeout, TLS).
    Unreachable(String),
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(PROBE_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())
}

fn probe(client: &reqwest::blocking::Client, url: String, parse: fn(&str) -> Option<DetectedServer>) -> Probe {
    match client.get(url).header(reqwest::header::ACCEPT, "application/json").send() {
        Ok(resp) => {
            use std::io::Read;
            let status = resp.status();
            // Both real answers are tiny; a URL that names a big file must not
            // be downloaded whole to find that out.
            let mut bytes = Vec::new();
            if let Err(e) = resp.take(MAX_BODY_BYTES).read_to_end(&mut bytes) {
                log::debug!("server detect: reading the answer failed: {}", e);
            }
            let body = String::from_utf8_lossy(&bytes);
            match parse(&body) {
                Some(found) => Probe::Found(found),
                None => {
                    log::debug!("server detect: answered {} (not a match)", status);
                    Probe::Answered
                }
            }
        }
        // `without_url`: nothing secret is in these URLs, but keep the habit.
        Err(e) => Probe::Unreachable(crate::error_chain::err_chain(&e.without_url())),
    }
}

/// Ask `base_url` (already normalized) what it is.
/// [`detect`] for an address as the user typed it. With no scheme it asks
/// `https://` first, then `http://` — the same order and the same
/// credential-free endpoints as `user_url::resolve_server_url`, which picks
/// the scheme for the sign-in itself. When neither answers as a server, the
/// error that says more wins: "answered, but not as a media server" over
/// "couldn't reach".
pub fn detect_typed(url: &str) -> Result<DetectedServer, String> {
    use std::cell::RefCell;
    let errors: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let found: RefCell<Option<DetectedServer>> = RefCell::new(None);
    let resolved = crate::user_url::resolve_server_url_with(url, |candidate| match detect(candidate) {
        Ok(d) => {
            *found.borrow_mut() = Some(d);
            true
        }
        Err(e) => {
            errors.borrow_mut().push(e);
            false
        }
    });
    if let Some(d) = found.into_inner() {
        return Ok(d);
    }
    let errors = errors.into_inner();
    if errors.is_empty() {
        // A typed scheme: nothing was tried, ask the address as given.
        return detect(&resolved);
    }
    let best = errors.iter().find(|e| !e.starts_with(UNREACHABLE_PREFIX)).unwrap_or(&errors[0]);
    Err(best.clone())
}

const UNREACHABLE_PREFIX: &str = "Couldn't reach the server";

pub fn detect(base_url: &str) -> Result<DetectedServer, String> {
    let base = base_url.trim_end_matches('/');
    let client = client()?;
    let (jelly, sub) = std::thread::scope(|s| {
        let j = s.spawn(|| probe(&client, format!("{}/System/Info/Public", base), parse_public_info));
        let sub = s.spawn(|| {
            probe(
                &client,
                format!("{}/rest/ping.view?v=1.16.1&c=viboplr&f=json", base),
                parse_subsonic_ping,
            )
        });
        (j.join(), sub.join())
    });
    let jelly = jelly.unwrap_or_else(|_| Probe::Unreachable("probe panicked".into()));
    let sub = sub.unwrap_or_else(|_| Probe::Unreachable("probe panicked".into()));

    let found = match (jelly, sub) {
        // A `subsonic-response` envelope is the stronger proof — no other
        // server answers in it — so it wins when both match.
        (_, Probe::Found(d)) | (Probe::Found(d), _) => Ok(d),
        (Probe::Unreachable(e), Probe::Unreachable(_)) => Err(format!("{}: {}", UNREACHABLE_PREFIX, e)),
        _ => Err("The server answered, but not as Subsonic, Navidrome, Jellyfin or Emby. Check the address and port — e.g. nas:4533 for Navidrome, nas:8096 for Jellyfin.".to_string()),
    };
    match &found {
        Ok(d) => log::info!("server detect: {} {:?} ({})", d.product, d.version, d.kind),
        Err(e) => log::warn!("server detect failed: {}", e),
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_jellyfin_public_info_is_jellyfin() {
        let d = parse_public_info(
            r#"{"LocalAddress":"http://10.0.0.2:8096","ServerName":"Den","Version":"10.10.3","ProductName":"Jellyfin Server","Id":"abc","StartupWizardCompleted":true}"#,
        )
        .unwrap();
        assert_eq!(d.kind, "jellyfin");
        assert_eq!(d.product, "Jellyfin");
        assert_eq!(d.version.as_deref(), Some("10.10.3"));
        assert_eq!(d.server_name.as_deref(), Some("Den"));
    }

    #[test]
    fn test_emby_public_info_without_product_name_is_emby() {
        let d = parse_public_info(r#"{"ServerName":"nas","Version":"4.8.10.0","Id":"x"}"#).unwrap();
        assert_eq!(d.kind, "jellyfin");
        assert_eq!(d.product, "Emby");
    }

    #[test]
    fn test_other_json_or_html_is_not_public_info() {
        assert!(parse_public_info(r#"{"status":"ok"}"#).is_none());
        // A catch-all API object with an Id is not a media server.
        assert!(parse_public_info(r#"{"Id":1,"Name":"thing"}"#).is_none());
        assert!(parse_public_info(r#"{"Id":"x","error":"not found"}"#).is_none());
        assert!(parse_public_info("<!doctype html><html></html>").is_none());
        assert!(parse_public_info("").is_none());
    }

    #[test]
    fn test_navidrome_unauthenticated_ping_is_subsonic() {
        let d = parse_subsonic_ping(
            r#"{"subsonic-response":{"status":"failed","version":"1.16.1","type":"navidrome","serverVersion":"0.53.3 (13af8ed4)","openSubsonic":true,"error":{"code":10,"message":"required parameter is missing"}}}"#,
        )
        .unwrap();
        assert_eq!(d.kind, "subsonic");
        assert_eq!(d.product, "Navidrome");
        assert_eq!(d.version.as_deref(), Some("0.53.3 (13af8ed4)"));
    }

    #[test]
    fn test_plain_subsonic_ping_names_subsonic() {
        let d = parse_subsonic_ping(
            r#"{"subsonic-response":{"status":"failed","version":"1.15.0","error":{"code":40,"message":"Wrong username or password"}}}"#,
        )
        .unwrap();
        assert_eq!(d.product, "Subsonic");
        assert_eq!(d.version, None);
    }

    #[test]
    fn test_xml_ping_is_subsonic() {
        let d = parse_subsonic_ping(
            r#"<?xml version="1.0" encoding="UTF-8"?><subsonic-response xmlns="http://subsonic.org/restapi" status="failed" version="1.16.1" type="gonic" serverVersion="0.16.4"><error code="10"/></subsonic-response>"#,
        )
        .unwrap();
        assert_eq!(d.product, "Gonic");
        assert_eq!(d.version.as_deref(), Some("0.16.4"));
    }

    #[test]
    fn test_xml_attributes_keep_their_case_and_match_whole_names() {
        let d = parse_subsonic_ping(
            r#"<?xml version="1.0"?><subsonic-response contentType="x" xmlns="http://subsonic.org/restapi" status='failed' version="1.15.0" serverVersion="10.6.2-RELEASE" type="airsonic"><error code="10"/></subsonic-response>"#,
        )
        .unwrap();
        assert_eq!(d.product, "Airsonic");
        assert_eq!(d.version.as_deref(), Some("10.6.2-RELEASE"));
    }

    #[test]
    fn test_web_page_is_not_subsonic() {
        assert!(parse_subsonic_ping("<!DOCTYPE html><html><body>Jellyfin</body></html>").is_none());
        assert!(parse_subsonic_ping(r#"{"error":"not found"}"#).is_none());
    }
}
