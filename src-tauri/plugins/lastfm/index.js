// Last.fm Plugin for Vibo
// Scrobbling and Now Playing. Since 2026-12-01 Last.fm refuses every API read
// (error 33, "Pro Required") unless the API key's owner has Pro, so the plugin
// only writes: track.scrobble, track.updateNowPlaying, and auth.getSession for
// sign-in. Nothing reads Last.fm's data any more.

function activate(api) {
  var BASE_URL = "https://ws.audioscrobbler.com/2.0/";
  // The host's default User-Agent is browser-style, which some filtering
  // proxies block from a non-browser client; name ourselves instead.
  var CLIENT_HEADERS = { "User-Agent": "Vibo" };

  // Last.fm error 33: the call needs a Pro subscription on the API key's
  // owner. Said in words wherever it surfaces, never as a bare error number.
  var PRO_REQUIRED = 33;
  var PRO_MESSAGE = "Last.fm now requires a Pro subscription for this";

  // What the read features (removed in 2.0.0) left in plugin storage, and their
  // scheduled tasks. Cleared once per profile; the marker says it was done.
  var RETIRED_STORAGE_KEYS = ["lastfm_auto_import", "lastfm_loved_auto", "home_mixes"];
  var RETIRED_TASKS = ["auto-import", "auto-import-loved"];
  var RETIRED_MARKER = "retired_reads_cleared";

  var state = {
    apiKey: null,
    apiSecret: null,
    sessionKey: null,
    username: null,
    // The profile picture an earlier version read (user.getInfo, now refused),
    // kept with the session for the host's Accounts list. Never fetched again.
    avatarUrl: null,
    // Why the last sign-in failed, shown in the settings panel until the next try.
    authError: null,
  };

  // Deferred promise that resolves once the API key is loaded.
  var _resolveApiKeyReady;
  var apiKeyReady = new Promise(function (resolve) { _resolveApiKeyReady = resolve; });

  // ===== MD5 Implementation (RFC 1321) =====
  // Based on public-domain code by Joseph Myers

  function md5(string) {
    function md5cycle(x, k) {
      var a = x[0], b = x[1], c = x[2], d = x[3];
      a = ff(a, b, c, d, k[0], 7, -680876936);
      d = ff(d, a, b, c, k[1], 12, -389564586);
      c = ff(c, d, a, b, k[2], 17, 606105819);
      b = ff(b, c, d, a, k[3], 22, -1044525330);
      a = ff(a, b, c, d, k[4], 7, -176418897);
      d = ff(d, a, b, c, k[5], 12, 1200080426);
      c = ff(c, d, a, b, k[6], 17, -1473231341);
      b = ff(b, c, d, a, k[7], 22, -45705983);
      a = ff(a, b, c, d, k[8], 7, 1770035416);
      d = ff(d, a, b, c, k[9], 12, -1958414417);
      c = ff(c, d, a, b, k[10], 17, -42063);
      b = ff(b, c, d, a, k[11], 22, -1990404162);
      a = ff(a, b, c, d, k[12], 7, 1804603682);
      d = ff(d, a, b, c, k[13], 12, -40341101);
      c = ff(c, d, a, b, k[14], 17, -1502002290);
      b = ff(b, c, d, a, k[15], 22, 1236535329);
      a = gg(a, b, c, d, k[1], 5, -165796510);
      d = gg(d, a, b, c, k[6], 9, -1069501632);
      c = gg(c, d, a, b, k[11], 14, 643717713);
      b = gg(b, c, d, a, k[0], 20, -373897302);
      a = gg(a, b, c, d, k[5], 5, -701558691);
      d = gg(d, a, b, c, k[10], 9, 38016083);
      c = gg(c, d, a, b, k[15], 14, -660478335);
      b = gg(b, c, d, a, k[4], 20, -405537848);
      a = gg(a, b, c, d, k[9], 5, 568446438);
      d = gg(d, a, b, c, k[14], 9, -1019803690);
      c = gg(c, d, a, b, k[3], 14, -187363961);
      b = gg(b, c, d, a, k[8], 20, 1163531501);
      a = gg(a, b, c, d, k[13], 5, -1444681467);
      d = gg(d, a, b, c, k[2], 9, -51403784);
      c = gg(c, d, a, b, k[7], 14, 1735328473);
      b = gg(b, c, d, a, k[12], 20, -1926607734);
      a = hh(a, b, c, d, k[5], 4, -378558);
      d = hh(d, a, b, c, k[8], 11, -2022574463);
      c = hh(c, d, a, b, k[11], 16, 1839030562);
      b = hh(b, c, d, a, k[14], 23, -35309556);
      a = hh(a, b, c, d, k[1], 4, -1530992060);
      d = hh(d, a, b, c, k[4], 11, 1272893353);
      c = hh(c, d, a, b, k[7], 16, -155497632);
      b = hh(b, c, d, a, k[10], 23, -1094730640);
      a = hh(a, b, c, d, k[13], 4, 681279174);
      d = hh(d, a, b, c, k[0], 11, -358537222);
      c = hh(c, d, a, b, k[3], 16, -722521979);
      b = hh(b, c, d, a, k[6], 23, 76029189);
      a = hh(a, b, c, d, k[9], 4, -640364487);
      d = hh(d, a, b, c, k[12], 11, -421815835);
      c = hh(c, d, a, b, k[15], 16, 530742520);
      b = hh(b, c, d, a, k[2], 23, -995338651);
      a = ii(a, b, c, d, k[0], 6, -198630844);
      d = ii(d, a, b, c, k[7], 10, 1126891415);
      c = ii(c, d, a, b, k[14], 15, -1416354905);
      b = ii(b, c, d, a, k[5], 21, -57434055);
      a = ii(a, b, c, d, k[12], 6, 1700485571);
      d = ii(d, a, b, c, k[3], 10, -1894986606);
      c = ii(c, d, a, b, k[10], 15, -1051523);
      b = ii(b, c, d, a, k[1], 21, -2054922799);
      a = ii(a, b, c, d, k[8], 6, 1873313359);
      d = ii(d, a, b, c, k[15], 10, -30611744);
      c = ii(c, d, a, b, k[6], 15, -1560198380);
      b = ii(b, c, d, a, k[13], 21, 1309151649);
      a = ii(a, b, c, d, k[4], 6, -145523070);
      d = ii(d, a, b, c, k[11], 10, -1120210379);
      c = ii(c, d, a, b, k[2], 15, 718787259);
      b = ii(b, c, d, a, k[9], 21, -343485551);
      x[0] = add32(a, x[0]);
      x[1] = add32(b, x[1]);
      x[2] = add32(c, x[2]);
      x[3] = add32(d, x[3]);
    }
    function cmn(q, a, b, x, s, t) {
      a = add32(add32(a, q), add32(x, t));
      return add32((a << s) | (a >>> (32 - s)), b);
    }
    function ff(a, b, c, d, x, s, t) { return cmn((b & c) | ((~b) & d), a, b, x, s, t); }
    function gg(a, b, c, d, x, s, t) { return cmn((b & d) | (c & (~d)), a, b, x, s, t); }
    function hh(a, b, c, d, x, s, t) { return cmn(b ^ c ^ d, a, b, x, s, t); }
    function ii(a, b, c, d, x, s, t) { return cmn(c ^ (b | (~d)), a, b, x, s, t); }
    function add32(a, b) { return (a + b) & 0xFFFFFFFF; }
    function md5blk(s) {
      var md5blks = [];
      for (var i = 0; i < 64; i += 4) {
        md5blks[i >> 2] = s.charCodeAt(i) + (s.charCodeAt(i + 1) << 8) +
          (s.charCodeAt(i + 2) << 16) + (s.charCodeAt(i + 3) << 24);
      }
      return md5blks;
    }
    var hex_chr = "0123456789abcdef".split("");
    function rhex(n) {
      var s = "";
      for (var j = 0; j < 4; j++) {
        s += hex_chr[(n >> (j * 8 + 4)) & 0x0F] + hex_chr[(n >> (j * 8)) & 0x0F];
      }
      return s;
    }
    function hex(x) {
      for (var i = 0; i < x.length; i++) x[i] = rhex(x[i]);
      return x.join("");
    }

    // Convert string to UTF-8 bytes then process
    var s = unescape(encodeURIComponent(string));
    var n = s.length;
    var st = [1732584193, -271733879, -1732584194, 271733878];
    var i;
    for (i = 64; i <= n; i += 64) {
      md5cycle(st, md5blk(s.substring(i - 64, i)));
    }
    s = s.substring(i - 64);
    var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (i = 0; i < s.length; i++) {
      tail[i >> 2] |= s.charCodeAt(i) << ((i % 4) << 3);
    }
    tail[i >> 2] |= 0x80 << ((i % 4) << 3);
    if (i > 55) {
      md5cycle(st, tail);
      for (i = 0; i < 16; i++) tail[i] = 0;
    }
    tail[14] = n * 8;
    md5cycle(st, tail);
    return hex(st);
  }

  // ===== API Signing =====

  function signParams(params) {
    params.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
    var sigInput = "";
    for (var i = 0; i < params.length; i++) {
      sigInput += params[i][0] + params[i][1];
    }
    sigInput += state.apiSecret;
    return md5(sigInput);
  }

  // ===== HTTP Helpers =====

  // An answer Last.fm marked as an error. Error 33 gets its words; the rest keep
  // Last.fm's own message with the number.
  function lastfmError(data) {
    var err = data.error === PRO_REQUIRED
      ? new Error(PRO_MESSAGE)
      : new Error("Last.fm error " + data.error + ": " + (data.message || "Unknown"));
    err.code = data.error;
    return err;
  }

  // A proxy's block page or an outage page isn't JSON; say what came back
  // instead of a parser's complaint.
  function readJson(resp) {
    return Promise.resolve().then(function () { return resp.json(); }).catch(function () {
      throw new Error("Last.fm answered HTTP " + resp.status + " with a reply that isn't Last.fm's");
    });
  }

  function lastfmSignedPost(method, extra) {
    var params = [
      ["method", method],
      ["api_key", state.apiKey],
      ["sk", state.sessionKey],
    ];
    if (extra) {
      for (var i = 0; i < extra.length; i++) {
        params.push(extra[i]);
      }
    }
    var sig = signParams(params);
    // Build form body
    var body = "";
    for (var j = 0; j < params.length; j++) {
      if (body) body += "&";
      body += encodeURIComponent(params[j][0]) + "=" + encodeURIComponent(params[j][1]);
    }
    body += "&api_sig=" + encodeURIComponent(sig) + "&format=json";
    return api.network.fetch(BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": CLIENT_HEADERS["User-Agent"] },
      body: body,
    }).then(readJson).then(function (data) {
      if (data && data.error) {
        if (data.error === 9 || data.error === 14) {
          console.warn("[lastfm] Auth error, disconnecting");
          disconnect("Last.fm ended the session (error " + data.error + ") — connect again");
          renderSettings();
        }
        throw lastfmError(data);
      }
      return data;
    });
  }

  // ===== Auth Flow =====

  // Waits for the key: a Connect pressed while the plugin starts would
  // otherwise open the sign-in page with api_key=null.
  function startAuth() {
    return apiKeyReady.then(function () {
      if (!state.apiKey) throw new Error("This build of Viboplr has no Last.fm API key, so it can't connect to Last.fm.");
      state.authError = null;
      var url = "https://www.last.fm/api/auth/?api_key=" + encodeURIComponent(state.apiKey)
        + "&cb=" + encodeURIComponent("viboplr://lastfm-callback");
      return api.network.openUrl(url);
    });
  }

  function handleAuthCallback(token) {
    var params = [
      ["method", "auth.getSession"],
      ["api_key", state.apiKey],
      ["token", token],
    ];
    var sig = signParams(params);
    var query = "method=auth.getSession"
      + "&api_key=" + encodeURIComponent(state.apiKey)
      + "&token=" + encodeURIComponent(token)
      + "&api_sig=" + encodeURIComponent(sig)
      + "&format=json";
    return api.network.fetch(BASE_URL + "?" + query, { headers: CLIENT_HEADERS }).then(readJson).then(function (data) {
      if (data && data.error) throw lastfmError(data);
      if (!data || !data.session || !data.session.key || !data.session.name) {
        throw new Error("Last.fm sent a sign-in reply without a session");
      }
      state.sessionKey = data.session.key;
      state.username = data.session.name;
      state.avatarUrl = null;
      state.authError = null;
      return api.storage.set("lastfm_session", {
        sessionKey: state.sessionKey,
        username: state.username,
      });
    }).then(function () {
      console.log("[lastfm] Authenticated as", state.username);
      reportSignedIn();
      renderSettings();
    }).catch(function (err) {
      console.error("[lastfm] Auth failed:", err);
      state.authError = "Couldn't connect: " + (err && err.message ? err.message : String(err));
      renderSettings();
    });
  }

  // expiredMessage: Last.fm rejected the session (error 9/14) — the user
  // didn't sign out, so the host shows it as expired, not signed out.
  function disconnect(expiredMessage) {
    // Before the stored session is read: it must not come back once read.
    if (!sessionRestored) signedOutEarly = true;
    var user = state.username ? accountUser() : null;
    state.sessionKey = null;
    state.username = null;
    state.avatarUrl = null;
    api.storage.delete("lastfm_session");
    if (expiredMessage) {
      var expired = { state: "expired", message: expiredMessage };
      if (user) expired.user = user;
      reportAccount(expired);
    } else {
      reportAccount({ state: "signedOut" });
    }
  }

  // ===== Account (api.account: the host's Accounts list) =====
  // Hosts without api.account (older desktop builds) skip all of this.

  function reportAccount(account) {
    if (!api.account || !api.account.set) return;
    try {
      var r = api.account.set(account);
      if (r && typeof r.catch === "function") {
        r.catch(function (e) { console.error("[lastfm] account.set failed:", e); });
      }
    } catch (e) {
      console.error("[lastfm] account.set failed:", e);
    }
  }

  function profileUrl(name) {
    return "https://www.last.fm/user/" + encodeURIComponent(name);
  }

  function accountUser() {
    var user = { name: state.username, url: profileUrl(state.username) };
    if (state.avatarUrl) user.avatarUrl = state.avatarUrl;
    return user;
  }

  function reportSignedIn() {
    if (state.sessionKey && state.username) reportAccount({ state: "signedIn", user: accountUser() });
  }

  // Deep link handler
  api.network.onDeepLink(function (url) {
    if (url.indexOf("viboplr://lastfm-callback") !== 0) return;
    var qIndex = url.indexOf("?");
    if (qIndex === -1) return;
    var params = new URLSearchParams(url.substring(qIndex + 1));
    var token = params.get("token");
    if (token) {
      handleAuthCallback(token);
    }
  });

  // ===== Playback Hooks =====

  api.playback.onTrackStarted(function (track) {
    if (!state.sessionKey || !track) return;
    var artist = track.artist_name;
    var title = track.title;
    if (!artist || !title) return;
    var extra = [["artist", artist], ["track", title]];
    if (track.album_title) extra.push(["album", track.album_title]);
    if (track.duration_secs) extra.push(["duration", String(Math.round(track.duration_secs))]);
    lastfmSignedPost("track.updateNowPlaying", extra).catch(function (err) {
      console.warn("[lastfm] now_playing error:", err.message);
    });
  });

  // The returned report is the status line under Last.fm in Settings →
  // Scrobbling (older hosts ignore it).
  api.playback.onTrackScrobbled(function (track) {
    if (!track) return;
    if (!state.sessionKey) return { status: "skipped", message: "Connect Last.fm in its settings to scrobble" };
    var artist = track.artist_name;
    var title = track.title;
    if (!artist || !title) return { status: "skipped", message: "Last.fm needs an artist and a title" };
    var ts = String(Math.floor(Date.now() / 1000));
    var extra = [["artist", artist], ["track", title], ["timestamp", ts]];
    if (track.album_title) extra.push(["album", track.album_title]);
    if (track.duration_secs) extra.push(["duration", String(Math.round(track.duration_secs))]);
    return lastfmSignedPost("track.scrobble", extra).then(function (data) {
      // Last.fm answers 200 for a scrobble it ignored (bad timestamp, a
      // filtered artist…), with the reason inside.
      var attr = data && data.scrobbles && data.scrobbles["@attr"];
      if (attr && Number(attr.ignored) > 0) {
        var ignored = data.scrobbles.scrobble && data.scrobbles.scrobble.ignoredMessage;
        var reason = ignored && ignored["#text"];
        return { status: "skipped", message: "Last.fm ignored it" + (reason ? ": " + reason : "") };
      }
      return { status: "sent" };
    }, function (err) {
      console.warn("[lastfm] scrobble error:", err.message);
      return { status: "failed", message: err.message };
    });
  });

  // ===== Assistant tools (api.assistant) =====
  // Only the account: the app can't read anything back from Last.fm, so the
  // instructions send an assistant to last.fm in a browser for the user's
  // data. Answered from the stored session, with no request to Last.fm.
  // Never return the session key or api secret from a tool.

  if (api.assistant) {
    api.assistant.onTool("account_status", async function () {
      var connected = !!(state.sessionKey && state.username);
      return {
        connected: connected,
        username: connected ? state.username : null,
        profileUrl: connected ? profileUrl(state.username) : null,
      };
    });
  }

  // ===== Settings Panel =====

  function renderSettings() {
    var accountRows = [];
    if (state.sessionKey && state.username) {
      accountRows.push({
        type: "settings-row",
        label: "Connection",
        description: "Scrobbling as " + state.username,
        control: { type: "button", label: "Disconnect", action: "lastfm-disconnect" },
      });
      accountRows.push({
        type: "settings-row",
        label: "Profile",
        description: "last.fm/user/" + state.username,
        control: { type: "button", label: "Open", action: "lastfm-open-profile" },
      });
    } else {
      accountRows.push({
        type: "settings-row",
        label: "Connection",
        description: state.authError || "Connect to scrobble your plays",
        control: { type: "button", label: "Connect", action: "lastfm-connect", variant: "accent", style: { background: "#d51007", borderColor: "#d51007" } },
      });
    }

    api.ui.setViewData("lastfm-settings", {
      type: "layout",
      direction: "vertical",
      children: [
        { type: "section", title: "Account", children: accountRows },
        {
          type: "text",
          content: "<p>Vibo sends Last.fm what you play: scrobbles and Now Playing. "
            + "Since December 2026 Last.fm lets an app read its data only on a paid plan, "
            + "so Vibo no longer reads anything from Last.fm. Bios, similar artists, your charts "
            + "and your loved tracks are still on last.fm.</p>",
        },
      ],
    });
  }

  // ===== UI Actions =====

  api.ui.onAction("lastfm-connect", function () {
    return startAuth();
  });

  api.ui.onAction("lastfm-disconnect", function () {
    disconnect();
    renderSettings();
  });

  api.ui.onAction("lastfm-open-profile", function () {
    if (state.username) {
      api.network.openUrl(profileUrl(state.username));
    }
  });

  // ===== Retired features' leftovers =====

  // Versions before 2.0.0 stored import settings and a Home shelf snapshot, and
  // registered two scheduled imports. Clear them once; a failure leaves the
  // marker unset, so the next start tries again. (The per-entity `cache:*`
  // responses of the old info types can't be listed, so they stay until the
  // plugin is uninstalled.)
  function clearRetiredData() {
    return api.storage.get(RETIRED_MARKER).then(function (done) {
      if (done) return;
      var jobs = RETIRED_STORAGE_KEYS.map(function (key) { return api.storage.delete(key); });
      if (api.scheduler && typeof api.scheduler.unregister === "function") {
        RETIRED_TASKS.forEach(function (task) { jobs.push(api.scheduler.unregister(task)); });
      }
      return Promise.all(jobs).then(function () { return api.storage.set(RETIRED_MARKER, true); });
    }).catch(function (e) {
      console.error("[lastfm] Couldn't clear what the retired features stored:", e);
    });
  }

  // ===== Initialize =====

  // Returned to the host, which keeps the plugin starting (its account and
  // settings buttons unavailable) until the key and the session are read.
  var sessionRestored = false;
  var signedOutEarly = false;
  return Promise.all([
    api.env.get("LASTFM_API_KEY"),
    api.env.get("LASTFM_API_SECRET"),
  ]).then(function (creds) {
    state.apiKey = creds[0];
    state.apiSecret = creds[1];
    _resolveApiKeyReady();

    // Restore session
    return api.storage.get("lastfm_session");
  }).then(function (session) {
    sessionRestored = true;
    if (signedOutEarly) session = null;
    if (session && session.sessionKey && session.username) {
      state.sessionKey = session.sessionKey;
      state.username = session.username;
      state.avatarUrl = typeof session.avatarUrl === "string" ? session.avatarUrl : null;
      reportSignedIn();
    } else {
      reportAccount({ state: "signedOut" });
    }
    renderSettings();
    // Not part of the start: the host needn't wait for it.
    clearRetiredData();
  }).catch(function (err) {
    console.error("[lastfm] init error:", err);
    _resolveApiKeyReady(); // Unblock Connect — it reports the missing key itself
    renderSettings();
  });
}

function deactivate() {}

return { activate: activate, deactivate: deactivate };
