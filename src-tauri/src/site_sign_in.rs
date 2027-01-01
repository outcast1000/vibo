//! Sign in to a website in a Vibo window, and lend that session to one tool.
//!
//! Exists for yt-dlp: YouTube answers some anonymous requests with its "confirm
//! you're not a bot" check, and lets a signed-in one through. yt-dlp takes a
//! session only as a cookie file (`--cookies`), and a site's login cookies are
//! `HttpOnly`, so neither a plugin nor a script in the page can hand them over.
//!
//! Three rules shape this module:
//!
//! - **The window is the host's.** It is not a browse window: a plugin can run
//!   scripts in those, and this one has a password typed into it. Its label
//!   (`signin-*`) matches no capability, so the page has no IPC either.
//! - **The window is private (`incognito`) and used once.** Its cookies are
//!   copied out after the sign-in and the session never opens in a browser
//!   again, because YouTube rotates the cookies of a session a browser has open
//!   and would sign the copy out. yt-dlp writes what the site renewed back to
//!   its file, and `SignedRun::finish` keeps that.
//! - **Only known sites and tools** (`SITES`). A run with a session takes a short
//!   list of arguments (`check_args`) and one URL on that site.
//!
//! What this does **not** promise: a plugin allowed to run yt-dlp freely can make
//! it run anything (`--exec`), so the cookie file is out of its API, not out of
//! its reach. The permission text says the plugin acts as the signed-in account.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use tauri::webview::Cookie;
use tauri::{Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::commands::AppState;

struct Site {
    /// What the plugin names, and the domain whose cookies are kept.
    id: &'static str,
    name: &'static str,
    sign_in_url: &'static str,
    /// Every one of these present = signed in.
    login_cookies: &'static [&'static str],
    /// Hosts a run with this session may be pointed at (exact or a subdomain).
    url_hosts: &'static [&'static str],
    tools: &'static [&'static str],
}

const SITES: &[Site] = &[Site {
    id: "youtube.com",
    name: "YouTube",
    sign_in_url: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3D%252F",
    login_cookies: &["LOGIN_INFO", "SAPISID"],
    url_hosts: &["youtube.com", "youtu.be"],
    tools: &["yt-dlp"],
}];

const SESSIONS_DIR: &str = "site-sessions";
/// How long the window waits for the user before it closes itself.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const POLL: Duration = Duration::from_secs(1);
/// The site sets the rest of its cookies just after the ones we look for.
const SETTLE: Duration = Duration::from_secs(3);
/// A run's private copy is deleted with the run; one older than this was left by
/// a crash.
const STALE_COPY: Duration = Duration::from_secs(60 * 60);

/// Serializes changes to the stored sessions.
static STORE: Mutex<()> = Mutex::new(());
static SEQ: AtomicU64 = AtomicU64::new(1);

fn store_lock() -> std::sync::MutexGuard<'static, ()> {
    STORE.lock().unwrap_or_else(|e| e.into_inner())
}

fn site(id: &str) -> Result<&'static Site, String> {
    SITES.iter().find(|s| s.id == id).ok_or_else(|| format!("Vibo can't sign in to {id}"))
}

fn plugin_dir(app_dir: &Path, plugin_id: &str) -> Result<PathBuf, String> {
    crate::commands::validate_path_segment(plugin_id).map_err(|_| "Invalid plugin ID".to_string())?;
    Ok(app_dir.join(SESSIONS_DIR).join(plugin_id))
}

fn session_path(app_dir: &Path, plugin_id: &str, site: &Site) -> Result<PathBuf, String> {
    Ok(plugin_dir(app_dir, plugin_id)?.join(format!("{}.txt", site.id)))
}

/// Create `path` readable by this user alone. On Windows the profile folder's
/// own permissions do that.
fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)?.write_all(text.as_bytes())
}

fn private_copy_path(dir: &Path) -> PathBuf {
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    dir.join(format!("run-{}-{}-{nanos}.tmp", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)))
}

/// Replace the stored session in one step, so a crash can't leave half a file.
fn save_session(path: &Path, text: &str) -> Result<(), String> {
    let dir = path.parent().ok_or("Invalid session path")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't create the sign-in folder: {e}"))?;
    let tmp = private_copy_path(dir);
    write_private(&tmp, text)
        .and_then(|()| std::fs::rename(&tmp, path))
        .map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            format!("Couldn't save the sign-in: {e}")
        })
}

fn remove_file_if_any(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Couldn't delete the sign-in: {e}")),
        _ => Ok(()),
    }
}

/// One line of a Netscape cookie file, or `None` for a cookie of another site or
/// one the format can't carry.
fn cookie_line(site: &Site, cookie: &Cookie<'_>) -> Option<String> {
    // `domain()` has already dropped a leading dot, which is what told a
    // domain-wide cookie from a host-only one. The bare domain is the
    // domain-wide case for every cookie that matters here.
    let domain = cookie.domain()?.to_ascii_lowercase();
    let (domain, wide) = if domain == site.id {
        (format!(".{domain}"), "TRUE")
    } else if domain.ends_with(&format!(".{}", site.id)) {
        (domain, "FALSE")
    } else {
        return None;
    };
    let path = cookie.path().unwrap_or("/");
    let expires = cookie.expires_datetime().map(|t| t.unix_timestamp()).unwrap_or(0);
    let secure = if cookie.secure().unwrap_or(false) { "TRUE" } else { "FALSE" };
    let fields = [cookie.name(), cookie.value(), path];
    if fields.iter().any(|f| f.chars().any(char::is_control)) {
        return None;
    }
    Some(format!("{domain}\t{wide}\t{path}\t{secure}\t{expires}\t{}\t{}\n", cookie.name(), cookie.value()))
}

fn cookie_file(site: &Site, cookies: &[Cookie<'_>]) -> String {
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    out.extend(cookies.iter().filter_map(|c| cookie_line(site, c)));
    out
}

/// Whether a cookie file holds a signed-in session of `site`.
fn is_signed_in(site: &Site, text: &str) -> bool {
    let names: HashSet<&str> = text
        .lines()
        .map(|l| l.strip_prefix("#HttpOnly_").unwrap_or(l))
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            (f.len() == 7 && !f[6].is_empty()).then(|| f[5])
        })
        .collect();
    site.login_cookies.iter().all(|c| names.contains(c))
}

/// Arguments a run with a session may carry: what reading a video's details
/// takes, and nothing that writes a file, runs a program or prints cookies.
fn check_args(site: &Site, args: &[String]) -> Result<(), String> {
    const FLAGS: &[&str] = &["-j", "--no-warnings", "--no-playlist", "--skip-download"];
    const WITH_VALUE: &[&str] = &["-f", "--print", "--encoding"];
    let mut urls = 0;
    let mut it = args.iter();
    while let Some(arg) = it.next() {
        if FLAGS.contains(&arg.as_str()) {
            continue;
        }
        if WITH_VALUE.contains(&arg.as_str()) {
            let value = it.next().ok_or_else(|| format!("{arg} needs a value"))?;
            if value.to_ascii_lowercase().contains("cookie") {
                return Err("A signed-in run can't print cookies".to_string());
            }
            continue;
        }
        let on_site = tauri::Url::parse(arg).ok().filter(|u| u.scheme() == "https").and_then(|u| {
            let host = u.host_str()?.to_ascii_lowercase();
            Some(site.url_hosts.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))))
        });
        match on_site {
            Some(true) => urls += 1,
            Some(false) => return Err(format!("A run signed in to {} can only open {} links", site.name, site.name)),
            None => return Err(format!("A signed-in run can't use {arg}")),
        }
    }
    if urls == 1 { Ok(()) } else { Err("A signed-in run takes exactly one link".to_string()) }
}

/// One tool run with a stored session: owns the private copy the tool reads and
/// writes, and deletes it when dropped.
pub struct SignedRun {
    site: &'static Site,
    session: PathBuf,
    copy: PathBuf,
    original: String,
}

impl SignedRun {
    pub fn begin(app_dir: &Path, plugin_id: &str, site_id: &str, tool: &str, args: &[String]) -> Result<Self, String> {
        let site = site(site_id)?;
        if !site.tools.contains(&tool) {
            return Err(format!("{tool} can't use a {} sign-in", site.name));
        }
        check_args(site, args)?;
        let dir = plugin_dir(app_dir, plugin_id)?;
        let session = session_path(app_dir, plugin_id, site)?;
        let _guard = store_lock();
        sweep_stale_copies(&dir);
        let original = std::fs::read_to_string(&session).map_err(|_| format!("Not signed in to {}", site.name))?;
        let copy = private_copy_path(&dir);
        write_private(&copy, &original).map_err(|e| format!("Couldn't prepare the sign-in: {e}"))?;
        Ok(Self { site, session, copy, original })
    }

    /// The tool's arguments with the session added.
    pub fn args(&self, args: &[String]) -> Vec<String> {
        let mut out = vec!["--cookies".to_string(), self.copy.to_string_lossy().into_owned()];
        out.extend_from_slice(args);
        out
    }

    /// Keep the cookies the site renewed during the run. Skipped when the stored
    /// session changed meanwhile: a sign-out must not be undone by a run that
    /// was still going, nor a newer sign-in replaced.
    pub fn finish(self) {
        let Ok(renewed) = std::fs::read_to_string(&self.copy) else { return };
        if renewed == self.original || !is_signed_in(self.site, &renewed) {
            return;
        }
        let _guard = store_lock();
        if std::fs::read_to_string(&self.session).ok().as_deref() != Some(self.original.as_str()) {
            return;
        }
        if let Err(e) = save_session(&self.session, &renewed) {
            log::warn!("{} sign-in: {e}", self.site.name);
        }
    }
}

impl Drop for SignedRun {
    fn drop(&mut self) {
        if let Err(e) = remove_file_if_any(&self.copy) {
            log::warn!("{} sign-in copy: {e}", self.site.name);
        }
    }
}

fn sweep_stale_copies(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        if entry.path().extension().is_none_or(|e| e != "tmp") {
            continue;
        }
        let old = entry.metadata().and_then(|m| m.modified()).ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > STALE_COPY);
        if old {
            if let Err(e) = remove_file_if_any(&entry.path()) {
                log::warn!("Old sign-in copy: {e}");
            }
        }
    }
}

/// Delete every session of a plugin (uninstalled, or its permissions revoked).
pub fn remove_all(app_dir: &Path, plugin_id: &str) -> Result<(), String> {
    let dir = plugin_dir(app_dir, plugin_id)?;
    let _guard = store_lock();
    match std::fs::remove_dir_all(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Couldn't delete the sign-in: {e}")),
        _ => Ok(()),
    }
}

/// Cookie reads block on the webview's own thread, and on Windows deadlock when
/// made from an event handler or a synchronous command.
async fn read_cookies(window: &tauri::WebviewWindow) -> Result<Vec<Cookie<'static>>, String> {
    let window = window.clone();
    tauri::async_runtime::spawn_blocking(move || window.cookies().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Open the sign-in window and wait. `true` = signed in and stored, `false` =
/// the user closed it, or it timed out.
#[tauri::command]
pub async fn site_sign_in_open(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
    site_id: String,
) -> Result<bool, String> {
    let site = site(&site_id)?;
    let path = session_path(&state.app_dir, &plugin_id, site)?;
    let label = format!("signin-{}", site.id.replace('.', "-"));
    if let Some(open) = app.get_webview_window(&label) {
        let _ = open.set_focus();
        return Err(format!("The {} sign-in window is already open", site.name));
    }
    let url = tauri::Url::parse(site.sign_in_url).map_err(|e| e.to_string())?;
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url))
        .title(format!("Sign in to {} — Vibo", site.name))
        .inner_size(900.0, 760.0)
        .incognito(true)
        .on_navigation(|url| crate::browse_window::is_navigable(url.as_str()));
    if let Some(ua) = crate::browse_window::browse_user_agent() {
        builder = builder.user_agent(ua);
    }
    let window = builder.build().map_err(|e| e.to_string())?;
    // The site's own page opens after the sign-in and may start a video.
    crate::browse_window::mute_webview(&window);

    let started = Instant::now();
    let outcome = loop {
        tokio::time::sleep(POLL).await;
        if app.get_webview_window(&label).is_none() {
            return Ok(false);
        }
        if started.elapsed() > SIGN_IN_TIMEOUT {
            break Ok(false);
        }
        match read_cookies(&window).await {
            Ok(cookies) if is_signed_in(site, &cookie_file(site, &cookies)) => {
                tokio::time::sleep(SETTLE).await;
                // Closed in the last seconds: what we already have is a session.
                let cookies = read_cookies(&window).await.unwrap_or(cookies);
                let text = cookie_file(site, &cookies);
                let _guard = store_lock();
                break save_session(&path, &text).map(|()| true);
            }
            Ok(_) => {}
            Err(e) => {
                // Closing the window mid-read fails the read; the next turn sees it gone.
                log::debug!("{} sign-in: couldn't read cookies: {e}", site.name);
            }
        }
    };
    if let Err(e) = window.close() {
        log::warn!("{} sign-in window didn't close: {e}", site.name);
    }
    outcome
}

/// Whether the plugin has a stored session for the site. Says nothing about
/// whether the site still accepts it.
#[tauri::command]
pub async fn site_sign_in_status(state: State<'_, AppState>, plugin_id: String, site_id: String) -> Result<bool, String> {
    let site = site(&site_id)?;
    let path = session_path(&state.app_dir, &plugin_id, site)?;
    Ok(std::fs::read_to_string(path).is_ok_and(|text| is_signed_in(site, &text)))
}

/// Forget the plugin's session for one site, or for all of them.
#[tauri::command]
pub async fn site_sign_out(state: State<'_, AppState>, plugin_id: String, site_id: Option<String>) -> Result<(), String> {
    let Some(id) = site_id else { return remove_all(&state.app_dir, &plugin_id) };
    let path = session_path(&state.app_dir, &plugin_id, site(&id)?)?;
    let _guard = store_lock();
    remove_file_if_any(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const YT: &str = "https://www.youtube.com/watch?v=aaaaaaaaaaa";

    fn strings(args: &[&str]) -> Vec<String> {
        args.iter().map(|a| a.to_string()).collect()
    }

    fn session(value: &str) -> String {
        format!("# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\t{value}\n.youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\ts\n")
    }

    fn stored(value: &str) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = session_path(dir.path(), "ytdlp", &SITES[0]).unwrap();
        save_session(&path, &session(value)).unwrap();
        (dir, path)
    }

    fn begin(dir: &Path) -> Result<SignedRun, String> {
        SignedRun::begin(dir, "ytdlp", "youtube.com", "yt-dlp", &strings(&["-j", YT]))
    }

    #[test]
    fn cookie_file_keeps_only_the_sites_cookies() {
        let cookie = |name: &'static str, domain: &'static str| Cookie::build((name, "v")).domain(domain).path("/").secure(true).http_only(true).build();
        let text = cookie_file(&SITES[0], &[
            cookie("LOGIN_INFO", ".youtube.com"),
            cookie("SAPISID", "youtube.com"),
            cookie("HOST", "www.youtube.com"),
            cookie("SID", ".google.com"),
            cookie("EVIL", "notyoutube.com"),
        ]);
        assert!(text.contains(".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tv\n"));
        assert!(text.contains("\nwww.youtube.com\tFALSE\t/\tTRUE\t0\tHOST\tv\n"));
        assert!(!text.contains("SID\tv\n.google") && !text.contains("google.com") && !text.contains("EVIL"));
        assert!(is_signed_in(&SITES[0], &text));
    }

    #[test]
    fn a_cookie_that_would_forge_a_line_is_dropped() {
        let bad = Cookie::build(("a", "v\n.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tx")).domain("youtube.com").build();
        assert_eq!(cookie_file(&SITES[0], &[bad]).lines().count(), 1);
    }

    #[test]
    fn signed_in_needs_every_login_cookie() {
        assert!(is_signed_in(&SITES[0], &session("x")));
        assert!(!is_signed_in(&SITES[0], &session("")));
        assert!(!is_signed_in(&SITES[0], ".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tx\n"));
        assert!(!is_signed_in(&SITES[0], ""));
    }

    #[test]
    fn args_allow_reading_a_video_and_nothing_else() {
        let ok = |a: &[&str]| check_args(&SITES[0], &strings(a)).is_ok();
        assert!(ok(&["-f", "bestaudio[ext=m4a]/bestaudio", "--print", "%(urls)s", "--print", "%(http_headers)j", "--no-warnings", "--no-playlist", YT]));
        assert!(ok(&["-j", "--no-warnings", "--no-playlist", "https://youtu.be/aaaaaaaaaaa"]));
        for bad in [
            &["--exec", "cat", YT][..],
            &["--exec=cat", YT],
            &["--print-to-file", "x", "y", YT],
            &["--print-traffic", YT],
            &["--cookies", "/tmp/x", YT],
            &["--print", "%(formats.0.cookies)s", YT],
            &["-o", "x", YT],
            &["-v", YT],
            &["-j", "https://evil.example/watch"],
            &["-j", "https://youtube.com.evil.example/"],
            &["-j", "http://www.youtube.com/watch?v=a"],
            &["-j", "ytsearch7:song"],
            &["-j", YT, YT],
            &["-j"],
            &["-f"],
        ] {
            assert!(!ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_run_gets_a_private_copy_that_is_deleted() {
        let (dir, path) = stored("one");
        let run = begin(dir.path()).unwrap();
        let args = run.args(&strings(&["-j", YT]));
        assert_eq!(args[0], "--cookies");
        let copy = PathBuf::from(&args[1]);
        assert_ne!(copy, path);
        assert_eq!(std::fs::read_to_string(&copy).unwrap(), session("one"));
        #[cfg(unix)]
        for p in [&copy, &path] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        drop(run);
        assert!(!copy.exists());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), session("one"));
    }

    #[test]
    fn renewed_cookies_are_kept_but_a_signed_out_file_is_not() {
        let (dir, path) = stored("one");
        let run = begin(dir.path()).unwrap();
        std::fs::write(&run.copy, session("two")).unwrap();
        run.finish();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), session("two"));

        let run = begin(dir.path()).unwrap();
        std::fs::write(&run.copy, "# Netscape").unwrap();
        run.finish();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), session("two"));
    }

    #[test]
    fn a_run_still_going_never_undoes_a_sign_out_or_a_new_sign_in() {
        let (dir, path) = stored("one");
        let run = begin(dir.path()).unwrap();
        std::fs::write(&run.copy, session("renewed")).unwrap();
        save_session(&path, &session("new account")).unwrap();
        run.finish();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), session("new account"));

        let run = begin(dir.path()).unwrap();
        std::fs::write(&run.copy, session("renewed")).unwrap();
        remove_all(dir.path(), "ytdlp").unwrap();
        run.finish();
        assert!(!path.exists());
    }

    #[test]
    fn a_run_is_refused_without_a_session_or_for_another_tool_site_or_plugin() {
        let (dir, _) = stored("one");
        let args = strings(&["-j", YT]);
        let run = |plugin: &str, site: &str, tool: &str| SignedRun::begin(dir.path(), plugin, site, tool, &args).map(|_| ());
        assert!(run("ytdlp", "youtube.com", "yt-dlp").is_ok());
        assert!(run("other", "youtube.com", "yt-dlp").unwrap_err().contains("Not signed in"));
        assert!(run("ytdlp", "youtube.com", "ffmpeg").is_err());
        assert!(run("ytdlp", "example.com", "yt-dlp").is_err());
        assert!(run("../ytdlp", "youtube.com", "yt-dlp").is_err());
    }
}
