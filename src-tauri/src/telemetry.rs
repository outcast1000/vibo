//! Anonymous usage telemetry, sent to the self-hosted Umami at
//! `stats.viboplr.com` (the same instance that counts the website — see
//! `deploy/umami/`). Replaced the Aptabase plugin: one analytics stack on the
//! VPS instead of two, and no plugin crate. What each event carries matches
//! what the plugin sent (app/OS/webview versions, locale, a per-run session),
//! and so does delivery (queued, retried, flushed at exit).
//!
//! **Build-time gate.** The Umami website id is baked in from the
//! `VIBO_UMAMI_WEBSITE_ID` env var (`option_env!`, re-exported by build.rs so a
//! change forces a rebuild). Release CI sets it; dev and fork builds don't, and
//! then `telemetry_track` is a silent no-op. The id is public — it ships in the
//! binary the way the site's tracker ships it in HTML.
//!
//! **Consent.** Nothing here decides *whether* to send: the frontend gates every
//! call behind the user's `telemetryEnabled` setting (Settings → General,
//! opt-out). That is also why there is no Rust-side panic hook — it would fire
//! regardless of the opt-out.
//!
//! **Fitting an app into a web analytics tool.** Umami's `/api/send` expects a
//! browser event, so:
//! - The User-Agent is browser-shaped (`Mozilla/5.0 (<platform>) … Vibo/<ver>`)
//!   so Umami's parser derives the OS, and so its bot filter doesn't drop it
//!   (a dropped event still answers 200, with `{"beep":"boop"}`).
//! - One launch is one session: Umami answers each send with a `cache` token
//!   carrying the session id, and every later send of this run passes it back
//!   in `x-umami-cache` — exactly what the browser tracker does. Without it the
//!   session would be re-derived from IP + UA on every event, so a laptop that
//!   changes network mid-session would split. The first send of a launch has
//!   no token yet, so every send also carries a random per-launch `id` (Umami's
//!   distinct id, mixed into the session id): without it Umami derives the
//!   session from IP + UA + a monthly salt, and since the UA is fixed per OS and
//!   version, every launch from one IP that month — and every user behind one
//!   NAT on the same version — became a single session. Token and id live in
//!   memory only; nothing is persisted, so no launch is linked to another.
//! - **Pageviews.** Umami's Overview (visitors, visits, views, bounce rate,
//!   visit duration, Pages) counts pageviews only — a send with a `name` is a
//!   custom event and shows only under Events / Sessions. So the frontend also
//!   reports each screen the user opens (`telemetry_pageview`) as a send with
//!   no `name` and `url` = a coarse screen path (`/home`, `/library`,
//!   `/artist`, `/plugin/<id>/<view>` — never an entity name or id; built by
//!   `telemetryPath` in telemetry.ts). Custom events carry the screen they
//!   happened on as their `url` too, so the two line up. `sanitize_path`
//!   bounds what a webview caller can put there. A pageview carries no
//!   `data` (Umami would store the system facts once per screen change).
//! - `tag` carries the app version (a filter in the dashboard). Every event's
//!   data also carries `app_version`, `os_version` (the UA's OS version is
//!   frozen — 10_15_7 on macOS, NT 10.0 for Windows 10 *and* 11), `os_build`
//!   (Windows) and `engine_name` / `engine_version` (WebKit / WebView2).
//!
//! **Delivery.** An event is queued, then the queue is sent in order. A network
//! error, a 429 or a 5xx stops the drain and keeps the rest (the same events the
//! Aptabase plugin re-queued); one retry is scheduled `RETRY_DELAY` later, and
//! the next event retries too. Any other answer — sent, a 4xx, an event dropped
//! as a bot — removes the event: sending it again would get the same answer.
//! The queue holds at most `MAX_QUEUED` (oldest dropped), in memory only, and
//! `flush_on_exit` gives what's left `EXIT_FLUSH_BUDGET` when the app quits.
//! Each event carries the time it happened (`timestamp`), so a late send lands
//! where it belongs.
//!
//! **Opt-out.** The frontend mirrors the user's setting here
//! (`telemetry_set_enabled`). Off clears the queue, and while it is off nothing
//! is queued, retried or flushed — events queued while offline must not go out
//! after the user said no, and a direct `invoke` from webview code is refused.

use serde_json::{Map, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

const UMAMI_SEND_URL: &str = "https://stats.viboplr.com/api/send";
/// The hostname the app's events are filed under in Umami. Must match the
/// website's domain in `deploy/umami/setup.sh`.
const HOSTNAME: &str = "app.viboplr.com";
const WEBSITE_ID: Option<&str> = option_env!("VIBO_UMAMI_WEBSITE_ID");
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// Umami caps event names at 50 characters.
const MAX_EVENT_NAME: usize = 50;
/// Longest screen path sent. Real ones are short (`/plugin/<id>/<view>`).
const MAX_PATH: usize = 120;
const MAX_QUEUED: usize = 200;
const RETRY_DELAY: Duration = Duration::from_secs(60);
const EXIT_FLUSH_BUDGET: Duration = Duration::from_secs(2);

/// The user's `telemetryEnabled`, mirrored by the frontend. On until told
/// otherwise, like the frontend's own default.
static ENABLED: AtomicBool = AtomicBool::new(true);

fn enabled() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

#[cfg(target_os = "macos")]
const ENGINE_NAME: &str = "WebKit";
#[cfg(target_os = "windows")]
const ENGINE_NAME: &str = "WebView2";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const ENGINE_NAME: &str = "WebKitGTK";

/// What every event says about the machine, read once per run.
struct SystemFacts {
    version: String,
    os_version: Option<String>,
    os_build: Option<String>,
    engine_version: Option<String>,
}

struct Delivery {
    /// The session token from Umami's last answer.
    cache: Option<String>,
    /// Bodies not sent yet, oldest first.
    queue: VecDeque<Value>,
}

struct Sender {
    website: &'static str,
    /// Random per launch, sent as Umami's distinct id. Never stored.
    session_id: String,
    client: reqwest::Client,
    user_agent: String,
    facts: SystemFacts,
    /// Held across a drain, so sends are serialized and each carries the token
    /// the previous earned.
    delivery: Mutex<Delivery>,
    retry_scheduled: AtomicBool,
}

static SENDER: OnceLock<Option<Sender>> = OnceLock::new();

/// The sender, built on first use. The system facts spawn `sw_vers` and ask
/// the webview for its version, so they are read on a blocking thread, not on
/// the async worker running the command.
async fn sender(version: &str) -> Option<&'static Sender> {
    if let Some(ready) = SENDER.get() {
        return ready.as_ref();
    }
    let website = WEBSITE_ID.filter(|id| !id.is_empty())?;
    let version = version.to_string();
    let built = match tauri::async_runtime::spawn_blocking(move || build_sender(website, &version)).await {
        Ok(b) => b,
        Err(e) => {
            log::error!("Telemetry setup failed: {e}");
            None
        }
    };
    // A racing first call may have won; keep whichever landed first.
    SENDER.get_or_init(|| built).as_ref()
}

fn build_sender(website: &'static str, version: &str) -> Option<Sender> {
    let client = match reqwest::Client::builder().timeout(SEND_TIMEOUT).build() {
        Ok(c) => c,
        Err(e) => {
            log::error!("Telemetry client failed: {}", crate::error_chain::err_chain(&e));
            return None;
        }
    };
    let (os_version, os_build) = os_version();
    let engine_version = tauri::webview_version().ok().filter(|v| !v.is_empty());
    Some(Sender {
        website,
        session_id: new_session_id()?,
        client,
        user_agent: user_agent(UaPlatform::current(), version, engine_version.as_deref()),
        facts: SystemFacts { version: version.to_string(), os_version, os_build, engine_version },
        delivery: Mutex::new(Delivery { cache: None, queue: VecDeque::new() }),
        retry_scheduled: AtomicBool::new(false),
    })
}

/// 128 random bits as 32 hex characters (Umami allows 50). `None` only if the
/// OS has no randomness to give — then nothing is sent rather than falling
/// back to the IP + UA session that merged launches.
fn new_session_id() -> Option<String> {
    let mut bytes = [0u8; 16];
    if let Err(e) = getrandom::fill(&mut bytes) {
        log::error!("Telemetry session id failed: {e}");
        return None;
    }
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Clone, Copy)]
enum UaPlatform {
    MacOs,
    Windows,
    Linux,
}

impl UaPlatform {
    fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(target_os = "windows") {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// Stand-in Safari version for the WebKit platforms' UA. Umami keeps only the
/// browser's *name* from the UA, so the number is never shown; the real webview
/// version rides in every event's `engine_version`.
const SAFARI_TOKEN_VERSION: &str = "18.0";
/// Chromium major used when WebView2 didn't report its version.
const FALLBACK_CHROMIUM_MAJOR: &str = "120";

/// A browser-shaped UA that Umami's parser maps to the right OS **and** to the
/// webview engine the app really runs on — the tokens a browser on that engine
/// sends: WKWebView / WebKitGTK → `Version/… Safari/…` (Umami: Safari),
/// WebView2 → `Chrome/… Edg/…` (Umami: Edge (Chromium)). Without them Umami's
/// browser column read "Unknown" for every session. The platform strings are
/// the ones browsers send (Safari reports Intel on Apple Silicon too; Windows
/// 11 still says NT 10.0). `Vibo/<version>` stays last so the raw UA still
/// names the app.
fn user_agent(platform: UaPlatform, version: &str, engine_version: Option<&str>) -> String {
    match platform {
        UaPlatform::Windows => {
            let edge = engine_version.unwrap_or("");
            let major = edge
                .split('.')
                .next()
                .filter(|m| !m.is_empty() && m.chars().all(|c| c.is_ascii_digit()))
                .unwrap_or(FALLBACK_CHROMIUM_MAJOR);
            let edge = if edge.chars().all(|c| c.is_ascii_digit() || c == '.') && !edge.is_empty() {
                edge.to_string()
            } else {
                format!("{major}.0.0.0")
            };
            format!(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) \
                 Chrome/{major}.0.0.0 Safari/537.36 Edg/{edge} Vibo/{version}"
            )
        }
        UaPlatform::MacOs | UaPlatform::Linux => {
            let os = if matches!(platform, UaPlatform::MacOs) {
                "Macintosh; Intel Mac OS X 10_15_7"
            } else {
                "X11; Linux x86_64"
            };
            format!(
                "Mozilla/5.0 ({os}) AppleWebKit/605.1.15 (KHTML, like Gecko) \
                 Version/{SAFARI_TOKEN_VERSION} Safari/605.1.15 Vibo/{version}"
            )
        }
    }
}

/// `(os_version, os_build)` — the real OS version, which the UA can't carry.
/// macOS: `sw_vers` ("15.4.1"). Windows: the registry's CurrentVersion key,
/// "11 23H2" + build "22631.4317".
fn os_version() -> (Option<String>, Option<String>) {
    #[cfg(target_os = "macos")]
    {
        let v = std::process::Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .ok()
            .and_then(|out| String::from_utf8(out.stdout).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        (v, None)
    }
    #[cfg(target_os = "windows")]
    {
        let build = win_registry::string("CurrentBuild");
        let ubr = win_registry::dword("UBR");
        let display = win_registry::string("DisplayVersion");
        windows_version(build.as_deref(), ubr, display.as_deref())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        (None, None)
    }
}

/// Windows' marketing version from the registry facts. Pure, so it is tested
/// on every platform. Build 22000 is the first Windows 11 build.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_version(build: Option<&str>, ubr: Option<u32>, display: Option<&str>) -> (Option<String>, Option<String>) {
    let Some(build_num) = build.and_then(|b| b.trim().parse::<u32>().ok()) else {
        return (None, None);
    };
    let major = if build_num >= 22000 { "11" } else { "10" };
    let version = match display.map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => format!("{major} {d}"),
        None => major.to_string(),
    };
    let os_build = match ubr {
        Some(u) => format!("{build_num}.{u}"),
        None => build_num.to_string(),
    };
    (Some(version), Some(os_build))
}

#[cfg(target_os = "windows")]
mod win_registry {
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD, RRF_RT_REG_SZ};

    const KEY: PCWSTR = w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion");

    fn wide(name: &str) -> Vec<u16> {
        name.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn string(name: &str) -> Option<String> {
        let value = wide(name);
        let mut buf = [0u16; 128];
        let mut size = std::mem::size_of_val(&buf) as u32;
        // SAFETY: buf/size describe a writable buffer of `size` bytes; the
        // value name is NUL-terminated and outlives the call.
        let status = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                KEY,
                PCWSTR(value.as_ptr()),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        if status.is_err() {
            return None;
        }
        let len = (size as usize / 2).min(buf.len());
        let s = String::from_utf16_lossy(&buf[..len]);
        let s = s.trim_end_matches('\0').trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    pub fn dword(name: &str) -> Option<u32> {
        let value = wide(name);
        let mut out: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        // SAFETY: out/size describe a writable 4-byte buffer.
        let status = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                KEY,
                PCWSTR(value.as_ptr()),
                RRF_RT_REG_DWORD,
                None,
                Some((&mut out as *mut u32).cast()),
                Some(&mut size),
            )
        };
        status.is_ok().then_some(out)
    }
}

fn now_unix_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// One event as the frontend reported it, plus when it happened.
struct Event<'a> {
    /// `None` is a pageview; `Some` a custom event.
    name: Option<&'a str>,
    /// The screen it happened on, already through `sanitize_path`.
    url: &'a str,
    props: Option<Map<String, Value>>,
    screen: Option<&'a str>,
    language: Option<&'a str>,
    timestamp: u64,
}

/// The `/api/send` body for one event. Pure, so the shape is unit-tested.
fn build_body(website: &str, session_id: &str, facts: &SystemFacts, event: Event<'_>) -> Value {
    let Event { name, url, props, screen, language, timestamp } = event;
    let mut data = props.unwrap_or_default();
    // A pageview carries no `data`: Umami stores event data for any send that
    // has it, so the system facts on every screen change would add rows per
    // screen and skew the event-property counts. Custom events carry them.
    let with_data = name.is_some();
    let mut put = |key: &str, value: Option<&str>| {
        if let Some(v) = value {
            data.insert(key.into(), Value::String(v.to_string()));
        }
    };
    put("app_version", Some(&facts.version));
    put("os_version", facts.os_version.as_deref());
    put("os_build", facts.os_build.as_deref());
    put("engine_name", Some(ENGINE_NAME));
    put("engine_version", facts.engine_version.as_deref());
    let mut body = serde_json::json!({
        "type": "event",
        "payload": {
            "website": website,
            "id": session_id,
            "hostname": HOSTNAME,
            "url": url,
            "referrer": "",
            "title": format!("Vibo {}", facts.version),
            "tag": facts.version,
            "language": language.unwrap_or(""),
            "screen": screen.unwrap_or(""),
            "timestamp": timestamp,
        }
    });
    if with_data {
        body["payload"]["data"] = Value::Object(data);
    }
    // Umami tells a pageview from a custom event by the presence of `name`.
    if let Some(name) = name {
        let name: String = name.chars().take(MAX_EVENT_NAME).collect();
        body["payload"]["name"] = Value::String(name);
    }
    body
}

/// A screen path fit to send: starts with `/`, only `[a-z0-9/_.:-]` (anything
/// else becomes `-`), at most `MAX_PATH` characters. Missing or empty → `/`.
/// The frontend already sends only coarse paths; this keeps a stray caller
/// (any webview code can invoke the command) from sending free text.
fn sanitize_path(path: Option<&str>) -> String {
    let body = path.map(str::trim).unwrap_or("").trim_start_matches('/');
    let mut out = String::with_capacity(body.len() + 1);
    out.push('/');
    for c in body.chars().take(MAX_PATH - 1) {
        let c = c.to_ascii_lowercase();
        out.push(if c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '.' | ':' | '-') { c } else { '-' });
    }
    out
}

/// Add an event, dropping the oldest when the queue is full.
fn enqueue(queue: &mut VecDeque<Value>, body: Value) {
    queue.push_back(body);
    while queue.len() > MAX_QUEUED {
        queue.pop_front();
    }
}

/// How one send ended, as far as the queue is concerned.
#[derive(Debug, PartialEq)]
enum Outcome {
    /// Done with it — sent, or refused for good. `Some` carries a reason to log.
    Remove(Option<String>),
    /// Try again later: offline, timed out, 429 or 5xx.
    Keep(String),
}

/// Is this HTTP status worth sending again? Pure, so it is tested.
fn status_is_retryable(status: u16) -> bool {
    status == 429 || (500..600).contains(&status)
}

async fn send_one(sender: &Sender, cache: &mut Option<String>, body: &Value) -> Outcome {
    let mut req = sender.client.post(UMAMI_SEND_URL).header("User-Agent", &sender.user_agent).json(body);
    if let Some(token) = cache.as_deref() {
        req = req.header("x-umami-cache", token);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return Outcome::Keep(format!("Umami send failed: {}", crate::error_chain::err_chain(&e))),
    };
    let status = resp.status();
    if !status.is_success() {
        let msg = format!("Umami answered HTTP {}", status.as_u16());
        return if status_is_retryable(status.as_u16()) { Outcome::Keep(msg) } else { Outcome::Remove(Some(msg)) };
    }
    // A 2xx means Umami took it. The body is read only for the session token
    // and the bot flag, and only if it is JSON — its format is Umami's to
    // change (the compose file follows `latest`), not a reason to call a
    // recorded event a failure.
    let answer: Option<Value> = resp.bytes().await.ok().and_then(|b| serde_json::from_slice(&b).ok());
    if let Some(answer) = answer {
        if answer.get("beep").is_some() {
            return Outcome::Remove(Some("Umami dropped the event as a bot (check the User-Agent)".into()));
        }
        if let Some(token) = answer.get("cache").and_then(Value::as_str) {
            *cache = Some(token.to_string());
        }
    }
    Outcome::Remove(None)
}

/// Send the queue in order. `Err` names the first problem met, so the frontend
/// can log it once; whatever is still queued afterwards stays for a retry.
async fn drain(sender: &'static Sender) -> Result<(), String> {
    let mut delivery = sender.delivery.lock().await;
    let Delivery { cache, queue } = &mut *delivery;
    let mut first_error: Option<String> = None;
    while let Some(body) = queue.front() {
        if !enabled() {
            queue.clear();
            return Ok(());
        }
        match send_one(sender, cache, body).await {
            Outcome::Remove(problem) => {
                queue.pop_front();
                if first_error.is_none() {
                    first_error = problem;
                }
            }
            Outcome::Keep(problem) => {
                let waiting = queue.len();
                drop(delivery);
                schedule_retry(sender);
                return Err(first_error.unwrap_or(format!("{problem} ({waiting} queued for a retry)")));
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// One retry `RETRY_DELAY` from now, unless one is already waiting — so a
/// session that goes quiet after an outage still delivers what it queued.
fn schedule_retry(sender: &'static Sender) {
    if sender.retry_scheduled.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(RETRY_DELAY).await;
        sender.retry_scheduled.store(false, Ordering::SeqCst);
        if let Err(e) = drain(sender).await {
            log::debug!("Telemetry retry: {e}");
        }
    });
}

/// Queue one send and deliver what's queued. A no-op (Ok) when telemetry is
/// off or no website id was baked in. Errors are for real failures only — the
/// frontend logs the first one.
async fn queue_and_send(
    app: &tauri::AppHandle,
    name: Option<&str>,
    url: Option<&str>,
    props: Option<Map<String, Value>>,
    screen: Option<&str>,
    language: Option<&str>,
) -> Result<(), String> {
    if !enabled() {
        return Ok(());
    }
    let version = app.package_info().version.to_string();
    let Some(sender) = sender(&version).await else {
        return Ok(());
    };
    let url = sanitize_path(url);
    let body = build_body(
        sender.website,
        &sender.session_id,
        &sender.facts,
        Event { name, url: &url, props, screen, language, timestamp: now_unix_secs() },
    );
    enqueue(&mut sender.delivery.lock().await.queue, body);
    drain(sender).await
}

/// Queue one anonymous custom event and send what's queued. `url` is the
/// screen it happened on.
#[tauri::command]
pub async fn telemetry_track(
    app: tauri::AppHandle,
    name: String,
    url: Option<String>,
    props: Option<Map<String, Value>>,
    screen: Option<String>,
    language: Option<String>,
) -> Result<(), String> {
    queue_and_send(&app, Some(&name), url.as_deref(), props, screen.as_deref(), language.as_deref()).await
}

/// Queue one pageview — the user opened a screen — and send what's queued.
/// This is what fills Umami's Overview; see the module doc.
#[tauri::command]
pub async fn telemetry_pageview(
    app: tauri::AppHandle,
    url: String,
    screen: Option<String>,
    language: Option<String>,
) -> Result<(), String> {
    queue_and_send(&app, None, Some(&url), None, screen.as_deref(), language.as_deref()).await
}

/// The user's telemetry switch, mirrored from the frontend. Turning it off
/// drops whatever is still queued.
#[tauri::command]
pub async fn telemetry_set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::SeqCst);
    if !enabled {
        if let Some(Some(sender)) = SENDER.get() {
            sender.delivery.lock().await.queue.clear();
        }
    }
}

/// Called from `RunEvent::Exit`: send what's still queued, for at most
/// `EXIT_FLUSH_BUDGET`. Runs on its own thread (the exit handler is on the main
/// thread, where blocking on the runtime is not ours to do), and the caller
/// waits only as long as the budget.
pub fn flush_on_exit() {
    if !enabled() {
        return;
    }
    let Some(Some(sender)) = SENDER.get() else {
        return;
    };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // The lock wait is inside the budget too: a drain stuck on an offline
        // send holds the lock for up to SEND_TIMEOUT.
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(EXIT_FLUSH_BUDGET, async {
                let has_queued = !sender.delivery.lock().await.queue.is_empty();
                if has_queued {
                    let _ = drain(sender).await;
                }
            })
            .await;
        });
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(EXIT_FLUSH_BUDGET + Duration::from_millis(250));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> SystemFacts {
        SystemFacts {
            version: "1.2.3".into(),
            os_version: Some("27.2".into()),
            os_build: None,
            engine_version: Some("621.1.15".into()),
        }
    }

    fn bare_event(name: &str) -> Event<'_> {
        Event { name: Some(name), url: "/", props: None, screen: None, language: None, timestamp: 0 }
    }

    #[test]
    fn test_body_has_every_field_umami_requires() {
        let mut props = Map::new();
        props.insert("source".into(), Value::String("local".into()));
        let body = build_body(
            "w-1",
            "s-1",
            &facts(),
            Event {
                name: Some("track_played"),
                url: "/library",
                props: Some(props),
                screen: Some("1920x1080"),
                language: Some("en-US"),
                timestamp: 1_700_000_000,
            },
        );
        let p = &body["payload"];
        assert_eq!(body["type"], "event");
        for field in ["website", "hostname", "url", "referrer", "title", "tag", "language", "screen", "name"] {
            assert!(p.get(field).is_some(), "missing payload.{field}");
        }
        assert_eq!(p["hostname"], HOSTNAME);
        assert_eq!(p["url"], "/library");
        assert_eq!(p["id"], "s-1");
        assert_eq!(p["tag"], "1.2.3");
        assert_eq!(p["timestamp"], 1_700_000_000u64);
        assert_eq!(p["data"]["source"], "local");
        assert_eq!(p["data"]["app_version"], "1.2.3");
        assert_eq!(p["data"]["os_version"], "27.2");
        assert_eq!(p["data"]["engine_name"], ENGINE_NAME);
        assert_eq!(p["data"]["engine_version"], "621.1.15");
        assert!(p["data"].get("os_build").is_none(), "an unknown fact is left out, not sent empty");
    }

    #[test]
    fn test_body_without_props_carries_only_the_system_facts() {
        let bare = SystemFacts { version: "1.2.3".into(), os_version: None, os_build: None, engine_version: None };
        let body = build_body("w-1", "s-1", &bare, bare_event("app_started"));
        let data = body["payload"]["data"].as_object().unwrap();
        assert_eq!(data.len(), 2);
        assert_eq!(data["app_version"], "1.2.3");
        assert_eq!(data["engine_name"], ENGINE_NAME);
        assert_eq!(body["payload"]["screen"], "");
    }

    #[test]
    fn test_pageview_has_no_name_and_carries_its_screen() {
        let body = build_body(
            "w-1",
            "s-1",
            &facts(),
            Event { name: None, url: "/artist", props: None, screen: None, language: None, timestamp: 0 },
        );
        let p = &body["payload"];
        assert_eq!(body["type"], "event");
        assert!(p.get("name").is_none(), "a name would make Umami file it as a custom event");
        assert!(p.get("data").is_none(), "Umami would store the facts as event data on every screen change");
        assert_eq!(p["url"], "/artist");
        assert_eq!(p["website"], "w-1");
    }

    #[test]
    fn test_paths_are_coarse_and_bounded() {
        assert_eq!(sanitize_path(Some("/home")), "/home");
        assert_eq!(sanitize_path(Some("plugin/spotify-browse/home")), "/plugin/spotify-browse/home");
        assert_eq!(sanitize_path(Some("/Artist/Björk G?x=1")), "/artist/bj-rk-g-x-1");
        assert_eq!(sanitize_path(None), "/");
        assert_eq!(sanitize_path(Some("  ")), "/");
        assert_eq!(sanitize_path(Some(&"a".repeat(500))).len(), MAX_PATH);
    }

    #[test]
    fn test_event_name_is_capped_at_umamis_limit() {
        let long = "x".repeat(80);
        let body = build_body("w-1", "s-1", &facts(), bare_event(&long));
        assert_eq!(body["payload"]["name"].as_str().unwrap().len(), MAX_EVENT_NAME);
    }

    #[test]
    fn test_user_agent_is_browser_shaped_and_names_the_app() {
        for platform in [UaPlatform::MacOs, UaPlatform::Windows, UaPlatform::Linux] {
            for engine in [Some("131.0.2903.70"), Some("621.1.15"), None, Some("garbage")] {
                let ua = user_agent(platform, "1.0.125", engine);
                assert!(ua.starts_with("Mozilla/5.0 ("), "{ua}");
                assert!(ua.ends_with("Vibo/1.0.125"), "{ua}");
                // Words that trip Umami's bot filter (isbot).
                for bad in ["bot", "crawl", "spider", "http", "headless"] {
                    assert!(!ua.to_lowercase().contains(bad), "UA contains {bad}: {ua}");
                }
            }
        }
    }

    #[test]
    fn test_user_agent_names_the_webview_engine_umami_recognizes() {
        // Umami's parser (detect-browser): `Version/x … Safari` → safari,
        // `Edg/x` → edge-chromium.
        let mac = user_agent(UaPlatform::MacOs, "1.0.125", Some("621.1.15"));
        assert!(mac.contains("Mac OS X") && mac.contains("Version/") && mac.contains(" Safari/"), "{mac}");
        assert!(!mac.contains("Chrome") && !mac.contains("Edg/"), "{mac}");

        let win = user_agent(UaPlatform::Windows, "1.0.125", Some("131.0.2903.70"));
        assert!(win.contains("Windows NT 10.0"), "{win}");
        assert!(win.contains("Chrome/131.0.0.0") && win.contains("Edg/131.0.2903.70"), "{win}");

        let unknown = user_agent(UaPlatform::Windows, "1.0.125", Some("garbage"));
        assert!(unknown.contains("Chrome/120.0.0.0") && unknown.contains("Edg/120.0.0.0"), "{unknown}");
    }

    #[test]
    fn test_windows_version_tells_11_from_10_by_build() {
        assert_eq!(
            windows_version(Some("22631"), Some(4317), Some("23H2")),
            (Some("11 23H2".into()), Some("22631.4317".into()))
        );
        assert_eq!(
            windows_version(Some("19045"), Some(5737), Some("22H2")),
            (Some("10 22H2".into()), Some("19045.5737".into()))
        );
        assert_eq!(windows_version(Some("22000"), None, None), (Some("11".into()), Some("22000".into())));
        assert_eq!(windows_version(None, Some(1), Some("23H2")), (None, None));
        assert_eq!(windows_version(Some("garbage"), None, None), (None, None));
    }

    #[test]
    fn test_session_ids_are_random_hex_within_umamis_limit() {
        let a = new_session_id().unwrap();
        let b = new_session_id().unwrap();
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn test_queue_drops_the_oldest_past_its_cap() {
        let mut q = VecDeque::new();
        for i in 0..(MAX_QUEUED + 5) {
            enqueue(&mut q, Value::from(i));
        }
        assert_eq!(q.len(), MAX_QUEUED);
        assert_eq!(q.front(), Some(&Value::from(5)));
        assert_eq!(q.back(), Some(&Value::from(MAX_QUEUED + 4)));
    }

    #[test]
    fn test_only_server_trouble_is_retried() {
        for s in [429, 500, 502, 503, 504] {
            assert!(status_is_retryable(s), "{s} should be retried");
        }
        for s in [200, 400, 403, 404, 413] {
            assert!(!status_is_retryable(s), "{s} should not be retried");
        }
    }
}
