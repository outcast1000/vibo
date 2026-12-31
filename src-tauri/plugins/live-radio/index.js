// Live Radio — internet radio for Vibo.
//
// Stations come from Radio Browser (radio-browser.info), a community directory
// with a free API. A station is played as an ordinary http(s) entry marked
// `is_live`: the host (Vibo ≥ 1.0.128) then reconnects it, never seeks it and
// never mistakes it for a song. What it plays arrives as stream titles
// (`api.playback.onStreamTitle`), kept here as the "Heard" list.
//
// ES5 on purpose: the plugin is evaluated with `new Function`, no bundler.

var VIEW = "radio";
var DEFAULT_SERVER = "de1.api.radio-browser.info";
var SERVER_LIST_URL = "https://all.api.radio-browser.info/json/servers";
// Radio Browser asks every client for "AppName/version". scripts/bump.sh keeps
// VERSION in step with manifest.json, and a test checks it.
var VERSION = "0.15.0";
var USER_AGENT = "Vibo-LiveRadio/" + VERSION;
var TIMEOUT_MS = 12000;
var PAGE = 60;
var MAX_RECENT = 12;
var MAX_OFFERED = 100;
var MAX_HEARD = 500;
var HEARD_SHOWN = 200;
// The directory caches its own answers for 10 minutes: asking sooner gets
// the same numbers back.
var REFRESH_MS = 10 * 60 * 1000;
var BYUUID_CHUNK = 100;
// "More like this" starts from two of a station's tags and falls back to one
// when two find fewer stations than this.
var SIMILAR_MIN = 10;
// Home's suggestions: this many of your tags, this many stations under each,
// and this many popular ones. A tag counts only when the directory has at
// least SUGGEST_MIN_STATIONS working stations under it.
var SUGGEST_TAGS = 4;
var SUGGEST_PER_TAG = 5;
var SUGGEST_POPULAR = 8;
var SUGGEST_MIN_STATIONS = 10;
var DIRECTORY_TAGS = 3000;
// Tags that say nothing about what a station plays.
var VAGUE_TAGS = [
  "music", "radio", "fm", "am", "online", "internet", "web", "live", "seen live", "favorites",
  "favourites", "favorite", "favourite", "love", "awesome", "all", "various", "various artists",
  "unknown", "other", "misc", "hits", "top", "top 40", "mix", "variety", "station", "stations"
];
// The host draws a `dialog` node from this version on; before it (and on Vibo
// Mobile, which counts its own versions) the same fields sit in the view.
var DIALOG_SINCE = "1.0.128-beta.5";
// Your own words on a favorite, and the name you give it, at most this long.
var MAX_NOTE = 500;
var MAX_NAME = 120;
// The gap a moved favorite's `rank` leaves to its neighbour at either end.
var RANK_STEP = 1024;
// Listening stats: how often the playing station is looked at, the longest
// gap one tick may count (a sleeping machine doesn't listen), how long a
// listen must last to count as one, the pause after which the next tick
// starts a new listen, how often the totals are saved, and how many months
// of per-month minutes are kept.
var LISTEN_TICK_MS = 15000;
var LISTEN_MAX_STEP_MS = 2 * LISTEN_TICK_MS;
var LISTEN_MIN_SECS = 120;
var LISTEN_GAP_MS = 30 * 60 * 1000;
var LISTEN_SAVE_MS = 60000;
var LISTEN_MONTHS = 13;
var TOP_SHOWN = 5;

// Radio Browser's most used tags are a mix of genres, countries and regions
// ("south-america", "usa"), so the genre list is chosen by hand.
var GENRES = [
  "ambient", "blues", "chillout", "christmas", "classical", "classic rock", "country", "dance",
  "disco", "drum and bass", "electronic", "folk", "funk", "hip hop", "house", "indie", "jazz",
  "latin", "lounge", "metal", "news", "oldies", "pop", "punk", "reggae", "rock", "soul",
  "sports", "talk", "techno", "trance", "world music", "80s", "90s"
];

// The Viboplr Radio API (github.com/outcast1000/viboplr-radio-api) watches
// what stations play: now playing for any station by its Radio Browser uuid,
// and a week of history for the most played ones. Everything it gives is extra:
// when it can't be reached, the rows just say nothing about what's on air.
var RADIO_API = "https://radio.viboplr.com";
var RADIO_TIMEOUT_MS = 8000;
// "On air" is asked for in batches of 100 (the API's most), from its cache
// only, so it never starts a check of a stream. A station is asked again
// after ON_AIR_EVERY_MS, and only while the plugin was used in the last
// ON_AIR_IDLE_MS: an app left in the tray asks for nothing.
var ON_AIR_BATCH = 100;
var ON_AIR_MAX = 300;
var ON_AIR_EVERY_MS = 2 * 60 * 1000;
var ON_AIR_IDLE_MS = 15 * 60 * 1000;
// A title last confirmed longer ago than this isn't said to be on air: the
// API's slowest scheduled check is every 10 minutes.
var ON_AIR_FRESH_MS = 20 * 60 * 1000;
var SONG_SEARCH_LIMIT = 100;
// A station's playlist (what it played), a page at a time; the API keeps 7
// days of it for the stations it follows.
var PLAYLIST_PAGE = 50;
// A playlist made from what stations played: the last MADE_SONGS songs of at
// most MADE_STATIONS stations, one request each. More rows than songs are asked
// for, so a slogan recorded as a song shows that it repeats, and takes no
// song's place.
var MADE_STATIONS = 10;
var MADE_SONGS = 30;
var MADE_ROWS = 50;
var MADE_AT_ONCE = 5;
// What a station's history gave is used again this long, so switching between
// Favorites and Most listened doesn't ask twice.
var READING_MS = 5 * 60 * 1000;
// After a "too many requests" nothing more is asked for this long: the radio
// service blocks an address that keeps asking.
var BUSY_MS = 60 * 1000;
// A station the service keeps no history for is passed over this long.
var UNFOLLOWED_MS = 24 * 60 * 60 * 1000;
// What makes a "song" a slogan (see dropSlogans).
var SLOGAN_MIN_PLAYS = 2;
var SLOGAN_MAX_TITLES = 3;
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var SONG_SEARCH_SHOWN = 40;

// The On air tab: everything the radio service's watched stations are playing
// (`/json/onair`, cached there for a minute), shown a page at a time. Typing a
// song or an artist also asks the service which stations play it now or played
// it this week, once typing pauses; both are one list.
var AIR_REFRESH_MS = 60 * 1000;
var AIR_PAGE = 100;
var AIR_FOUND_DELAY_MS = 600;
// Which of a song search's stations the On air list shows.
var AIR_SHOWS = ["both", "now", "earlier"];
var AIR_SORTS = [
  { value: "recent", label: "Song just started" },
  { value: "popular", label: "Most played stations" },
  { value: "name", label: "Station name" }
];

// Discover's Quality menu: the least bitrate, as the directory takes it.
var QUALITIES = [
  { value: "", label: "Any quality" },
  { value: "128", label: "128 kbps or more" },
  { value: "192", label: "192 kbps or more" },
  { value: "320", label: "320 kbps or more" }
];
// Languages whose name is inside another's: "malay" is in "malayalam" and
// "pali" in "nepali", so these two are asked for exactly.
var EXACT_LANGUAGES = ["malay", "pali"];
// Languages with a name as short as a code; any other three letters are a code.
var SHORT_LANGUAGES = ["ewe", "lao", "twi"];

var ORDERS = [
  { value: "clickcount", label: "Most played" },
  { value: "clicktrend", label: "Trending" },
  { value: "votes", label: "Most voted" },
  { value: "bitrate", label: "Highest bitrate" },
  { value: "name", label: "Name" }
];

// ---------------------------------------------------------------------------
// Pure helpers (exported at the bottom with a `_` prefix for the tests)
// ---------------------------------------------------------------------------

function trim(s) {
  return s === null || s === undefined ? "" : String(s).replace(/\s+/g, " ").trim();
}

function isHttp(url) {
  return /^https?:\/\/[^\s/]+/i.test(url);
}

/** The few fields kept of a Radio Browser row, or null when it can't be played. */
function toStation(row) {
  if (!row) return null;
  var url = trim(row.url_resolved) || trim(row.url);
  var name = trim(row.name);
  if (!name || !isHttp(url)) return null;
  var favicon = trim(row.favicon);
  var homepage = trim(row.homepage);
  var codec = trim(row.codec);
  return {
    id: trim(row.stationuuid) || url,
    uuid: trim(row.stationuuid) || null,
    name: name,
    url: url,
    image: isHttp(favicon) ? favicon : null,
    // The station's own website. Stable, so it is saved with favorites and
    // recents (a directory field, see DIRECTORY_FIELDS) and passed to Vibo as
    // the queue entry's page_url.
    homepage: isHttp(homepage) ? homepage : null,
    country: trim(row.country) || null,
    tags: trim(row.tags).split(",").map(trim).filter(Boolean).slice(0, 3),
    codec: codec && codec.toUpperCase() !== "UNKNOWN" ? codec : null,
    bitrate: row.bitrate > 0 ? row.bitrate : null,
    // The fields below describe the station today, so they live in memory
    // only: `kept` drops them before a station is saved, where they would go
    // stale, and `refreshSaved` fetches them again.
    listenersToday: listenersToday(row.clickcount, row.clicktrend),
    // Radio Browser tests every stream from servers in several countries;
    // `lastcheckok` is their majority verdict.
    offline: row.lastcheckok === 0,
    workedAt: Date.parse(trim(row.lastcheckoktime_iso8601)) || null
  };
}

// `match` is what a search by song found the station playing (see songMatches).
var FRESH_FIELDS = ["listenersToday", "offline", "workedAt", "match"];

/** The station as saved in favorites / recents: without what changes daily. */
function kept(station) {
  var copy = {};
  Object.keys(station).forEach(function (k) { if (FRESH_FIELDS.indexOf(k) < 0) copy[k] = station[k]; });
  return copy;
}

/** People who started a station through Radio Browser in the last 24 hours.
 *  It counts a listener once a day per station. `clickcount` covers every
 *  click the server still keeps — 48 hours on all mirrors
 *  (`clicks_timeout_seconds: 172800`) — and `clicktrend` is the last 24 hours
 *  minus the 24 before, so the last day is (count + trend) / 2. */
function listenersToday(count, trend) {
  if (!(count > 0) || typeof trend !== "number") return null;
  var n = Math.max(0, Math.min(count, Math.round((count + trend) / 2)));
  return n > 0 ? n : null;
}

/** "1 listener today", "940 listeners today", "2.1k …", "12k …". */
function formatListeners(n) {
  if (!(n > 0)) return null;
  var short = n < 1000 ? String(n)
    : n < 10000 ? (Math.floor(n / 100) / 10) + "k"
    : n < 1000000 ? Math.floor(n / 1000) + "k"
    : (Math.floor(n / 100000) / 10) + "M";
  return short + (n === 1 ? " listener today" : " listeners today");
}

/** "Offline since 14:20", "Offline since yesterday", "Offline for 5 days",
 *  or "Offline" when it never worked. */
function formatOffline(workedAt, now) {
  if (!workedAt) return "Offline";
  var d = new Date(workedAt);
  var start = function (t) { return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(); };
  var days = Math.round((start(new Date(now)) - start(d)) / 86400000);
  if (days <= 0) return "Offline since " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  if (days === 1) return "Offline since yesterday";
  return "Offline for " + days + " days";
}

/** One row per stream address: the directory holds many copies of a station. */
function dedupe(stations) {
  var seen = {};
  return stations.filter(function (s) {
    var key = "u:" + s.url.replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
    if (seen[key]) return false;
    seen[key] = true;
    return true;
  });
}

function toStations(rows) {
  return dedupe((Array.isArray(rows) ? rows : []).map(toStation).filter(Boolean));
}

function describe(station, now) {
  var quality = [station.codec, station.bitrate ? station.bitrate + " kbps" : null].filter(Boolean).join(" ");
  var parts = [
    station.offline ? formatOffline(station.workedAt, now || Date.now()) : null,
    station.country, (station.tags || []).join(", "), quality,
    station.offline ? null : formatListeners(station.listenersToday)
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Your station";
}

/** A copy of `base` with `extra`'s fields on top. */
function withFields(base, extra) {
  var copy = {};
  Object.keys(base).forEach(function (k) { copy[k] = base[k]; });
  Object.keys(extra).forEach(function (k) { copy[k] = extra[k]; });
  return copy;
}

// ---------------------------------------------------------------------------
// Listening stats (this device only, in the plugin's own storage)
//
// `stats` maps a station id to { name, url, uuid, image, secs, listens,
// firstAt, lastAt, months: { "YYYY-MM": secs } }. Time is what is counted, not
// plays: a five-second skip and a whole evening are not the same "play". A
// listen counts once it has lasted LISTEN_MIN_SECS, so flicking through
// stations counts as time but not as listens.
// ---------------------------------------------------------------------------

function monthKey(at) {
  var d = new Date(at);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1);
}

/** `stats` with every entry that is really `station` — kept under its stream
 *  address before the directory's id was known, or under its id while it was
 *  played by address — folded into `station.id`. Returns `stats` itself when
 *  there was nothing to fold. */
function foldStats(stats, station) {
  if (!stats || !station || !station.id) return stats;
  var urls = stationUrls(station);
  var same = Object.keys(stats).filter(function (key) {
    if (key === station.id) return false;
    var e = stats[key];
    return urls.indexOf(key) >= 0 || (e && urls.indexOf(e.url) >= 0) || (station.uuid && e && e.uuid === station.uuid);
  });
  if (!same.length) return stats;
  var out = withFields(stats, {});
  var into = out[station.id] ? withFields(out[station.id], {}) : { secs: 0, listens: 0, firstAt: 0, lastAt: 0, months: {} };
  var months = withFields(into.months || {}, {});
  same.forEach(function (key) {
    var e = out[key] || {};
    into.secs = (into.secs || 0) + (e.secs || 0);
    into.listens = (into.listens || 0) + (e.listens || 0);
    if (e.firstAt && (!into.firstAt || e.firstAt < into.firstAt)) into.firstAt = e.firstAt;
    if (e.lastAt && e.lastAt > (into.lastAt || 0)) into.lastAt = e.lastAt;
    Object.keys(e.months || {}).forEach(function (m) { months[m] = (months[m] || 0) + e.months[m]; });
    delete out[key];
  });
  into.months = months;
  into.name = station.name;
  into.url = station.url;
  into.uuid = station.uuid || into.uuid || null;
  into.image = station.image || into.image || null;
  out[station.id] = into;
  return out;
}

/** Fold the stats of every station kept here (favorites, recents) into its
 *  current id, and save when anything moved. */
function foldKnownStats() {
  var before = stats;
  favorites.concat(recents).forEach(function (st) { stats = foldStats(stats, st); });
  if (stats !== before) saveStats(false);
}

/** `stats` with `secs` more of `station` at time `at`; `countListen` adds one
 *  listen. Returns a new object; months past LISTEN_MONTHS are dropped. */
function addListening(stats, station, secs, at, countListen) {
  var out = withFields(foldStats(stats || {}, station), {});
  var was = out[station.id] || { secs: 0, listens: 0, firstAt: at, months: {} };
  var months = withFields(was.months || {}, {});
  var month = monthKey(at);
  months[month] = (months[month] || 0) + secs;
  var keep = Object.keys(months).sort().slice(-LISTEN_MONTHS);
  var trimmed = {};
  keep.forEach(function (m) { trimmed[m] = months[m]; });
  out[station.id] = {
    name: station.name, url: station.url, uuid: station.uuid || null, image: station.image || null,
    homepage: station.homepage || null,
    secs: (was.secs || 0) + secs,
    listens: (was.listens || 0) + (countListen ? 1 : 0),
    firstAt: was.firstAt || at, lastAt: at, months: trimmed
  };
  return out;
}

/** Seconds listened to a station: all time, or in `month` ("YYYY-MM"). */
function listenedSecs(entry, month) {
  if (!entry) return 0;
  return month ? (entry.months && entry.months[month]) || 0 : entry.secs || 0;
}

/** Station ids by time listened, most first, leaving out under a minute. */
function topListened(stats, month, max) {
  return Object.keys(stats || {})
    .filter(function (id) { return listenedSecs(stats[id], month) >= 60; })
    .sort(function (a, b) { return listenedSecs(stats[b], month) - listenedSecs(stats[a], month) || (a < b ? -1 : 1); })
    .slice(0, max || Infinity);
}

/** "45 min", "2.5 h", "12 h", "130 h". */
function formatListened(secs) {
  var min = Math.floor((secs || 0) / 60);
  if (min < 60) return min + " min";
  var h = min / 60;
  return (h < 10 ? Math.round(h * 10) / 10 : Math.round(h)) + " h";
}

/** A copy of `base` without the fields named. */
function without(base, keys) {
  var copy = {};
  Object.keys(base).forEach(function (k) { if (keys.indexOf(k) < 0) copy[k] = base[k]; });
  return copy;
}

// ---------------------------------------------------------------------------
// Your order and your notes
//
// A favorite's place is its `rank` once you have moved it, else when you
// starred it (`addedAt`), so a new favorite goes last and favorites nobody
// moved keep the order they always had. Moving one writes only that one: its
// rank goes halfway between its new neighbours'. Only when no number is left
// between them is the whole list numbered again. Each favorite is one saved
// item, so this is what keeps a move from rewriting every item on every device.
// ---------------------------------------------------------------------------

function favoritePos(station) {
  return typeof station.rank === "number" && isFinite(station.rank) ? station.rank : (station.addedAt || 0);
}

/** Favorites in your order; ties (two devices starring at once) by name. */
function sortFavorites(list) {
  return list.slice().sort(function (a, b) {
    return favoritePos(a) - favoritePos(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  });
}

/** `list` (in order) with the station at `from` moved to `to`: the new order
 *  and the stations whose rank changed, which are the ones to save. */
function placeAt(list, from, to) {
  var order = list.slice();
  if (from < 0 || from >= order.length) return { order: order, changed: [] };
  to = Math.max(0, Math.min(order.length - 1, to));
  if (from === to) return { order: order, changed: [] };
  var moved = order.splice(from, 1)[0];
  order.splice(to, 0, moved);
  var prev = order[to - 1];
  var next = order[to + 1];
  var rank = prev && next ? (favoritePos(prev) + favoritePos(next)) / 2
    : prev ? favoritePos(prev) + RANK_STEP
    : favoritePos(next) - RANK_STEP;
  if ((!prev || rank > favoritePos(prev)) && (!next || rank < favoritePos(next))) {
    order[to] = withFields(moved, { rank: rank });
    return { order: order, changed: [order[to]] };
  }
  var changed = [];
  order = order.map(function (s, i) {
    if (s.rank === (i + 1) * RANK_STEP) return s;
    var renumbered = withFields(s, { rank: (i + 1) * RANK_STEP });
    changed.push(renumbered);
    return renumbered;
  });
  return { order: order, changed: changed };
}

/** A note as kept: its lines trimmed, at most one empty line in a row, at
 *  most MAX_NOTE characters. Empty means no note. */
function cleanNote(text) {
  var lines = String(text === null || text === undefined ? "" : text).replace(/\r\n?/g, "\n").split("\n")
    .map(function (l) { return l.replace(/[ \t\f\v\u00a0]+/g, " ").trim(); });
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_NOTE).trim();
}

/** A note on one line, for a subtitle. */
function noteLine(note) {
  return note ? note.replace(/\s*\n+\s*/g, " \u2014 ") : "";
}

function toTrack(station) {
  return {
    path: station.url,
    title: station.name,
    artist_name: null,
    album_title: null,
    duration_secs: null,
    image_url: station.image,
    kind: "audio",
    is_live: true,
    // The station's website: Vibo (≥ the release with vibo#181) offers it in
    // its player and queue menus and when the stream fails to play. Older
    // versions ignore it.
    page_url: station.homepage || null
  };
}

function searchPath(filters, offset, limit) {
  var q = [
    "limit=" + limit,
    "offset=" + (offset || 0),
    "hidebroken=true",
    "order=" + encodeURIComponent(filters.order || "clickcount"),
    "reverse=" + (filters.order === "name" ? "false" : "true")
  ];
  if (filters.similar) {
    // Every tag in the list has to match.
    q.push("tagList=" + encodeURIComponent(filters.similar.tags.join(",")));
  } else {
    if (filters.query) q.push("name=" + encodeURIComponent(filters.query));
    if (filters.genre) q.push("tag=" + encodeURIComponent(filters.genre));
  }
  if (filters.country) q.push("countrycode=" + encodeURIComponent(filters.country));
  // Exact, or "Virginia" also finds West Virginia; case and accents don't matter.
  if (filters.region) q.push("state=" + encodeURIComponent(filters.region), "stateExact=true");
  // Loose on purpose: "english" also finds "american english".
  if (filters.language) q.push("language=" + encodeURIComponent(filters.language));
  if (EXACT_LANGUAGES.indexOf(filters.language) >= 0) q.push("languageExact=true");
  if (filters.minBitrate) q.push("bitrateMin=" + encodeURIComponent(filters.minBitrate));
  return "/json/stations/search?" + q.join("&");
}

function capitalized(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function byLabel(a, b) {
  return a.label.localeCompare(b.label);
}

/** The directory's languages as menu options. People type them in ("español
 *  mexico"), so only the ones it knows a language code for. */
function languageOptions(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(function (l) { return l && l.iso_639 && trim(l.name); })
    .map(function (l) { return { value: trim(l.name), label: capitalized(trim(l.name)) }; })
    .sort(byLabel);
}

/** A country's regions as menu options, small ones too: Cork has one station.
 *  The value is the name as listed: the
 *  directory only finds its own spelling ("Bayern", not "Bavaria"). */
function regionOptions(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(function (r) { return r && trim(r.name); })
    .map(function (r) { return { value: String(r.name), label: trim(r.name) }; })
    .sort(byLabel);
}

/** A .pls / .m3u is a list of addresses, not audio. (.m3u8 is a stream.) */
function isPlaylistUrl(url) {
  return /\.(pls|m3u)$/i.test(url.split(/[?#]/)[0]);
}

/** The first stream address in a .pls or .m3u file. */
function firstStreamUrl(text) {
  var lines = String(text || "").split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim().replace(/^File\d+\s*=\s*/i, "");
    if (isHttp(line)) return line;
  }
  return null;
}

/** Every stream a .pls or .m3u file names: [{ url, name }] in file order. */
function playlistEntries(text) {
  var titles = {};
  var out = [];
  var name = null;
  String(text || "").split(/\r?\n/).forEach(function (raw) {
    var line = raw.trim();
    var title = /^Title(\d+)\s*=\s*(.*)$/i.exec(line);
    if (title) { titles[title[1]] = title[2]; return; }
    // The name follows the first comma that isn't inside a quoted attribute.
    var inf = /^#EXTINF:(?:"[^"]*"|[^",])*,(.*)$/i.exec(line);
    if (inf) { name = trim(inf[1]) || null; return; }
    var file = /^File(\d+)\s*=\s*(.*)$/i.exec(line);
    var url = file ? file[2] : line;
    if (!isHttp(url)) return;
    out.push({ url: url, name: name, n: file ? file[1] : null });
    name = null;
  });
  return out.map(function (e) { return { url: e.url, name: trim(e.n && titles[e.n]) || e.name }; });
}

/** A name without a mirror's marking: "(#2 - 41/500) Groove" and "Groove (#1)"
 *  are both "Groove". */
function withoutMirrorMark(name) {
  return trim(name).replace(/\(#\d+[^)]*\)/g, " ").replace(/\s+/g, " ").replace(/\s+:/g, ":").trim();
}

/** The different stations among a file's entries: differently named ones. The
 *  same name again, or no name beside named ones, is a mirror; with no names
 *  at all, every entry is a mirror of the first. */
function differentStations(entries) {
  var named = [];
  var seen = {};
  entries.forEach(function (e) {
    var name = withoutMirrorMark(e.name);
    var key = "n:" + name.toLowerCase();
    if (!name || seen[key]) return;
    seen[key] = true;
    named.push({ url: e.url, name: name });
  });
  return named.length ? named : entries.slice(0, 1);
}

function hostName(url) {
  var m = /^https?:\/\/([^/:?#]+)/i.exec(url);
  return m ? m[1].replace(/^www\./i, "") : url;
}

/** The heard list with one more song. The song a station is still on (a
 *  reconnect, a restart) is not a second one. */
function addHeard(list, entry) {
  var last = list[0];
  if (last && last.title === entry.title && last.artist === entry.artist && last.station === entry.station) return list;
  // The time is also the row's id: two songs never share one.
  var at = last && last.at >= entry.at ? last.at + 1 : entry.at;
  return [withFields(entry, { at: at })].concat(list).slice(0, MAX_HEARD);
}

/** When a song was heard: Vibo Mobile hands over the songs of a screen-off
 *  hour together, each with its own time in `at`. */
function heardAt(change, now) {
  return typeof change.at === "number" && change.at > 0 && change.at <= now ? change.at : now;
}

function pad(n) {
  return n < 10 ? "0" + n : String(n);
}

function formatWhen(at, now) {
  var d = new Date(at);
  var time = pad(d.getHours()) + ":" + pad(d.getMinutes());
  var start = function (t) { return new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime(); };
  var days = Math.round((start(new Date(now)) - start(d)) / 86400000);
  if (days === 0) return time;
  if (days === 1) return "Yesterday " + time;
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + time;
}

/** -1, 0 or 1. "1.0.128-beta.5" < "1.0.128"; a missing part is 0. */
function compareVersions(a, b) {
  var parse = function (v) {
    var m = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?/.exec(trim(v)) || [null, "0", null];
    return { nums: m[1].split(".").map(Number), pre: m[2] ? m[2].split(".") : null };
  };
  var x = parse(a), y = parse(b);
  for (var i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    var d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0;
  for (var j = 0; j < Math.max(x.pre.length, y.pre.length); j++) {
    var p = x.pre[j], q = y.pre[j];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    var pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn && Number(p) !== Number(q)) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    if (!pn && p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/** A tag as the directory and a library can both spell it: "Hip-Hop",
 *  "hip_hop" and "hip hop" are one tag, and so are "Drum & Bass" and
 *  "drum and bass". */
function tagKey(name) {
  return trim(name).toLowerCase().replace(/&/g, " and ").replace(/[-_/]+/g, " ").replace(/\s+/g, " ").trim();
}

/** The directory's tags by `tagKey`, each the most used spelling with its
 *  station count. Vague tags and rarely used ones are left out. */
function directoryTagIndex(rows) {
  var index = {};
  (Array.isArray(rows) ? rows : []).forEach(function (r) {
    var name = trim(r && r.name);
    var count = r && r.stationcount > 0 ? r.stationcount : 0;
    var key = tagKey(name);
    if (!key || count < SUGGEST_MIN_STATIONS || VAGUE_TAGS.indexOf(key) >= 0) return;
    if (!index[key] || index[key].stations < count) index[key] = { name: name, stations: count };
  });
  return index;
}

/** What you like, as directory tags, strongest first: `{ tag, label, why }`.
 *
 *  - library tags weigh by their share of your tagged tracks (the most used
 *    one counts 1), and a tag you liked counts 1 more;
 *  - your favorite stations' tags weigh by the share of favorites carrying
 *    them, recently played ones half that.
 *
 *  A tag you disliked is never suggested. `why` says where the tag came from. */
function tasteTags(input, index, max) {
  var scores = {};
  var add = function (name, score, source, extra) {
    var key = tagKey(name);
    var hit = index[key];
    if (!hit || !(score > 0)) return;
    var s = scores[key] || (scores[key] = { key: key, tag: hit.name, score: 0, library: 0, stations: 0 });
    s.score += score;
    if (source === "library") s.library = Math.max(s.library, extra || 0);
    else s.stations += 1;
  };
  var disliked = {};
  var lib = Array.isArray(input.libraryTags) ? input.libraryTags : [];
  lib.forEach(function (t) { if (t && t.liked === -1) disliked[tagKey(t.name)] = true; });
  // Measured against the most used tag that could be suggested: a vague
  // "music" on every track would otherwise make every real genre look small.
  var top = lib.reduce(function (m, t) {
    return t && t.track_count > m && index[tagKey(t.name)] && !disliked[tagKey(t.name)] ? t.track_count : m;
  }, 0);
  lib.forEach(function (t) {
    if (!t || disliked[tagKey(t.name)]) return;
    add(t.name, (top ? (t.track_count || 0) / top : 0) + (t.liked === 1 ? 1 : 0), "library", t.track_count || 0);
  });
  var stationsWeight = function (list, weight) {
    if (!list || !list.length) return;
    list.forEach(function (st) {
      (st.tags || []).forEach(function (t) {
        if (!disliked[tagKey(t)]) add(t, weight / list.length, "stations");
      });
    });
  };
  stationsWeight(input.favorites, 1);
  stationsWeight(input.recents, 0.5);
  return Object.keys(scores).map(function (k) { return scores[k]; })
    .sort(function (a, b) { return b.score - a.score || (a.key < b.key ? -1 : 1); })
    .slice(0, max)
    .map(function (s) {
      var why = s.library
        ? s.library + (s.library === 1 ? " track" : " tracks") + " in your library"
        : "Like stations you play";
      return { tag: s.tag, label: s.tag.charAt(0).toUpperCase() + s.tag.slice(1), why: why };
    });
}

/** A song from the radio API (`{ artist, title, is_song, checked_at | started_at }`)
 *  as `{ artist, title, at }`, or null for a jingle, a show name, or a title
 *  nobody confirmed for ON_AIR_FRESH_MS (when `requireFresh`). */
function apiSong(entry, now, requireFresh) {
  if (!entry || entry.is_song !== true) return null;
  var artist = trim(entry.artist), title = trim(entry.title);
  if (!artist || !title) return null;
  var at = Date.parse(trim(entry.checked_at || entry.started_at || entry.since)) || null;
  if (requireFresh && (!at || now - at > ON_AIR_FRESH_MS)) return null;
  return { artist: artist, title: title, at: at };
}

/** `/json/now`'s answer as uuid → song on air now. Stations with nothing
 *  known, or nothing that is a song, are left out. */
function onAirIndex(rows, now) {
  var index = {};
  (Array.isArray(rows) ? rows : []).forEach(function (r) {
    var uuid = trim(r && r.stationuuid);
    var song = uuid ? apiSong(r.now, now, true) : null;
    if (song) index[uuid] = song;
  });
  return index;
}

function formatSong(song) {
  return song.artist + " \u2013 " + song.title;
}

/** "just now", "12 min ago", "3 h ago", "yesterday", "4 days ago". */
function formatAgo(at, now) {
  var mins = Math.floor((now - at) / 60000);
  if (mins < 2) return "just now";
  if (mins < 60) return mins + " min ago";
  var hours = Math.floor(mins / 60);
  if (hours < 24) return hours + " h ago";
  var days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : days + " days ago";
}

/** At least two letters or digits: what the radio API needs to search. */
function songQueryOk(query) {
  // Everything but spaces and ASCII punctuation counts, which keeps "Björk"
  // and "Μάνος" (ES5 has no \p{L}).
  return trim(query).replace(/[\s!-\/:-@\[-`{-~]/g, "").length >= 2;
}

// How Vibo splits a credit into artists (its splitArtistCredit): never "and"
// or "+", which sit inside band names.
var CREDIT_SEPARATORS = /\s*(?:,|;|\/|&|\s(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s)\s*/i;

/** The first artist a credit names that is long enough to search
 *  ("Goat, MC Yallah" → "Goat", "X, Clean Bandit" → "Clean Bandit"); the
 *  whole credit when it names one, "" for none. */
function firstCreditedArtist(credit) {
  var whole = trim(credit);
  if (!whole) return "";
  var parts = whole.split(CREDIT_SEPARATORS).map(trim).filter(songQueryOk);
  return parts.length ? parts[0] : whole;
}

/** The artist a menu target names: a track's first credited artist, or an
 *  artist page's name whole (it is one artist: "AC/DC", "Earth, Wind & Fire").
 *  "" when there is none worth searching for. */
function artistOfTarget(target) {
  if (!target) return "";
  var artist = target.kind === "artist" ? trim(target.artistName || target.title) : firstCreditedArtist(target.artistName);
  return songQueryOk(artist) ? artist : "";
}

/** `kind` is "now" (on air now) or "plays" (played this week). `q` matches the
 *  artist and the title; every word has to. */
function songSearchPath(kind, query, limit) {
  return "/json/search/" + (kind === "plays" ? "plays" : "now") + "?q=" + encodeURIComponent(trim(query)) + "&limit=" + limit;
}

/** Stations by a song or artist they play, now or this week, one per station
 *  (the radio API answers both halves at once). */
function stationSearchPath(query, limit) {
  return "/json/search/stations?q=" + encodeURIComponent(trim(query)) + "&limit=" + limit;
}

/** `/json/search/stations`' answer as songMatches' rows, in its order (on air
 *  first, then the latest play first). A station on air with a match has that
 *  song as its `match`; one found in history its latest matching play, plus
 *  what it is on now (`match.now`, any song) when that is known. `plays`
 *  counts its matching plays this week. */
function stationMatches(answer, now) {
  var out = [];
  var seen = {};
  (answer && Array.isArray(answer.stations) ? answer.stations : []).forEach(function (s) {
    var uuid = trim(s && s.stationuuid);
    if (!uuid || seen[uuid]) return;
    var onAirNow = s.on_air === true;
    var current = apiSong(s.now, now, false);
    var song = onAirNow ? current : apiSong(s.last_played, now, false);
    if (!song) return;
    seen[uuid] = true;
    var match = { artist: song.artist, title: song.title, at: song.at, onAir: onAirNow, plays: s.plays > 0 ? s.plays : 0 };
    if (!onAirNow && current) match.now = current;
    out.push({ uuid: uuid, name: trim(s.name), match: match });
  });
  return out;
}

/** Up to `limit` of a song search's stations, on air first, keeping room for
 *  the ones that played it earlier (a third at least, when there are that
 *  many), so neither half crowds out the other. */
function mixMatches(stations, limit) {
  var on = stations.filter(function (s) { return s.match && s.match.onAir; });
  var off = stations.filter(function (s) { return !(s.match && s.match.onAir); });
  var keepOff = Math.min(off.length, Math.max(limit - on.length, Math.ceil(limit / 3)));
  return on.slice(0, limit - keepOff).concat(off.slice(0, keepOff));
}

/** The stations a song search found, one per station, in the order to show:
 *  the ones playing it now first, then the ones that played it most recently.
 *  Each is `{ uuid, name, match }`, `match` being the song found, whether it
 *  is on air (`onAir`), and for history how many matching plays (`plays`).
 *  Either answer may be null. */
function songMatches(nowAnswer, playsAnswer, now) {
  var out = [];
  var byUuid = {};
  var stations = nowAnswer && Array.isArray(nowAnswer.stations) ? nowAnswer.stations : [];
  stations.forEach(function (s) {
    var uuid = trim(s && s.stationuuid);
    var song = uuid && !byUuid[uuid] ? apiSong(s.now, now, false) : null;
    if (!song) return;
    byUuid[uuid] = { uuid: uuid, name: trim(s.name), match: { artist: song.artist, title: song.title, at: song.at, onAir: true, plays: 0 } };
    out.push(byUuid[uuid]);
  });
  var plays = playsAnswer && Array.isArray(playsAnswer.plays) ? playsAnswer.plays : [];
  plays.forEach(function (p) {
    var uuid = trim(p && p.stationuuid);
    var song = uuid ? apiSong(p, now, false) : null;
    if (!song) return;
    var hit = byUuid[uuid];
    if (!hit) {
      // Plays come newest first, so the first one seen is the latest.
      hit = byUuid[uuid] = { uuid: uuid, name: trim(p.name), match: { artist: song.artist, title: song.title, at: song.at, onAir: false, plays: 0 } };
      out.push(hit);
    }
    hit.match.plays += 1;
  });
  return out;
}

/** What a song search found a station playing, as its row says it. */
function describeMatch(match, now) {
  if (!match) return null;
  var week = match.plays > 1 ? " \u00b7 " + match.plays + "\u00d7 this week" : "";
  if (match.onAir) return "On air now: " + formatSong(match) + week;
  var text = "Played " + (match.at ? formatAgo(match.at, now) : "this week") + ": " + formatSong(match) + week;
  return match.now ? text + " \u00b7 now: " + formatSong(match.now) : text;
}

/** Lower case, accents dropped: "Beyoncé" and "BEYONCE" read the same. */
function foldText(s) {
  var t = trim(s).toLowerCase();
  return typeof t.normalize === "function" ? t.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : t;
}

/** The words of a filter, folded, punctuation dropped. */
function filterWords(query) {
  return foldText(query).replace(/[!-\/:-@\[-`{-~]/g, " ").split(" ").filter(Boolean);
}

// ---------------------------------------------------------------------------
// Playlists from what stations played
// ---------------------------------------------------------------------------

/** One song under any case, accents and spacing. */
function songKey(song) {
  return (foldText(song.artist) + "\n" + foldText(song.title)).replace(/[^\S\n]+/g, " ");
}

/** Whether a song's artist is the station itself: its name, or the start of it
 *  ("Virgin Radio" on Virgin Radio Italy). */
function isStationName(artist, names) {
  var a = filterWords(artist).join(" ");
  return !!a && names.some(function (name) {
    var n = filterWords(name).join(" ");
    return (n + " ").indexOf(a + " ") === 0 || n.replace(/ /g, "") === a.replace(/ /g, "");
  });
}

/** `plays` without the station's own slogans ("Virgin Radio \u2013 Style Rock"),
 *  which some stations send between songs. A slogan has the station as its
 *  artist, comes round again, and is one of a few. All three are needed:
 *  "Kumar Sanu Radio" plays Kumar Sanu's many songs again and again, and
 *  "Heart 80s" plays a song by Heart once. */
function dropSlogans(plays, names) {
  // Punctuation aside: "*** BR24" and "BR24" are one.
  var words = function (s) { return filterWords(s).join(" "); };
  var key = function (p) { return words(p.artist) + "\n" + words(p.title); };
  var titles = {};
  plays.forEach(function (p) {
    if (!isStationName(p.artist, names)) return;
    var artist = words(p.artist);
    var counts = titles[artist] = titles[artist] || {};
    counts[key(p)] = (counts[key(p)] || 0) + 1;
  });
  var slogans = {};
  Object.keys(titles).forEach(function (artist) {
    var keys = Object.keys(titles[artist]);
    if (keys.length > SLOGAN_MAX_TITLES) return;
    keys.forEach(function (k) { if (titles[artist][k] >= SLOGAN_MIN_PLAYS) slogans[k] = true; });
  });
  return {
    songs: plays.filter(function (p) { return !slogans[key(p)]; }),
    slogans: Object.keys(slogans).length
  };
}

/** Stations' songs (each list newest first) as one list: a song from each
 *  station in turn, and no song twice. */
function mixSongs(lists) {
  var out = [];
  var seen = {};
  var at = lists.map(function () { return 0; });
  var added = true;
  while (added) {
    added = false;
    lists.forEach(function (list, i) {
      // A song another station gave already doesn't cost this one its turn.
      while (at[i] < list.length && seen[songKey(list[at[i]])]) at[i]++;
      if (at[i] >= list.length) return;
      seen[songKey(list[at[i]])] = true;
      out.push(list[at[i]++]);
      added = true;
    });
  }
  return out;
}

/** The stations a playlist is made from: the first MADE_STATIONS the directory
 *  lists. `unlisted` are the ones passed over on the way (added by address, so
 *  the radio service can't know them) and `silent` the ones `isSilent` says have
 *  no history; `more` says others were left. */
function pickStations(list, isSilent) {
  var picked = [], unlisted = [], silent = [], seen = {}, more = false;
  list.forEach(function (s) {
    if (s.uuid && seen[s.uuid]) return;
    if (picked.length >= MADE_STATIONS) { more = more || !!s.uuid; return; }
    if (!s.uuid) { unlisted.push(s); return; }
    seen[s.uuid] = true;
    (isSilent && isSilent(s) ? silent : picked).push(s);
  });
  return { picked: picked, unlisted: unlisted, silent: silent, more: more };
}

/** "Jazz FM, Rock FM and 3 more". */
function nameList(stations) {
  var names = stations.slice(0, MADE_STATIONS).map(function (s) { return s.name; });
  var rest = stations.length - names.length;
  return names.join(", ") + (rest ? " and " + rest + " more" : "");
}

/** `/json/onair`'s answer as rows `{ station, song, rank, keys }`, in the
 *  answer's order (the song that started last first). `keys` are all the
 *  station's tags by `tagKey`, for the genre filter; `song.since` is when the
 *  song started. Rows that can't be played or aren't a song are left out. */
function airEntries(answer, now) {
  var rows = answer && Array.isArray(answer.stations) ? answer.stations : [];
  var out = [];
  var seen = {};
  rows.forEach(function (r) {
    var station = toStation(r);
    var song = station && station.uuid && !seen[station.uuid] ? apiSong(r.now, now, true) : null;
    if (!song) return;
    seen[station.uuid] = true;
    station.countryCode = trim(r.countrycode).toUpperCase() || null;
    song.since = Date.parse(trim(r.now.since)) || song.at;
    out.push({
      station: station,
      song: song,
      rank: r.top_rank > 0 ? r.top_rank : null,
      keys: trim(r.tags).split(",").map(tagKey).filter(Boolean)
    });
  });
  return out;
}

/** Whether a row's tags include `genre`, or a tag naming a kind of it
 *  ("rock" takes "classic rock"). */
function airHasGenre(entry, genre) {
  var g = tagKey(genre);
  return !g || entry.keys.some(function (k) { return k === g || (" " + k + " ").indexOf(" " + g + " ") >= 0; });
}

/** On air rows matching every word of `query` (in the artist, the title or the
 *  station's name) and `genre`, in `sort` order. */
function filterAir(rows, query, genre, sort) {
  var words = filterWords(query);
  var hit = rows.filter(function (e) {
    if (!airHasGenre(e, genre)) return false;
    if (!words.length) return true;
    var text = foldText(e.song.artist + " " + e.song.title + " " + e.station.name);
    return words.every(function (w) { return text.indexOf(w) >= 0; });
  });
  if (sort === "popular") {
    hit = hit.slice().sort(function (a, b) { return (a.rank || 1e9) - (b.rank || 1e9); });
  } else if (sort === "name") {
    hit = hit.slice().sort(function (a, b) {
      var x = foldText(a.station.name), y = foldText(b.station.name);
      return x < y ? -1 : x > y ? 1 : 0;
    });
  }
  return hit;
}

/** The genres among the rows, with how many rows have each: `[{ value, label }]`,
 *  for the genre menu. */
function airGenres(rows) {
  return GENRES.map(function (g) {
    var n = rows.filter(function (e) { return airHasGenre(e, g); }).length;
    return n ? { value: g, label: g.charAt(0).toUpperCase() + g.slice(1) + " (" + n + ")" } : null;
  }).filter(Boolean);
}

/** Whether a station's tags include `genre` (see airHasGenre). */
function stationHasGenre(station, genre) {
  return airHasGenre({ keys: (station.tags || []).map(tagKey).filter(Boolean) }, genre);
}

/** A song search's list for the On air tab, each station once: `now`, the
 *  ones on air — the filtered watched stations (`hits`, airEntries rows) first,
 *  with the search's count of their plays when it found them on air too, then
 *  others the search found on air — and `earlier`, the ones that played it
 *  this week and aren't on air with it, latest first. `found` are
 *  stationsPlaying's stations; `genre` narrows them as it narrowed the hits. */
function airSearchList(hits, found, genre) {
  var byUuid = {};
  found.forEach(function (s) { if (s.uuid) byUuid[s.uuid] = s; });
  var listed = {};
  var now = hits.map(function (e) {
    listed[e.station.uuid] = true;
    var f = byUuid[e.station.uuid];
    var plays = f && f.match.onAir ? f.match.plays : 0;
    return withFields(e.station, { match: { artist: e.song.artist, title: e.song.title, at: e.song.since, onAir: true, plays: plays } });
  });
  var earlier = [];
  found.forEach(function (s) {
    if (!s.uuid || listed[s.uuid] || !stationHasGenre(s, genre)) return;
    listed[s.uuid] = true;
    (s.match.onAir ? now : earlier).push(s);
  });
  return { now: now, earlier: earlier };
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

var api = null;
var unsubs = [];
var server = DEFAULT_SERVER;
var favorites = [];
var recents = [];
// What the last searches from outside the view answered (Home, Cmd/Ctrl+K), so
// the host can ask to play one of them.
var offered = [];
var heard = [];
var countries = [];
var languages = [];
// The regions of one country: used only while that country is the one picked.
var regions = { country: "", list: [] };
var tab = "stations";
// `similar` ({ id, name, tags }) replaces name and genre with "stations like
// this one" until the user searches or picks a genre.
var filters = { query: "", country: "", region: "", language: "", minBitrate: "", genre: "", order: "clickcount", similar: null };
var refreshedAt = 0;
// `seq` outdates answers to a search the user has already changed.
var results = { stations: [], offset: 0, more: false, loading: false, error: null, started: false, seq: 0 };
var form = { open: false, name: "", url: "", busy: false, error: null };
// Home's Favorites in Arrange mode: their rows offer moves instead of actions.
var arranging = false;
// How Home lists the favorites: "yours" (the order you set) or "listened"
// (most listened first). Saved; the Home shelf always keeps your order.
var favOrder = "yours";
// Listening stats (see addListening), whether they changed since the last
// save and when that was, the listen in progress, the tick timer, whether the
// Most listened section shows this month or all time, and its Clear prompt.
var stats = {};
var statsDirty = false;
var statsSavedAt = 0;
var listen = { id: null, at: 0, lastAt: 0, session: 0, counted: false };
var listenTimer = null;
var topMonthOnly = true;
var confirmClearStats = false;
// The favorite whose name and note are being edited: { id, name, note }, or null.
var edit = null;
// Home's suggestions. `groups` are `{ tag, label, why, stations }`; the
// stations are kept whole and favorites are left out when drawn, so starring
// one moves it up into Favorites without asking the directory again.
var suggest = { at: 0, loading: false, error: null, groups: [], popular: [], popularLabel: "", seq: 0 };
var tagIndex = null;
// What Vibo's "Suggested Radios" shelf shows: the last suggestions, saved,
// so the shelf has an answer at once after a restart.
var shelfPicks = [];
// The shelf's fetch should answer within the host's 5s budget.
var SHELF_WAIT_MS = 4000;
// …of which "on air" may take this much.
var SHELF_ON_AIR_WAIT_MS = 1500;
var confirmClear = false;
// The station Vibo is playing (a queue entry with `is_live`), or null. Shown
// at the top of Home so it can be starred without hunting for it.
var playing = null;
// Vibo's track menus: a station (queue row, player bar) gets Add / Remove
// from favorites. Two items, filtered by stream address, because the host
// builds a menu without asking the plugin anything.
var MENU_ADD = "menu-favorite";
var MENU_REMOVE = "menu-unfavorite";
var MENU_EDIT = "menu-edit-favorite";
// Old addresses kept per station after the directory moved it.
var MAX_FORMER_URLS = 3;
// What stations are playing, from the radio API: uuid → { artist, title, at }.
// `onAirAsked` is when each uuid was last asked for, so a station that just
// came into view is asked at once and the rest every ON_AIR_EVERY_MS.
var onAir = {};
var onAirAsked = {};
var pendingOnAir = null;
var onAirTimer = null;
var usedAt = 0;
// The playing station's own word on what it plays (its stream titles), which
// is newer than anything the API knows: { url, song }.
var streamNow = null;
// The radio service's verdicts on stream titles (`/json/classify`), by station
// and title: { song, at }. `titleChain` takes titles one at a time.
var titleVerdicts = {};
var VERDICT_TTL_MS = 10 * 60 * 1000;
var MAX_VERDICTS = 200;
var titleChain = Promise.resolve();
// Titles queued and not yet taken, and the session they belong to (a
// deactivate drops what is still queued).
var titlesWaiting = 0;
var titleGen = 0;
// When the radio service may be asked about titles again (after a refusal or
// an outage), and when each station's title was last asked about.
var classifyPausedUntil = 0;
var classifyAskedAt = {};
var CLASSIFY_PAUSE_MS = 60 * 1000;
var CLASSIFY_PAUSE_MISSING_MS = 30 * 60 * 1000;
var CLASSIFY_GAP_MS = 15 * 1000;
// The station whose playlist is open, drawn over the tab it was opened from
// (any tab closes it). `before` is where the next page starts; `followed` is
// false for a station the radio service keeps no history for, which then
// shows only what is on air (`now`).
var playlist = { station: null, plays: [], more: false, before: null, loading: false, error: null, followed: true, now: null, seq: 0 };
var MENU_PLAYLIST = "menu-playlist";
// Vibo's track and artist menus: "Radios playing this artist", declared in
// manifest.json (the label can't name the artist: a menu is built without
// asking the plugin).
var MENU_ARTIST = "radios-playing-artist";
// The Create playlist page, drawn over whatever opened it. `source` is
// "favorites", "month", "all" (most listened) or "station" (`station`);
// `readings` holds what each station's history gave, by directory id, so
// trying again asks only the ones that failed. `name` is what the user typed,
// null while it is the suggested one.
function closedMaker(seq) {
  return {
    open: false, source: "favorites", station: null, stations: [], unlisted: [], silent: [], more: false,
    readings: {}, songs: [], failed: [], loading: false, error: null,
    name: null, saving: false, status: null, statusVariant: "default", seq: seq
  };
}
var maker = closedMaker(0);
// When the radio service said it keeps no history for a station, by directory
// id (see isUnfollowed), and what the others gave lately: { at, reading }.
var unfollowed = {};
var recentReadings = {};
var busyUntil = 0;
// The directory's names of your stations, by directory id: a station you
// renamed still sends its slogans under its own name.
var listedNames = {};
// Vibo's "Radio Playlists" shelf (see playlistCards).
var PLAYLISTS_SHELF = "playlists";
// The On air tab. `rows` come from airEntries; `query` filters them as it is
// typed, and for a song or an artist also asks which stations play it now or
// played it this week (`found`, at most every AIR_FOUND_DELAY_MS); `show`
// picks "both", "now" or "earlier" of that list. `inputKey` changes when the plugin sets the query
// itself (Discover's "Find stations playing …"), so the box shows it.
var air = {
  rows: [], at: 0, loading: false, error: null, seq: 0,
  query: "", genre: "", sort: "recent", shown: AIR_PAGE, inputKey: 0, show: "both",
  found: { query: "", stations: [], loading: false, error: null, seq: 0 }, foundTimer: null
};

function save(key, value) {
  api.storage.set(key, value).catch(function (e) { console.error("Failed to save " + key + ":", e); });
}

// ---------------------------------------------------------------------------
// Radio Browser
// ---------------------------------------------------------------------------

async function request(url) {
  var res = await api.network.fetch(url, { headers: { "User-Agent": USER_AGENT }, timeoutMs: TIMEOUT_MS });
  if (res.status < 200 || res.status >= 300) throw new Error("The station directory answered " + res.status);
  return res.json();
}

/** Ask the directory, moving to another of its servers when one is down. */
async function directory(path) {
  try {
    return await request("https://" + server + path);
  } catch (first) {
    console.error("Radio Browser server " + server + " failed:", first);
    var names = [];
    try {
      (await request(SERVER_LIST_URL)).forEach(function (s) {
        var name = trim(s && s.name).toLowerCase();
        if (/^[a-z0-9-]+\.api\.radio-browser\.info$/.test(name) && name !== server && names.indexOf(name) < 0) names.push(name);
      });
    } catch (e) {
      console.error("Couldn't list the Radio Browser servers:", e);
    }
    for (var i = 0; i < names.length; i++) {
      try {
        var answer = await request("https://" + names[i] + path);
        server = names[i];
        return answer;
      } catch (e2) {
        console.error("Radio Browser server " + names[i] + " failed:", e2);
      }
    }
    throw first;
  }
}

/** `widened`: "More like this" found little and asks again with one tag. Any
 *  other new search starts from all its tags: the filters may have changed. */
async function search(append, widened) {
  if (filters.similar && !append && !widened) filters.similar.tags = filters.similar.allTags;
  var seq = ++results.seq;
  var offset = append ? results.offset : 0;
  results.loading = true;
  results.started = true;
  results.error = null;
  if (!append) results.stations = [];
  render();
  try {
    var rows = await directory(searchPath(filters, offset, PAGE));
    if (seq !== results.seq) return;
    var like = filters.similar;
    if (like && !append && like.tags.length > 1 && (Array.isArray(rows) ? rows.length : 0) < SIMILAR_MIN) {
      like.tags = like.tags.slice(0, 1);
      return search(false, true);
    }
    var found = toStations(rows);
    if (like) found = found.filter(function (s) { return s.id !== like.id; });
    results.stations = append ? dedupe(results.stations.concat(found)) : found;
    results.offset = offset + PAGE;
    results.more = Array.isArray(rows) && rows.length === PAGE;
  } catch (e) {
    if (seq !== results.seq) return;
    console.error("Station search failed:", e);
    results.error = "Couldn't reach the station directory. Check your connection and try again.";
  }
  results.loading = false;
  render();
  refreshOnAir();
}

async function loadCountries() {
  if (countries.length) return;
  try {
    var rows = await directory("/json/countries?order=name&hidebroken=true");
    countries = (Array.isArray(rows) ? rows : [])
      .filter(function (c) { return c && c.iso_3166_1 && trim(c.name); })
      .map(function (c) { return { value: c.iso_3166_1, label: trim(c.name).replace(/^The /, "") }; })
      .sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
    render();
  } catch (e) {
    console.error("Couldn't load the country list:", e);
  }
}

async function loadLanguages() {
  if (languages.length) return;
  try {
    languages = languageOptions(await directory("/json/languages?hidebroken=true"));
    render();
  } catch (e) {
    console.error("Couldn't load the language list:", e);
  }
}

/** The picked country's regions. An answer for a country the user has left is dropped. */
async function loadRegions() {
  var country = filters.country;
  if (!country || regions.country === country) return;
  try {
    var rows = await directory("/json/states/" + encodeURIComponent(country) + "/?hidebroken=true");
    if (country !== filters.country) return;
    regions = { country: country, list: regionOptions(rows) };
    render();
  } catch (e) {
    console.error("Couldn't load the regions of " + country + ":", e);
  }
}

/** What Discover's menus offer. Each one loads, and fails, on its own. */
function loadMenus() {
  loadCountries();
  loadLanguages();
  loadRegions();
}

function setCountry(code) {
  if (code === filters.country) return;
  filters.country = code;
  filters.region = "";
  save("country", code);
  suggest.at = 0; // "Popular in …" follows the country
}

function setLanguage(name) {
  filters.language = name;
  save("language", name);
}

/** The tags of your library, or none when this host or device can't say. */
async function libraryTags() {
  if (!api.library || typeof api.library.getTags !== "function") return [];
  try {
    var rows = await api.library.getTags();
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    console.error("Couldn't read your library's tags:", e);
    return [];
  }
}

async function directoryTags() {
  if (tagIndex) return tagIndex;
  var rows = await directory("/json/tags?order=stationcount&reverse=true&hidebroken=true&limit=" + DIRECTORY_TAGS);
  tagIndex = directoryTagIndex(rows);
  return tagIndex;
}

function countryLabel(code) {
  var hit = countries.filter(function (c) { return c.value === code; })[0];
  return hit ? hit.label : code;
}

/** Home's "For you" and "Popular": stations under the tags you play most, and
 *  the directory's most played today (in your country, when Discover has
 *  one). At most once per REFRESH_MS, like the directory's own cache. */
var pendingSuggestions = null;

/** Starts loading suggestions, or hands back the load already running. */
function loadSuggestions(force) {
  if (pendingSuggestions) return pendingSuggestions;
  if (!force && suggest.at && Date.now() - suggest.at < REFRESH_MS) return Promise.resolve();
  pendingSuggestions = fetchSuggestions().then(function () { pendingSuggestions = null; }, function (e) {
    pendingSuggestions = null;
    console.error("Couldn't load suggested stations:", e);
  });
  return pendingSuggestions;
}

async function fetchSuggestions() {
  var now = Date.now();
  var seq = ++suggest.seq;
  suggest.loading = true;
  suggest.error = null;
  render();
  var country = filters.country;
  if (country) await loadCountries();
  var popularPath = "/json/stations/search?limit=" + (SUGGEST_POPULAR * 3) + "&hidebroken=true&order=clickcount&reverse=true"
    + (country ? "&countrycode=" + encodeURIComponent(country) : "");
  try {
    // Asked alongside the tags; settled into a value so a failure waits here
    // instead of surfacing as an unhandled rejection.
    var popularRows = directory(popularPath).then(function (rows) { return { rows: rows }; }, function (e) { return { error: e }; });
    var tags = [];
    try {
      tags = tasteTags({ libraryTags: await libraryTags(), favorites: favorites, recents: recents }, await directoryTags(), SUGGEST_TAGS);
    } catch (e) {
      console.error("Couldn't work out stations for you:", e);
    }
    var groups = await Promise.all(tags.map(function (t) {
      return directory("/json/stations/search?limit=" + (SUGGEST_PER_TAG * 4) + "&hidebroken=true&order=clickcount&reverse=true&tagExact=true&tag="
        + encodeURIComponent(t.tag))
        .then(function (rows) { return withFields(t, { stations: toStations(rows) }); })
        .catch(function (e) {
          console.error("Couldn't load " + t.tag + " stations:", e);
          return withFields(t, { stations: [] });
        });
    }));
    var popularAnswer = await popularRows;
    var found = groups.filter(function (g) { return g.stations.length; });
    if (popularAnswer.error && !found.length) throw popularAnswer.error;
    if (popularAnswer.error) console.error("Couldn't load popular stations:", popularAnswer.error);
    var popular = popularAnswer.error ? [] : toStations(popularAnswer.rows);
    if (seq !== suggest.seq || !api) return;
    suggest.groups = found;
    suggest.popular = popular;
    suggest.popularLabel = country ? "Popular in " + countryLabel(country) : "Popular today";
    suggest.at = now;
    shelfPicks = pickSuggestions(MAX_SHELF);
    save("suggested", shelfPicks.map(kept));
    refreshOnAir();
  } catch (e) {
    if (seq !== suggest.seq) return;
    console.error("Couldn't load suggested stations:", e);
    suggest.error = "Couldn't reach the station directory for suggestions.";
  }
  suggest.loading = false;
  render();
}

// ---------------------------------------------------------------------------
// The radio API: what stations play
// ---------------------------------------------------------------------------

/** A timer that doesn't keep a test run (Node) alive; plain in a worker. */
function later(fn, ms) {
  var t = setTimeout(fn, ms);
  if (t && typeof t.unref === "function") t.unref();
  return t;
}

async function radio(path) {
  var res = await api.network.fetch(RADIO_API + path, { headers: { "User-Agent": USER_AGENT }, timeoutMs: RADIO_TIMEOUT_MS });
  if (res.status < 200 || res.status >= 300) {
    var e = new Error("The radio service answered " + res.status);
    e.busy = res.status === 429;
    e.status = res.status;
    throw e;
  }
  return res.json();
}

function radioError(e) {
  return e && e.busy ? "The radio service is busy. Try again in a minute." : "Couldn't reach the radio service. Check your connection and try again.";
}

/** The stations whose rows may be on screen, the ones that matter most first. */
function onAirStations() {
  return favorites.concat(playing ? [playing] : [], recents, results.stations, air.found.stations, suggested(), shelfPicks, offered);
}

/** The plugin is being used: keep "on air" current for ON_AIR_IDLE_MS. */
function used() {
  usedAt = Date.now();
  if (!onAirTimer && api) scheduleOnAir();
}

function scheduleOnAir() {
  onAirTimer = later(function () {
    onAirTimer = null;
    if (!api || Date.now() - usedAt > ON_AIR_IDLE_MS) return;
    refreshOnAir();
    if (tab === "onair" && !playlist.station && !maker.open) loadAir(false);
    scheduleOnAir();
  }, ON_AIR_EVERY_MS);
}

/** Ask what the stations on screen are playing: the ones not asked for in
 *  ON_AIR_EVERY_MS, so a station that just appeared is asked at once. Never
 *  rejects; a failure leaves the rows without "On air". */
function refreshOnAir() {
  if (pendingOnAir) return pendingOnAir;
  pendingOnAir = fetchOnAir().then(function () { pendingOnAir = null; }, function (e) {
    pendingOnAir = null;
    console.error("Couldn't ask what stations are playing:", e);
  });
  return pendingOnAir;
}

/** refreshOnAir, waiting for it at most `ms`. */
function onAirWithin(ms) {
  return Promise.race([refreshOnAir(), new Promise(function (r) { later(r, ms); })]);
}

async function fetchOnAir() {
  if (!api) return;
  var now = Date.now();
  var uuids = [];
  onAirStations().forEach(function (s) {
    if (s.uuid && uuids.indexOf(s.uuid) < 0 && !(now - (onAirAsked[s.uuid] || 0) < ON_AIR_EVERY_MS)) uuids.push(s.uuid);
  });
  uuids = uuids.slice(0, ON_AIR_MAX);
  if (!uuids.length) return;
  // Marked before asking, so a failure waits ON_AIR_EVERY_MS like an answer.
  uuids.forEach(function (u) { onAirAsked[u] = now; });
  var changed = false;
  for (var i = 0; i < uuids.length; i += ON_AIR_BATCH) {
    var chunk = uuids.slice(i, i + ON_AIR_BATCH);
    var index = onAirIndex(await radio("/json/now?uuids=" + chunk.map(encodeURIComponent).join(",")), Date.now());
    if (!api) return;
    chunk.forEach(function (u) {
      var before = onAir[u], after = index[u];
      if (!before !== !after || (before && (before.artist !== after.artist || before.title !== after.title))) changed = true;
      if (after) onAir[u] = after; else delete onAir[u];
    });
  }
  // Stations not asked for in an hour have scrolled away: forget them.
  Object.keys(onAirAsked).forEach(function (u) {
    if (now - onAirAsked[u] > 60 * 60 * 1000) { delete onAirAsked[u]; delete onAir[u]; }
  });
  if (changed) render();
}

/** The song a station is playing now, or null: its own stream titles when it
 *  is the one playing, else the radio API's latest check. */
function onAirFor(station, now) {
  if (streamNow && playing && sameStation(playing)(station) && stationUrls(station).indexOf(streamNow.url) >= 0) {
    return streamNow.song;
  }
  var song = station.uuid ? onAir[station.uuid] : null;
  return song && song.at && now - song.at <= ON_AIR_FRESH_MS ? song : null;
}

/** Stations by a song or artist they play: on air now (`kind` "now"), played
 *  this week ("plays"), or both ("both", the ones on air first), as stations
 *  from the directory carrying the `match`. One request to the radio API, one
 *  to the directory. */
async function stationsPlaying(kind, query) {
  var now = Date.now();
  var matches;
  try {
    matches = stationMatches(await radio(stationSearchPath(query, SONG_SEARCH_LIMIT)), now);
  } catch (e) {
    // A radio service from before /json/search/stations: ask each half.
    if (!e || e.status !== 404) throw e;
    matches = await songMatchesByHalves(kind, query, now);
  }
  matches = matches.filter(function (m) {
    return kind === "now" ? m.match.onAir : kind === "plays" ? m.match.plays > 0 : true;
  }).slice(0, SONG_SEARCH_SHOWN);
  if (!matches.length) return [];
  // Every other list showing these stations knows what they play too.
  matches.forEach(function (m) {
    var song = m.match.onAir ? m.match : m.match.now;
    if (!song) return;
    onAir[m.uuid] = { artist: song.artist, title: song.title, at: song.at };
    onAirAsked[m.uuid] = now;
  });
  var listed = {};
  toStations(await directory("/json/stations/byuuid?uuids=" + matches.map(function (m) { return encodeURIComponent(m.uuid); }).join(",")))
    .forEach(function (s) { listed[s.uuid] = s; });
  return matches.filter(function (m) { return listed[m.uuid]; }).map(function (m) { return withFields(listed[m.uuid], { match: m.match }); });
}

/** songMatches from `/json/search/now` and `/json/search/plays`, for `kind`. */
async function songMatchesByHalves(kind, query, now) {
  var ask = function (k) {
    return radio(songSearchPath(k, query, SONG_SEARCH_LIMIT)).then(function (a) { return { answer: a }; }, function (e) { return { error: e }; });
  };
  var got = await Promise.all([kind === "plays" ? { answer: null } : ask("now"), kind === "now" ? { answer: null } : ask("plays")]);
  var failed = got.filter(function (g) { return g.error; });
  if (failed.length === got.length || (failed.length && kind !== "both")) throw failed[0].error;
  failed.forEach(function (g) { console.error("A song search half failed:", g.error); });
  return songMatches(got[0].answer, got[1].answer, now);
}

/** A page of what a station played, newest first: `{ followed, plays, more,
 *  before }`, `plays` being `{ artist, title, at }` songs, `before` where the
 *  next page starts. */
async function stationHistory(uuid, before, limit) {
  var answer = await radio("/json/stations/" + encodeURIComponent(uuid) + "/history?limit=" + limit
    + (before ? "&before=" + encodeURIComponent(before) : ""));
  var rows = answer && Array.isArray(answer.plays) ? answer.plays : [];
  return {
    followed: !(answer && answer.monitored === false),
    plays: rows.map(function (p) { return apiSong(p, 0, false); }).filter(Boolean),
    more: rows.length === limit,
    before: rows.length ? trim(rows[rows.length - 1].started_at) || null : null
  };
}

// What a station played before you tuned in, for its timeline in Vibo's player
// bar: about the last hour, ads and show names included, since each one's start
// is where the title before it ended.
var BEFORE_ROWS = 40;

/** `/history?all=true`'s rows as Vibo's `{ startedAt, song, text }`. */
function playsBefore(answer) {
  var rows = answer && Array.isArray(answer.plays) ? answer.plays : [];
  return rows.map(function (p) {
    var at = Date.parse(trim(p && p.started_at));
    var artist = trim(p && p.artist), title = trim(p && p.title), text = trim(p && p.raw);
    var song = p && p.is_song === true && artist && title ? { artistName: artist, title: title } : null;
    return at && (song || text) ? { startedAt: at, song: song, text: text || artist + " - " + title } : null;
  }).filter(Boolean);
}

/** Vibo asks what the station it just tuned in to played before
 *  (api.playback.onStationHistory). [] when nobody can say: a station of your
 *  own, one the service doesn't follow, or a service that is busy. */
async function stationPlaysBefore(asked) {
  var station = stationByUrl({ url: asked && asked.url, name: asked && asked.name });
  var now = Date.now();
  if (!station || !station.uuid || isUnfollowed(station) || now < busyUntil || now < classifyPausedUntil) return [];
  try {
    var answer = await radio("/json/stations/" + encodeURIComponent(station.uuid) + "/history?limit=" + BEFORE_ROWS + "&all=true");
    var plays = playsBefore(answer);
    if (answer && answer.monitored === false && !plays.length) unfollowed[station.uuid] = Date.now();
    return plays;
  } catch (e) {
    if (e && e.busy) busyUntil = Date.now() + BUSY_MS;
    console.error("Live Radio: couldn't load what " + station.name + " played before:", e);
    return [];
  }
}

/** What a station is on now, asking the radio service to check its stream
 *  when nobody did lately (it allows a few such checks a minute). */
async function stationNow(uuid) {
  var answer = await radio("/json/stations/" + encodeURIComponent(uuid) + "/now");
  return apiSong(answer && answer.now, Date.now(), false);
}

var pendingAir = null;

/** Loads what the watched stations are playing, unless it was loaded in the
 *  last AIR_REFRESH_MS (`force` skips that). Never rejects. */
function loadAir(force) {
  if (pendingAir) return pendingAir;
  if (!force && air.at && Date.now() - air.at < AIR_REFRESH_MS) return Promise.resolve();
  pendingAir = fetchAir().then(function () { pendingAir = null; }, function (e) {
    pendingAir = null;
    console.error("Couldn't load what stations are playing:", e);
  });
  return pendingAir;
}

async function fetchAir() {
  var seq = ++air.seq;
  air.loading = true;
  air.error = null;
  if (tab === "onair") render();
  await loadCountries();
  try {
    var answer = await radio("/json/onair");
    if (seq !== air.seq || !api) return;
    var now = Date.now();
    air.rows = airEntries(answer, now);
    air.rows.forEach(function (e) {
      if (e.station.countryCode) e.station.country = countryLabel(e.station.countryCode);
      // Every other list showing these stations knows what they play too.
      onAir[e.station.uuid] = { artist: e.song.artist, title: e.song.title, at: e.song.at };
      onAirAsked[e.station.uuid] = now;
    });
    air.at = now;
  } catch (e) {
    if (seq !== air.seq) return;
    console.error("Couldn't load what stations are playing:", e);
    air.error = radioError(e);
  }
  air.loading = false;
  render();
}

/** Opens the On air tab searching `query` (a song or an artist), with the
 *  box showing it. */
function openOnAir(query) {
  air.query = query;
  air.genre = "";
  air.shown = AIR_PAGE;
  air.inputKey++;
  openTab("onair");
  scheduleFound(0);
}

/** Asks which stations play the On air filter now or played it this week,
 *  after `delay` ms of no typing; a filter that isn't a song or an artist
 *  clears the answer. */
function scheduleFound(delay) {
  if (air.foundTimer) clearTimeout(air.foundTimer);
  air.foundTimer = null;
  var query = air.query;
  if (!songQueryOk(query)) {
    air.found = { query: "", stations: [], loading: false, error: null, seq: air.found.seq + 1 };
    return;
  }
  if (query === air.found.query && !air.found.error) return;
  air.foundTimer = later(function () { air.foundTimer = null; searchFound(query); }, delay);
}

async function searchFound(query) {
  var seq = air.found.seq + 1;
  air.found = { query: query, stations: [], loading: true, error: null, seq: seq };
  render();
  try {
    var found = await stationsPlaying("both", query);
    if (seq !== air.found.seq) return;
    air.found.stations = found;
  } catch (e) {
    if (seq !== air.found.seq) return;
    console.error("Couldn't find the stations playing " + query + ":", e);
    air.found.error = radioError(e);
  }
  air.found.loading = false;
  render();
  refreshOnAir();
}

function airStations() {
  return air.rows.map(function (e) { return e.station; });
}

function openPlaylist(station) {
  playlist = { station: station, plays: [], more: false, before: null, loading: false, error: null, followed: true, now: null, seq: playlist.seq + 1 };
  closeMaker();
  confirmClear = false;
  if (station.uuid) loadPlaylist(false); else render();
}

function closePlaylist() {
  playlist.seq++;
  playlist.station = null;
  closeMaker();
}

async function loadPlaylist(append) {
  var station = playlist.station;
  if (!station || !station.uuid || playlist.loading && append) return;
  var seq = ++playlist.seq;
  playlist.loading = true;
  playlist.error = null;
  if (!append) { playlist.plays = []; playlist.more = false; playlist.before = null; playlist.now = null; }
  render();
  try {
    var page = await stationHistory(station.uuid, append ? playlist.before : null, PLAYLIST_PAGE);
    if (seq !== playlist.seq) return;
    playlist.followed = page.followed;
    playlist.plays = append ? playlist.plays.concat(page.plays) : page.plays;
    playlist.more = page.more;
    playlist.before = page.before;
    if (!append && !page.followed) {
      try {
        var now = await stationNow(station.uuid);
        if (seq !== playlist.seq) return;
        playlist.now = now;
      } catch (e) {
        console.error("Couldn't ask what the station is playing:", e);
      }
    }
  } catch (e) {
    if (seq !== playlist.seq) return;
    console.error("Couldn't load what the station played:", e);
    playlist.error = radioError(e);
  }
  playlist.loading = false;
  render();
}

function isUnfollowed(station) {
  return Date.now() - (unfollowed[station.uuid] || 0) < UNFOLLOWED_MS;
}

/** What each station played lately, at most one request per station, a few at a
 *  time: `{ station, reading }` or `{ station, error }`, in the order given. A
 *  reading is `{ followed, songs, slogans }`. Stops once `wanted` says no.
 *  Never rejects. */
async function readStations(stations, wanted) {
  var out = [];
  var read = async function (station) {
    var recent = recentReadings[station.uuid];
    if (recent && Date.now() - recent.at < READING_MS) return { station: station, reading: recent.reading };
    if (Date.now() < busyUntil) return { station: station, error: { busy: true } };
    try {
      var page = await stationHistory(station.uuid, null, MADE_ROWS);
      // One followed until lately can still have songs.
      if (page.followed || page.plays.length) delete unfollowed[station.uuid]; else unfollowed[station.uuid] = Date.now();
      var clean = dropSlogans(page.plays, [station.name, listedNames[station.uuid]].filter(Boolean));
      var reading = { followed: page.followed, songs: mixSongs([clean.songs]).slice(0, MADE_SONGS), slogans: clean.slogans };
      recentReadings[station.uuid] = { at: Date.now(), reading: reading };
      return { station: station, reading: reading };
    } catch (e) {
      if (e && e.busy) busyUntil = Date.now() + BUSY_MS;
      console.error("Couldn't load what " + station.name + " played:", e);
      return { station: station, error: e };
    }
  };
  for (var i = 0; i < stations.length; i += MADE_AT_ONCE) {
    if (wanted && !wanted()) break;
    out = out.concat(await Promise.all(stations.slice(i, i + MADE_AT_ONCE).map(read)));
  }
  return out;
}

/** The stations a source names, in its own order. */
function sourceStations(source, station) {
  if (source === "station") return station ? [station] : [];
  if (source === "favorites") return favorites;
  return topListened(stats, source === "month" ? monthKey(Date.now()) : null).map(listenedStation).filter(Boolean);
}

function sourceName(source, station) {
  if (source === "station") return station ? station.name : "Station";
  return source === "favorites" ? "Favorite stations" : source === "month" ? "Most listened this month" : "Most listened stations";
}

/** "Favorite stations, 28 Dec". */
function suggestedName(source, station, now) {
  var d = new Date(now);
  return sourceName(source, station) + ", " + d.getDate() + " " + MONTHS[d.getMonth()];
}

function songTracks(songs) {
  return songs.map(function (s) { return { title: s.title, artist_name: s.artist, kind: "audio" }; });
}

/** Opens the page, or switches its stations. `name` is a name the user typed. */
function openMaker(source, station, name) {
  // One station is asked again; from a list, the silent ones make room.
  var chosen = pickStations(sourceStations(source, station), source === "station" ? null : isUnfollowed);
  maker = closedMaker(maker.seq + 1);
  maker.open = true;
  maker.source = source;
  maker.station = station || null;
  maker.stations = chosen.picked;
  maker.unlisted = chosen.unlisted;
  maker.silent = chosen.silent;
  maker.more = chosen.more;
  maker.name = name || null;
  return loadMaker();
}

function closeMaker() {
  maker = closedMaker(maker.seq + 1);
}

/** Reads the stations not read yet. */
async function loadMaker() {
  var made = maker;
  if (made.loading) return;
  made.loading = true;
  made.error = null;
  made.failed = [];
  render();
  var answers = await readStations(made.stations.filter(function (s) { return !made.readings[s.uuid]; }), function () { return made === maker; });
  if (made !== maker) return;
  answers.forEach(function (a) {
    if (a.reading) made.readings[a.station.uuid] = a.reading;
    else { made.failed.push(a.station); made.error = made.error && made.error.busy ? made.error : a.error; }
  });
  made.songs = mixSongs(made.stations.map(function (s) { return made.readings[s.uuid] ? made.readings[s.uuid].songs : []; }));
  made.loading = false;
  render();
}

function canSavePlaylists() {
  return !!api && !!api.playlists && typeof api.playlists.save === "function";
}

/** Saves the songs shown as a new Vibo playlist, by title and artist. The first
 *  time, Vibo asks the user to allow it. */
async function saveMade() {
  var made = maker;
  if (made.saving || made.loading || !made.songs.length || !canSavePlaylists()) return;
  var name = trim(made.name) || suggestedName(made.source, made.station, Date.now());
  var sources = made.stations.filter(function (s) { return made.readings[s.uuid] && made.readings[s.uuid].songs.length; });
  made.saving = true;
  made.status = null;
  render();
  try {
    await api.playlists.save({
      name: name,
      description: "What " + nameList(sources) + " played",
      tracks: made.songs.map(function (s) { return { title: s.title, artistName: s.artist }; })
    });
    made.status = "Saved to Playlists as \u201c" + name + "\u201d.";
    made.statusVariant = "success";
  } catch (e) {
    console.error("Couldn't save the playlist:", e);
    made.status = /^Permission denied/.test(String(e && e.message || e))
      ? "Vibo wasn't allowed to save playlists, so nothing was saved. You can still play the songs."
      : "Couldn't save the playlist. Try again.";
    made.statusVariant = "error";
  }
  made.saving = false;
  if (!api) return;
  // The page moved on while Vibo was asking or saving: say it elsewhere.
  if (made !== maker) api.ui.showNotification(made.status, { kind: made.statusVariant });
  render();
}

/** The cards of Vibo's "Radio Playlists" shelf: the mixes, then each favorite.
 *  They ship no songs, so showing the shelf asks the radio service nothing. */
function playlistCards(limit) {
  var cards = [];
  var mix = function (source, subtitle) {
    var picked = pickStations(sourceStations(source), isUnfollowed).picked;
    if (!picked.length) return;
    cards.push({
      id: source, name: sourceName(source), coverUrl: picked[0].image || undefined, tracks: [],
      subtitle: subtitle + (picked.length === 1 ? picked[0].name : picked.length + " stations")
    });
  };
  mix("favorites", "What they played lately \u00b7 ");
  mix("month", "What they played lately \u00b7 ");
  favorites.forEach(function (s) {
    if (s.uuid && !isUnfollowed(s)) cards.push({ id: "station:" + s.id, name: s.name, subtitle: "What it played lately", coverUrl: s.image || undefined, tracks: [] });
  });
  return cards.slice(0, Math.min(limit || MAX_SHELF, MAX_SHELF));
}

/** The source and station a shelf card stands for. */
function cardSource(item) {
  var id = trim(item && item.id);
  if (id.indexOf("station:") !== 0) return { source: id === "month" ? "month" : "favorites", station: null };
  return { source: "station", station: findStation(id.slice("station:".length)) };
}

/** A card's songs, for its play button. Throws, with the reason Vibo shows,
 *  when there are none. */
async function playCard(item) {
  var card = cardSource(item);
  var answers = await readStations(pickStations(sourceStations(card.source, card.station), card.source === "station" ? null : isUnfollowed).picked);
  var songs = mixSongs(answers.map(function (a) { return a.reading ? a.reading.songs : []; }));
  if (songs.length) return songTracks(songs);
  var failed = answers.filter(function (a) { return a.error; });
  var busy = failed.filter(function (a) { return a.error.busy; })[0];
  if (failed.length) throw new Error(radioError((busy || failed[0]).error));
  throw new Error("The radio service has no list of what " + (card.source === "station" ? "it" : "these stations") + " played.");
}

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

/** Every address a station is known by: its own, then the ones a directory
 *  refresh replaced (`formerUrls`), which a queue entry may still play. */
function stationUrls(station) {
  return [station.url].concat(Array.isArray(station.formerUrls) ? station.formerUrls : []).filter(Boolean);
}

function sameStation(a) {
  var urls = stationUrls(a);
  return function (b) {
    return a.id === b.id || stationUrls(b).some(function (u) { return urls.indexOf(u) >= 0; });
  };
}

function isFavorite(station) {
  return favorites.some(sameStation(station));
}

function suggested() {
  return suggest.groups.reduce(function (all, g) { return all.concat(g.stations); }, []).concat(suggest.popular);
}

function findStation(id) {
  return favorites.concat(recents, results.stations, airStations(), air.found.stations, suggested(), shelfPicks, playing ? [playing] : [], offered).filter(function (s) { return s.id === id; })[0]
    || listenedStation(id);
}

/** The station the host's own list asks to play: `url`, and `name` / `image` in
 *  case it isn't known here any more (the plugin restarted since). */
function stationByUrl(data) {
  var url = trim(data && data.url);
  if (!isHttp(url)) return null;
  return favorites.concat(recents, results.stations, airStations(), air.found.stations, suggested(), shelfPicks, offered, listenedStations()).filter(function (s) { return stationUrls(s).indexOf(url) >= 0; })[0] || {
    id: url, uuid: null, name: trim(data.name) || url, url: url, image: isHttp(trim(data.image)) ? trim(data.image) : null,
    homepage: isHttp(trim(data.homepage)) ? trim(data.homepage) : null,
    country: null, tags: [], codec: null, bitrate: null
  };
}

function play(station) {
  api.playback.playTracks([toTrack(station)], 0, { name: station.name, coverUrl: station.image, source: "live-radio" });
  notePlayed(station);
}

/** Into the recently played, and counted by the directory. */
function notePlayed(station) {
  recents = [station].concat(recents.filter(function (s) { return !sameStation(station)(s); })).slice(0, MAX_RECENT);
  save("recents", recents.map(kept));
  render();
  // Radio Browser asks players to report a play: it is what its ranking is.
  if (station.uuid) {
    directory("/json/url/" + encodeURIComponent(station.uuid)).catch(function (e) {
      console.error("Couldn't count the play:", e);
    });
  }
}

/** What a favorite has that the directory doesn't know: when you starred it,
 *  its place, your note, the name you gave it, and any field a newer version
 *  of this plugin added — so a refresh here never drops what another device
 *  wrote. Directory fields and today's numbers are not yours. */
var DIRECTORY_FIELDS = ["id", "uuid", "name", "url", "image", "homepage", "country", "tags", "codec", "bitrate", "formerUrls"];
function yours(favorite) {
  var out = {};
  Object.keys(favorite).forEach(function (k) {
    if (DIRECTORY_FIELDS.indexOf(k) < 0 && FRESH_FIELDS.indexOf(k) < 0) out[k] = favorite[k];
  });
  if (favorite.ownName) out.name = favorite.name;
  return out;
}

/** The favorite saved for this station, or null. */
function favoriteOf(station) {
  return station ? favorites.filter(sameStation(station))[0] || null : null;
}

/** Save one favorite you changed, in place. */
function updateFavorite(next) {
  favorites = sortFavorites(favorites.map(function (s) { return s.id === next.id ? next : s; }));
  storeFavorites([], [next]);
  registerMenu();
  render();
}

/** Move a favorite: "top", "up", "down", "bottom" or a place counted from 1. */
function moveFavorite(station, where) {
  var from = favorites.indexOf(favoriteOf(station));
  if (from < 0) return false;
  var to = where === "top" ? 0 : where === "up" ? from - 1 : where === "down" ? from + 1
    : where === "bottom" ? favorites.length - 1 : typeof where === "number" ? where - 1 : from;
  var placed = placeAt(favorites, from, to);
  if (!placed.changed.length) return false;
  favorites = placed.order;
  storeFavorites([], placed.changed);
  render();
  return true;
}

/** Change a favorite's name and note. An empty name gives it back the
 *  directory's (or, for a station of your own, its address's). */
function editFavorite(station, changes) {
  var s = favoriteOf(station);
  if (!s) return null;
  var next = s;
  var refetch = false;
  // The name changes only when what was typed differs from the name it had —
  // compared before the length cap, or saving just a note would shorten a long
  // directory name and make it the user's own.
  var typed = changes.name === undefined ? null : trim(changes.name);
  if (typed && typed !== s.name) {
    if (s.uuid && !s.ownName) listedNames[s.uuid] = s.name;
    next = withFields(next, { name: typed.slice(0, MAX_NAME), ownName: true });
  } else if (typed === "") {
    // Cleared: the directory's name back for a listed station (it comes with a
    // refresh), the address's for one of your own.
    if (s.uuid) {
      if (s.ownName) {
        next = without(next, ["ownName"]);
        refetch = true;
      }
    } else if (s.name !== hostName(s.url) || s.ownName) {
      next = withFields(without(next, ["ownName"]), { name: hostName(s.url) });
    }
  }
  if (changes.note !== undefined) {
    var note = cleanNote(changes.note);
    if (note !== (s.note || "")) next = note ? withFields(next, { note: note }) : without(next, ["note"]);
  }
  if (next !== s) updateFavorite(next);
  if (refetch) {
    refreshedAt = 0;
    refreshSaved();
  }
  return next;
}

/** Open "Edit name and note" for a favorite. */
function openEdit(station) {
  var s = favoriteOf(station);
  if (!s) return;
  edit = { id: s.id, name: s.name, note: s.note || "" };
  if (!hostDrawsDialogs()) {
    closePlaylist();
    tab = "stations";
  }
  render();
}

function saveEdit() {
  if (!edit) return;
  var s = favorites.filter(function (f) { return f.id === edit.id; })[0];
  var changes = { name: edit.name, note: edit.note };
  edit = null;
  if (s) editFavorite(s, changes);
  render();
}

function setFavorite(station, on) {
  var gone = favorites.filter(sameStation(station));
  favorites = favorites.filter(function (s) { return !sameStation(station)(s); });
  var added = null;
  if (on) {
    // Starring it again keeps its place, its name and its note.
    // A new one goes last, even when the last one was starred this millisecond.
    var last = favorites[favorites.length - 1];
    var stamp = Math.max(Date.now(), last ? Math.floor(favoritePos(last)) + 1 : 0);
    added = gone[0] ? withFields(station, yours(gone[0])) : withFields(station, { addedAt: stamp });
    if (!added.addedAt) added.addedAt = stamp;
    favorites = sortFavorites(favorites.concat([added]));
  } else if (!favorites.length) {
    arranging = false;
  }
  if (edit && !on && gone.some(function (s) { return s.id === edit.id; })) edit = null;
  storeFavorites(gone.filter(function (s) { return !added || s.id !== added.id; }), added ? [added] : []);
  if (added) {
    var folded = foldStats(stats, added);
    if (folded !== stats) { stats = folded; saveStats(false); }
  }
  registerMenu();
  render();
}

// ---------------------------------------------------------------------------
// Favorites on every device
//
// Where Vibo has saved items (api.saved), each favorite is one item in the
// "favorites" collection, keyed by its station id, and a sync plugin
// (Community) carries them to the user's other devices: two devices that each
// star a station keep both. Elsewhere they stay in this plugin's storage.
// ---------------------------------------------------------------------------

var SAVED_FAVORITES = "favorites";

function savedOn() {
  return !!(api && api.saved && typeof api.saved.put === "function" && typeof api.saved.list === "function");
}

/** A favorite as saved: what `kept` keeps, its keys in one order, so a station
 *  that didn't change is never written (and sent to the other devices) again. */
function savedValue(station) {
  var k = kept(station);
  var out = {};
  Object.keys(k).sort().forEach(function (key) { out[key] = k[key]; });
  return out;
}

function storeFavorites(removed, written) {
  if (!savedOn()) {
    save("favorites", favorites.map(kept));
    return;
  }
  removed.forEach(function (s) {
    api.saved.remove(SAVED_FAVORITES, s.id).catch(function (e) { console.error("Couldn't remove a favorite:", e); });
  });
  written.forEach(function (s) {
    api.saved.put(SAVED_FAVORITES, s.id, savedValue(s)).catch(function (e) { console.error("Couldn't save a favorite:", e); });
  });
}

/** The saved favorites, in your order. */
function fromSaved(items) {
  return sortFavorites((Array.isArray(items) ? items : [])
    .filter(function (i) { return i && i.value && isHttp(trim(i.value.url)) && trim(i.value.name); })
    .map(function (i) { return withFields(i.value, { id: i.key }); }));
}

async function loadSavedFavorites() {
  try {
    return fromSaved(await api.saved.list(SAVED_FAVORITES));
  } catch (e) {
    console.error("Couldn't read your favorites:", e);
    return null;
  }
}

/** Favorites kept in this plugin's storage before saved items existed, copied
 *  over once, in their order. Ones already saved (from another device) stay. */
async function moveFavoritesToSaved(have) {
  if (await load("favoritesSaved", false)) return have;
  var old = await load("favorites", []);
  var start = Date.now() - old.length;
  var added = [];
  old.forEach(function (s, i) {
    if (!s || !s.id || have.some(sameStation(s))) return;
    added.push(withFields(s, { addedAt: s.addedAt || start + i }));
  });
  for (var i = 0; i < added.length; i++) {
    await api.saved.put(SAVED_FAVORITES, added[i].id, savedValue(added[i]));
  }
  save("favoritesSaved", true);
  return fromSaved(have.concat(added).map(function (s) { return { key: s.id, value: s }; }));
}

/** Another device changed the favorites: read them again. */
async function reloadFavorites() {
  var next = await loadSavedFavorites();
  if (!next || !api) return;
  favorites = next;
  registerMenu();
  render();
}

/** (Re)register the station menu items for the current favorites. Hosts before
 *  the `station` target show them nowhere, so this is safe on any host. */
function registerMenu() {
  if (!api || !api.contextMenu || typeof api.contextMenu.registerItem !== "function") return;
  var urls = favorites.reduce(function (all, s) { return all.concat(stationUrls(s)); }, []);
  api.contextMenu.registerItem({ id: MENU_ADD, label: "Add to favorites", targets: ["station"], stationFilter: { except: urls } });
  api.contextMenu.registerItem({ id: MENU_REMOVE, label: "Remove from favorites", targets: ["station"], stationFilter: { only: urls } });
  api.contextMenu.registerItem({ id: MENU_EDIT, label: "Edit name and note\u2026", targets: ["station"], stationFilter: { only: urls } });
  api.contextMenu.registerItem({ id: MENU_PLAYLIST, label: "What it played", targets: ["station"] });
}

/** Open a station's playlist from outside the view (a menu in Vibo's queue
 *  or player bar), first finding its directory id when it has none here. */
async function showPlaylistOf(station) {
  if (!station) return;
  if (!station.uuid) {
    var listed = await listedAt(stationUrls(station));
    if (listed) station = withFields(listed, { url: station.url });
  }
  if (!api) return;
  openPlaylist(station);
  if (api.ui && typeof api.ui.navigateToView === "function") api.ui.navigateToView(VIEW);
}

/** The station a menu target names: one known here, else one made from it. */
function stationFromTarget(target) {
  return stationByUrl({ url: target && target.stationUrl, name: target && target.title, image: target && target.imageUrl });
}

/** What Vibo is playing, as a station, or null when it isn't a station. */
function currentStation() {
  var t = api && typeof api.playback.getCurrentTrack === "function" ? api.playback.getCurrentTrack() : null;
  if (!t || t.is_live !== true || !isHttp(trim(t.path))) return null;
  return stationByUrl({ url: t.path, name: t.title, image: t.image_url, homepage: t.page_url });
}

function updatePlaying() {
  var next = currentStation();
  if ((next && next.url) === (playing && playing.url)) return;
  playing = next;
  if (tab === "stations") render();
}

/** Your favorites and recent stations as the directory has them now: logo,
 *  address, quality, today's listeners and whether the stream works. One
 *  request per 100 stations, at most once per REFRESH_MS. Stations the
 *  directory no longer lists are left as they are. */
async function refreshSaved() {
  var now = Date.now();
  if (now - refreshedAt < REFRESH_MS) return;
  var uuids = [];
  favorites.concat(recents).forEach(function (s) { if (s.uuid && uuids.indexOf(s.uuid) < 0) uuids.push(s.uuid); });
  if (!uuids.length) return;
  refreshedAt = now;
  var fresh = {};
  try {
    for (var i = 0; i < uuids.length; i += BYUUID_CHUNK) {
      var chunk = uuids.slice(i, i + BYUUID_CHUNK).map(encodeURIComponent).join(",");
      toStations(await directory("/json/stations/byuuid?uuids=" + chunk)).forEach(function (s) {
        if (s.uuid) fresh[s.uuid] = s;
      });
    }
  } catch (e) {
    console.error("Couldn't refresh your stations:", e);
    refreshedAt = 0;
    return;
  }
  if (!api) return;
  Object.keys(fresh).forEach(function (uuid) { listedNames[uuid] = fresh[uuid].name; });
  var update = function (list) {
    return list.map(function (s) {
      var f = s.uuid && fresh[s.uuid];
      if (!f) return s;
      // A name the user gave the station stays theirs, and so do its place
      // and its note.
      f = withFields(f, yours(s));
      // A moved address is kept: a queue entry may still play the old one.
      var former = stationUrls(s).filter(function (u) { return u !== f.url; }).slice(0, MAX_FORMER_URLS);
      return former.length ? withFields(f, { formerUrls: former }) : f;
    });
  };
  var before = favorites;
  favorites = update(favorites);
  registerMenu();
  recents = update(recents);
  if (savedOn()) {
    storeFavorites([], favorites.filter(function (s, i) {
      return JSON.stringify(savedValue(s)) !== JSON.stringify(savedValue(before[i]));
    }));
  } else {
    save("favorites", favorites.map(kept));
  }
  save("recents", recents.map(kept));
  foldKnownStats(); // a refresh can give a station its directory id
  render();
}

/** The directory's entry for a stream address, or null. */
async function listedAt(urls) {
  for (var i = 0; i < urls.length; i++) {
    if (urls.indexOf(urls[i]) < i) continue;
    try {
      var found = toStations(await directory("/json/stations/byurl?url=" + encodeURIComponent(urls[i])));
      if (found.length) return found[0];
    } catch (e) {
      console.error("Couldn't look the station up in the directory:", e);
      return null;
    }
  }
  return null;
}

/** The station's website in the browser. A failure is the user's action that
 *  didn't happen, so they are told. */
function openWebsite(station) {
  if (!station || !station.homepage) return;
  api.network.openUrl(station.homepage).catch(function (e) {
    console.error("Couldn't open the station's website:", e);
    api.ui.showNotification("Couldn't open " + station.name + "'s website", { kind: "error" });
  });
}

function showSimilar(station) {
  if (!station.tags || !station.tags.length) return;
  closePlaylist();
  var tags = station.tags.slice(0, 2);
  filters.similar = { id: station.id, name: station.name, tags: tags, allTags: tags };
  filters.query = "";
  filters.genre = "";
  tab = "discover";
  confirmClear = false;
  search(false);
  loadMenus();
}

/** The station a stream address (or a .pls / .m3u file) plays. Throws when a
 *  playlist file names no stream. */
async function stationAt(url, typedName) {
  var stream = url;
  if (isPlaylistUrl(url)) {
    var res = await api.network.fetch(url, { headers: { "User-Agent": USER_AGENT }, timeoutMs: TIMEOUT_MS });
    stream = res.status >= 200 && res.status < 300 ? firstStreamUrl(await res.text()) : null;
    if (!stream) throw new Error("no stream address in the playlist file");
  }
  var name = trim(typedName);
  var station = {
    id: stream, uuid: null, name: name || hostName(stream), url: stream,
    image: null, homepage: null, country: null, tags: [], codec: null, bitrate: null
  };
  // A station the directory lists gets its name, logo, country and tags —
  // and is refreshed and counted like one found in Discover. It still plays
  // the address the user gave.
  var listed = await listedAt([stream, url]);
  if (listed) {
    station = withFields(listed, { url: stream });
    if (name) station = withFields(station, { name: name, ownName: true });
  }
  return station;
}

// Stations opened from outside Vibo (api.playback.onOpenStation).
var MAX_OPENED = 50;
/** How long the first station waits for the names and logos of the others. */
var OPEN_OTHERS_WAIT_MS = 4000;

/** A stream's station: one you know, else the directory's, else just its
 *  address under the name the link or file gave. */
async function openedStation(entry, askedUrl) {
  var known = knownAt(entry.url);
  if (known) return withFields(known, { url: entry.url });
  var listed = await listedAt([entry.url, askedUrl || entry.url]);
  return listed ? withFields(listed, { url: entry.url }) : namedStation(entry);
}

function namedStation(entry) {
  return {
    id: entry.url, uuid: null, name: trim(entry.name).slice(0, MAX_NAME) || hostName(entry.url), url: entry.url,
    image: null, country: null, tags: [], codec: null, bitrate: null
  };
}

/** What a link, a file or a pasted address opens, as tracks Vibo queues
 *  itself, keeping the user's queue. Never a favorite. */
async function openStations(addresses) {
  used();
  var entries = (addresses || []).filter(function (a) { return a && isHttp(a.url); });
  if (!entries.length) return [];
  var asked = entries.length === 1 && isPlaylistUrl(entries[0].url) ? entries[0] : null;
  if (asked) {
    var text;
    try {
      var res = await api.network.fetch(asked.url, { headers: { "User-Agent": USER_AGENT }, timeoutMs: TIMEOUT_MS });
      text = res.status >= 200 && res.status < 300 ? await res.text() : "";
    } catch (e) {
      console.error("Couldn't read the station's playlist file:", e);
      if (e && (e.name === "PermissionError" || /permission/i.test(e.message || ""))) {
        throw new Error("Live Radio needs the permission to read playlist files from the web");
      }
      throw new Error("its playlist file couldn't be read");
    }
    entries = playlistEntries(text);
    if (!entries.length) throw new Error("no stream address in the playlist file");
  }
  var list = differentStations(entries).slice(0, MAX_OPENED);
  if (asked && list.length === 1 && !list[0].name) list[0] = { url: list[0].url, name: asked.name };

  var stations = list.map(namedStation);
  var others = Promise.all(list.slice(1).map(function (e, i) {
    return openedStation(e).then(function (s) { stations[i + 1] = s; });
  }));
  stations[0] = await openedStation(list[0], asked && asked.url);
  if (list.length > 1) {
    var timer;
    await Promise.race([others, new Promise(function (r) { timer = setTimeout(r, OPEN_OTHERS_WAIT_MS); })]);
    clearTimeout(timer);
  }
  if (!api) return []; // switched off meanwhile
  notePlayed(stations[0]);
  return stations.map(toTrack);
}

async function addOwn() {
  var url = trim(form.url);
  if (form.busy) return;
  if (!isHttp(url)) {
    form.error = "Enter the station's stream address, starting with http:// or https://";
    render();
    return;
  }
  form.busy = true;
  form.error = null;
  render();
  try {
    var station = await stationAt(url, form.name);
    form = { open: false, name: "", url: "", busy: false, error: null };
    setFavorite(station, true);
  } catch (e) {
    console.error("Couldn't add the station:", e);
    form.busy = false;
    form.error = "Couldn't read a stream address from that playlist file. Try the station's direct stream address.";
    render();
  }
}

// ---------------------------------------------------------------------------
// Listening
// ---------------------------------------------------------------------------

/** Every LISTEN_TICK_MS: while a station plays, add the time since the last
 *  tick to it. A pause stops the clock; coming back to the same station
 *  within LISTEN_GAP_MS carries on the same listen. */
function tickListening() {
  if (!api) return;
  var now = Date.now();
  var on = typeof api.playback.isPlaying === "function" && api.playback.isPlaying();
  var station = on ? currentStation() : null;
  if (!station) {
    listen.at = 0;
  } else if (listen.id !== station.id || now - listen.lastAt > LISTEN_GAP_MS) {
    listen = { id: station.id, at: now, lastAt: now, session: 0, counted: false };
  } else {
    if (listen.at) {
      var secs = Math.round(Math.min(now - listen.at, LISTEN_MAX_STEP_MS) / 1000);
      listen.session += secs;
      var count = !listen.counted && listen.session >= LISTEN_MIN_SECS;
      if (count) listen.counted = true;
      if (secs > 0) {
        stats = addListening(stats, station, secs, now, count);
        statsDirty = true;
      }
    }
    listen.at = now;
    listen.lastAt = now;
  }
  if (statsDirty && now - statsSavedAt >= LISTEN_SAVE_MS) saveStats(true);
}

function saveStats(redraw) {
  statsDirty = false;
  statsSavedAt = Date.now();
  save("listening", stats);
  // Not while a form is open in the view: the host's inputs own their text, and
  // a redraw between a keystroke and its action can put an older value back.
  if (redraw && tab === "stations" && !playlist.station && !maker.open && !edit && !form.open) render();
}

/** A station you listened to, as the view lists it: the one kept in favorites
 *  or recents when there is one, else what the stats remember of it. */
function listenedStation(id) {
  var known = favorites.concat(recents).filter(function (s) { return s.id === id; })[0];
  if (known) return known;
  var e = stats[id];
  return e ? { id: id, uuid: e.uuid || null, name: e.name, url: e.url, image: e.image || null, homepage: e.homepage || null, country: null, tags: [], codec: null, bitrate: null } : null;
}

function listenedStations() {
  return Object.keys(stats).map(listenedStation).filter(Boolean);
}

/** The favorites, most listened first; your order breaks ties. */
function favoritesByListening() {
  return favorites.slice().sort(function (a, b) { return listenedSecs(stats[b.id]) - listenedSecs(stats[a.id]); });
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

/** A station's subtitle: what it plays first — the song a search found
 *  (`showMatch`), else what is on air — then your note on it, then what
 *  `describe` says. */
function subtitle(station, showMatch) {
  var now = Date.now();
  var song = showMatch && station.match ? null : onAirFor(station, now);
  var lead = showMatch && station.match ? describeMatch(station.match, now) : song ? "On air: " + formatSong(song) : null;
  var fav = favoriteOf(station);
  var note = noteLine(fav && fav.note);
  var secs = listenedSecs(stats[station.id]);
  var listened = secs >= 60 ? formatListened(secs) + " listened" : null;
  var rest = describe(station, now);
  var parts = [lead, note, rest === "Your station" && (lead || note || listened) ? null : rest, listened].filter(Boolean);
  return parts.join(" \u00b7 ");
}

function stationRow(station, showMatch) {
  return {
    id: station.id,
    title: station.name,
    subtitle: subtitle(station, showMatch),
    imageUrl: station.image || undefined,
    path: station.url,
    kind: "audio",
    isLive: true,
    // Vibo builds the queue entry from the row itself when the row is dragged
    // or enqueued from its menu: this is how that entry keeps the website.
    pageUrl: station.homepage || undefined,
    action: "play-station",
    actions: ["play-station", isFavorite(station) ? "unfavorite" : "favorite"]
      .concat(isFavorite(station) ? ["edit"] : [])
      .concat(station.uuid ? ["playlist"] : [])
      .concat(station.tags && station.tags.length ? ["similar"] : [])
      .concat(station.homepage ? ["website"] : [])
  };
}

/** Your favorites in Arrange mode: each row offers the moves it can make. */
function arrangeList() {
  var last = favorites.length - 1;
  return {
    type: "track-row-list",
    numbered: true,
    items: favorites.map(function (s, i) {
      var row = stationRow(s);
      row.actions = (i > 0 ? ["move-top", "move-up"] : []).concat(i < last ? ["move-down"] : []);
      return row;
    }),
    selectable: true,
    selectionMode: "single",
    artwork: "cached",
    actions: [
      { id: "move-top", label: "Move to top", icon: "\u2912" },
      { id: "move-up", label: "Move up", icon: "\u2191" },
      { id: "move-down", label: "Move down", icon: "\u2193" }
    ]
  };
}

function stationList(stations, showMatch) {
  return {
    type: "track-row-list",
    items: stations.map(function (s) { return stationRow(s, showMatch); }),
    selectable: true,
    selectionMode: "single",
    artwork: "cached",
    actions: [
      { id: "play-station", label: "Play", icon: "▶" },
      { id: "favorite", label: "Add to favorites", icon: "☆" },
      { id: "unfavorite", label: "Remove from favorites", icon: "★" },
      { id: "edit", label: "Edit name and note", icon: "\u270e" },
      { id: "playlist", label: "What it played", icon: "♫" },
      { id: "similar", label: "More like this", icon: "≈" },
      { id: "website", label: "Visit website", icon: "\ud83c\udf10" }
    ]
  };
}

function column(children) {
  return { type: "layout", direction: "vertical", children: children };
}

var MAX_SHELF = 20;

/** A Home shelf's answer: one card per station, saying what it has on air. */
async function shelfAnswer(list, limit) {
  await onAirWithin(SHELF_ON_AIR_WAIT_MS);
  return {
    status: "ok",
    items: list.slice(0, limit || MAX_SHELF).map(function (s) {
      return { id: s.id, name: s.name, coverUrl: s.image || undefined, subtitle: subtitle(s), tracks: [toTrack(s)] };
    })
  };
}

/** Suggestions in Home's order (For you, then Popular), without your own
 *  stations or repeats. */
function pickSuggestions(max) {
  var shown = favorites.concat(recents);
  var picked = [];
  var take = function (list, per) {
    var n = 0;
    list.forEach(function (s) {
      if (picked.length < max && n < per && !shown.some(sameStation(s))) { picked.push(s); shown.push(s); n++; }
    });
  };
  suggest.groups.forEach(function (g) { take(g.stations, SUGGEST_PER_TAG); });
  take(suggest.popular, SUGGEST_POPULAR);
  return picked;
}

function hostDrawsDialogs() {
  return !!api && compareVersions(api.appVersion, DIALOG_SINCE) >= 0;
}

/** "Add a station": a dialog where the host draws one, else the same fields
 *  in a section of their own. */
function addStationForm() {
  var fields = [
    { type: "text", content: "<p>A stream address, or a <code>.pls</code> / <code>.m3u</code> playlist file. Stations the directory lists get their name and logo from it.</p>" },
    { type: "text-input", placeholder: "Stream address (https://…)", action: "form-url", value: form.url },
    { type: "text-input", placeholder: "Name (optional)", action: "form-name", value: form.name }
  ];
  if (form.error) fields.push({ type: "toolbar", buttons: [], status: form.error, statusVariant: "error" });
  var add = { label: form.busy ? "Adding…" : "Add to favorites", action: "add-own", variant: "accent", disabled: form.busy };
  if (hostDrawsDialogs()) {
    return { type: "dialog", title: "Add a station", children: fields, buttons: [add], cancelAction: "close-add" };
  }
  return {
    type: "section",
    title: "Add a station",
    children: fields.concat([{ type: "toolbar", buttons: [add, { label: "Cancel", action: "close-add" }] }])
  };
}

/** "Edit name and note": a dialog where the host draws one, else a section. */
function editForm() {
  var s = favorites.filter(function (f) { return f.id === edit.id; })[0];
  var fields = [
    { type: "text-input", placeholder: "Name", action: "edit-name", value: edit.name },
    { type: "text-input", placeholder: "A note: what it plays when, why you keep it\u2026", action: "edit-note", value: edit.note, multiline: true, rows: 4 },
    { type: "text", content: "<p>Your note shows under the station here and on Vibo's Home, and goes to your other devices with your favorites."
      + (s && s.uuid && s.ownName ? " Clear the name to use the directory's again." : "") + "</p>" }
  ];
  var saveButton = { label: "Save", action: "edit-save", variant: "accent" };
  var title = "Edit " + (s ? s.name : "station");
  if (hostDrawsDialogs()) {
    return { type: "dialog", title: title, children: fields, buttons: [saveButton], cancelAction: "edit-cancel" };
  }
  return { type: "section", title: title, children: fields.concat([{ type: "toolbar", buttons: [saveButton, { label: "Cancel", action: "edit-cancel" }] }]) };
}

function favoritesSection(addButton) {
  if (arranging && favorites.length > 1) {
    return {
      type: "section",
      title: "Favorites",
      children: [
        { type: "toolbar", buttons: [{ label: "Done", action: "arrange-done", variant: "accent" }], status: "The first ones lead Favorite Radios on Vibo's Home." },
        arrangeList()
      ]
    };
  }
  var byListening = favOrder === "listened" && favorites.length > 1;
  var buttons = [addButton].concat(favorites.length > 1 && !byListening ? [{ label: "Arrange", action: "arrange" }] : [])
    .concat([{ label: "Create playlist\u2026", action: "make-playlist", data: { source: "favorites" } }]);
  var children = [];
  if (favorites.length > 1) {
    children.push({ type: "select", label: "Order", action: "set-fav-order", value: byListening ? "listened" : "yours", options: [
      { value: "yours", label: "Your order" },
      { value: "listened", label: "Most listened" }
    ] });
  }
  children.push(stationList(byListening ? favoritesByListening() : favorites), { type: "toolbar", buttons: buttons });
  return { type: "section", title: "Favorites", children: children };
}

/** Your most listened stations, this month or all time, with the totals. */
function mostListenedSection() {
  var month = topMonthOnly ? monthKey(Date.now()) : null;
  var ids = topListened(stats, month);
  if (!Object.keys(stats).length) return null;
  var total = ids.reduce(function (sum, id) { return sum + listenedSecs(stats[id], month); }, 0);
  var head = confirmClearStats
    ? { type: "confirm", message: "Clear how long you listened to each station? This can't be undone.", confirmLabel: "Clear", confirmVariant: "danger", confirmAction: "clear-stats", cancelAction: "cancel-clear-stats" }
    : {
      type: "toolbar",
      status: ids.length
        ? (topMonthOnly ? "This month: " : "All time: ") + formatListened(total) + " on " + ids.length + (ids.length === 1 ? " station" : " stations")
        : (topMonthOnly ? "Nothing yet this month." : "Nothing yet."),
      buttons: [
        { label: "This month", action: "top-month", variant: topMonthOnly ? "accent" : "secondary" },
        { label: "All time", action: "top-all", variant: topMonthOnly ? "secondary" : "accent" },
      ].concat(ids.length ? [{ label: "Create playlist\u2026", action: "make-playlist", data: { source: topMonthOnly ? "month" : "all" } }] : [])
        .concat([{ label: "Clear", action: "ask-clear-stats" }])
    };
  var children = [head];
  var shown = ids.slice(0, TOP_SHOWN).map(listenedStation).filter(Boolean);
  if (shown.length) {
    var list = stationList(shown);
    list.numbered = true;
    list.items.forEach(function (row, i) {
      var secs = listenedSecs(stats[shown[i].id], month);
      row.subtitle = formatListened(secs) + (topMonthOnly ? " this month" : " listened") + " \u00b7 " + describe(shown[i], Date.now());
    });
    children.push(list);
  }
  return { type: "section", title: "Most listened", children: children };
}

function homeTab() {
  var out = [];
  if (playing) out.push({ type: "section", title: "Now playing", children: [stationList([playing])] });
  var addButton = { label: "Add a station\u2026", action: "open-add" };
  if (favorites.length) {
    out.push(favoritesSection(addButton));
  } else {
    out.push({
      type: "section",
      title: "Favorites",
      children: [
        { type: "text", content: "<p>Star a station to keep it here and on Vibo's Home.</p>" },
        { type: "toolbar", buttons: [{ label: "Discover stations", action: "open-discover", variant: "accent" }, addButton] }
      ]
    });
  }
  if (form.open) out.push(addStationForm());
  // Without host dialogs the edit form is a section here (openEdit brings Home up).
  if (edit && !hostDrawsDialogs()) out.push(editForm());
  var others = recents.filter(function (s) { return !isFavorite(s); });
  if (others.length) out.push({ type: "section", title: "Recently played", children: [stationList(others)] });
  var top = mostListenedSection();
  if (top) out.push(top);

  // Suggestions leave out your own stations, and a station only once.
  var shown = favorites.concat(others);
  var fresh = function (list, max) {
    var picked = [];
    list.forEach(function (s) {
      if (picked.length < max && !shown.some(sameStation(s))) { picked.push(s); shown.push(s); }
    });
    return picked;
  };
  var forYou = [];
  suggest.groups.forEach(function (g) {
    var stations = fresh(g.stations, SUGGEST_PER_TAG);
    if (!stations.length) return;
    forYou.push({ type: "toolbar", title: g.label, status: g.why, buttons: [{ label: "More", action: "open-genre", data: { tag: g.tag } }] });
    forYou.push(stationList(stations));
  });
  if (forYou.length) out.push({ type: "section", title: "For you", children: forYou });
  var popular = fresh(suggest.popular, SUGGEST_POPULAR);
  if (popular.length) out.push({ type: "section", title: suggest.popularLabel || "Popular today", children: [stationList(popular)] });
  if (suggest.loading && !forYou.length && !popular.length) {
    out.push({ type: "loading", message: "Finding stations for you\u2026" });
  } else if (suggest.error && !forYou.length && !popular.length) {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "retry-suggestions" }], status: suggest.error, statusVariant: "error" });
  }
  return out;
}

/** Why Discover found nothing, with a way out when filters are in the way. */
function nothingFound() {
  var narrowed = !!(filters.genre || filters.country || filters.region || filters.language || filters.minBitrate);
  var text;
  if (filters.similar) text = "No other stations share these tags" + (narrowed ? " and match your filters" : "") + ".";
  else if (narrowed) text = (filters.query ? "No station called that matches" : "No station matches") + " your filters. Try others, or clear them.";
  else text = "No station is called that. Try another name.";
  if (filters.language) text += " Many stations don't say their language: try "
    + (filters.country ? "without it." : "a country instead.");
  var out = [{ type: "text", content: "<p>" + text + "</p>" }];
  if (narrowed) out.push({ type: "button", label: "Clear filters", action: "clear-filters", variant: "secondary" });
  return out;
}

function discoverTab() {
  var option = function (g) { return { value: g, label: capitalized(g) }; };
  // A remembered language is shown even while, or when, the list isn't there.
  var known = !filters.language || languages.some(function (l) { return l.value === filters.language; });
  var languageMenu = [{ value: "", label: "Any language" }].concat(known ? [] : [option(filters.language)], languages);
  var out = [
    // resetOnClear: clearing the box (×, Escape, deleting the text) sends
    // "search" with "", which drops the name and keeps the other filters.
    // Older hosts ignore it (the clear just doesn't search there).
    { type: "search-input", placeholder: "Search stations by name", action: "search", value: filters.query, submitOnly: true, buttonLabel: "Search", resetOnClear: true, stateKey: "discover" },
    { type: "layout", direction: "horizontal", children: [
      { type: "select", label: "Genre", action: "set-genre", value: filters.genre, options: [{ value: "", label: "Any genre" }]
        .concat((filters.genre && GENRES.indexOf(filters.genre) < 0 ? [filters.genre] : []).concat(GENRES).map(option)) },
      { type: "select", label: "Language", action: "set-language", value: filters.language, options: languageMenu },
      { type: "select", label: "Country", action: "set-country", value: filters.country, options: [{ value: "", label: "Any country" }].concat(countries) }
    ].concat(filters.country ? [
      { type: "select", label: "Region", action: "set-region", value: filters.region, options: [{ value: "", label: "Any region" }]
        .concat(regions.country === filters.country ? regions.list : []) }
    ] : [], [
      { type: "select", label: "Quality", action: "set-quality", value: filters.minBitrate, options: QUALITIES },
      { type: "select", label: "Sort by", action: "set-order", value: filters.order, options: ORDERS }
    ]) }
  ];
  if (filters.similar) {
    out.push({
      type: "toolbar",
      buttons: [{ label: "Show all stations", action: "clear-similar" }],
      status: "Stations like \u201c" + filters.similar.name + "\u201d: " + filters.similar.tags.join(", ")
    });
  }
  // A name search for what is really a song or an artist: offer the other one.
  var askSong = !filters.similar && songQueryOk(filters.query) ? {
    type: "toolbar",
    status: "Looking for a song or an artist?",
    buttons: [{ label: "Find stations playing \u201c" + filters.query + "\u201d", action: "open-onair", data: { query: filters.query } }]
  } : null;
  if (results.stations.length) out.push(stationList(results.stations));
  if (results.error) {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "retry" }], status: results.error, statusVariant: "error" });
  } else if (results.loading) {
    out.push({ type: "loading", message: "Loading stations…" });
  } else if (!results.stations.length) {
    out = out.concat(nothingFound());
  } else if (results.more) {
    out.push({ type: "button", label: "Show more", action: "more", variant: "secondary" });
  }
  if (askSong && !results.loading) out.push(askSong);
  return out;
}

/** What the watched stations are playing now, filtered as the user types; for
 *  a song or an artist, one list of the stations playing it now and then the
 *  ones that played it this week. */
function onAirTab() {
  var now = Date.now();
  var genres = airGenres(air.rows);
  var searching = songQueryOk(air.query);
  var p = air.found;
  var current = searching && p.query === air.query;
  var answered = current && !p.loading;
  var hits = filterAir(air.rows, air.query, air.genre, air.sort);
  var list = airSearchList(hits, answered ? p.stations : [], air.genre);
  var show = searching ? air.show : "now";
  var selects = [
    { type: "select", label: "Genre", action: "air-genre", value: air.genre, options: [{ value: "", label: "Any genre" }]
      .concat(air.genre && !genres.some(function (g) { return g.value === air.genre; }) ? [{ value: air.genre, label: air.genre }] : [], genres) },
    { type: "select", label: "Sort by", action: "air-sort", value: air.sort, options: AIR_SORTS }
  ];
  if (searching) {
    selects.push({ type: "select", label: "Show", action: "air-show", value: air.show, options: [
      { value: "both", label: "On air and earlier" },
      { value: "now", label: "On air now (" + list.now.length + ")" },
      { value: "earlier", label: "Played earlier" + (answered ? " (" + list.earlier.length + ")" : "") }
    ] });
  }
  var out = [
    { type: "search-input", placeholder: "Filter by song, artist or station", action: "air-filter", value: air.query, stateKey: "onair:" + air.inputKey },
    { type: "layout", direction: "horizontal", children: selects }
  ];
  if (air.rows.length || searching) {
    var count = searching
      ? (air.rows.length && list.now.length === hits.length ? hits.length + " of " + air.rows.length : list.now.length) + " on air now" + (answered ? " \u00b7 " + list.earlier.length + " played earlier this week" : "")
      : filterWords(air.query).length || air.genre
        ? hits.length + " of " + air.rows.length + " stations"
        : air.rows.length + " stations playing a song now";
    out.push({
      type: "toolbar",
      status: count + (air.at ? " \u00b7 updated " + formatWhen(air.at, now) : ""),
      buttons: [{ label: air.loading ? "Refreshing\u2026" : "Refresh", action: "air-refresh", disabled: air.loading }]
    });
  }
  var rows = show === "now" ? list.now : show === "earlier" ? list.earlier : list.now.concat(list.earlier);
  var shown = rows.slice(0, air.shown);
  if (shown.length) out.push(stationList(shown, true));
  if (rows.length > air.shown) {
    out.push({ type: "button", label: "Show more (" + (rows.length - air.shown) + ")", action: "air-more", variant: "secondary" });
  }
  var quoted = "\u201c" + escapeHtml(air.query) + "\u201d";
  var wantEarlier = searching && show !== "now";
  if (air.error && show !== "earlier") {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "air-refresh" }], status: air.error, statusVariant: "error" });
  }
  if (wantEarlier && current && p.error) {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "air-found-retry" }], status: p.error, statusVariant: "error" });
  } else if (wantEarlier && !answered) {
    out.push({ type: "loading", message: "Looking for stations that played it this week\u2026" });
  } else if (air.loading && !air.rows.length && !searching) {
    out.push({ type: "loading", message: "Finding out what stations are playing\u2026" });
  } else if (!rows.length && (searching || air.rows.length)) {
    var empty = !searching
      ? "No station is playing " + (filterWords(air.query).length ? quoted : "a song in this genre") + " right now."
      : show === "now" ? "No station is playing " + quoted + " right now."
      : show === "earlier" ? (list.now.length ? "No other station" : "No station") + " played " + quoted + " in the last 7 days."
      : "No station is playing " + quoted + " now or played it in the last 7 days.";
    out.push({ type: "text", content: "<p>" + empty + "</p>" });
  } else if (!air.rows.length && air.at && !searching) {
    out.push({ type: "text", content: "<p>No station is saying what it plays right now.</p>" });
  }
  out.push({ type: "text", content: "<p><i>The about 500 most played stations in the Radio Browser directory, from the Viboplr Radio service. Updated every few minutes; what they played is kept 7 days.</i></p>" });
  return out;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The open station's playlist: what it played, newest first. */
function playlistBody() {
  var s = playlist.station;
  var now = Date.now();
  var song = s.uuid ? onAirFor(s, now) || playlist.now : null;
  var out = [{
    type: "toolbar",
    title: "What " + s.name + " played",
    status: song ? "On air now: " + formatSong(song) : null,
    buttons: [
      { label: "Back", action: "close-playlist" },
      { label: "Play station", action: "play-station", data: { url: s.url, name: s.name, image: s.image } }
    ].concat(s.uuid ? [{ label: "Refresh", action: "refresh-playlist" }] : [])
      .concat(playlist.plays.length ? [{ label: "Create playlist\u2026", action: "make-playlist", data: { source: "station" } }] : [])
  }];
  if (!s.uuid) {
    out.push({ type: "text", content: "<p>This station isn't in the Radio Browser directory, so the radio service doesn't know what it plays.</p>" });
    return out;
  }
  if (playlist.plays.length) {
    out.push({
      type: "track-row-list",
      // A song, not the station's recording of it: played by name, like Songs heard.
      items: playlist.plays.map(function (p, i) {
        return {
          id: "played:" + i,
          title: p.title,
          subtitle: p.artist + " \u00b7 " + (p.at ? formatWhen(p.at, now) : ""),
          artistName: p.artist,
          kind: "audio",
          action: "play-played"
        };
      }),
      selectable: true,
      artwork: "cached",
      actions: [{ id: "play-played", label: "Play this song", icon: "▶" }]
    });
  }
  if (playlist.error) {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "refresh-playlist" }], status: playlist.error, statusVariant: "error" });
  } else if (playlist.loading) {
    out.push({ type: "loading", message: "Loading what it played\u2026" });
  } else if (!playlist.followed) {
    out.push({ type: "text", content: "<p>The radio service doesn't follow this station all the time, so it keeps no list of what it played"
      + (song ? "; only what is on air now." : ", and the station isn't saying what it is playing.") + "</p>" });
  } else if (!playlist.plays.length) {
    out.push({ type: "text", content: "<p>The station didn't name any song in the last 7 days.</p>" });
  } else if (playlist.more) {
    out.push({ type: "button", label: "Show more", action: "more-playlist", variant: "secondary" });
  } else {
    out.push({ type: "text", content: "<p><i>That's everything from the last 7 days.</i></p>" });
  }
  return out;
}

/** The Create playlist page: the stations to take songs from, the songs, and
 *  what was left out. */
function makerBody() {
  var m = maker;
  var month = sourceStations("month").length, all = sourceStations("all").length;
  var options = [
    m.source === "favorites" || favorites.length ? { value: "favorites", label: "Favorites" } : null,
    m.source === "month" || month ? { value: "month", label: "Most listened this month" } : null,
    m.source === "all" || all ? { value: "all", label: "Most listened, all time" } : null,
    m.station ? { value: "station", label: m.station.name } : null
  ].filter(Boolean);
  var readings = m.stations.map(function (s) { return { station: s, reading: m.readings[s.uuid] }; }).filter(function (r) { return r.reading; });
  var withSongs = readings.filter(function (r) { return r.reading.songs.length; }).length;
  var out = [{
    type: "toolbar",
    title: "Create a playlist",
    status: m.songs.length ? m.songs.length + (m.songs.length === 1 ? " song" : " songs") + " from " + withSongs + (withSongs === 1 ? " station" : " stations") : null,
    buttons: [{ label: "Back", action: "close-maker" }]
  }, {
    type: "select", label: "Stations", description: "The last " + MADE_SONGS + " songs each one played, from at most " + MADE_STATIONS + " stations.",
    action: "make-source", value: m.source, options: options
  }];
  if (m.songs.length) {
    out.push({ type: "text-input", placeholder: "Playlist name", action: "make-name", value: m.name === null ? suggestedName(m.source, m.station, Date.now()) : m.name });
    out.push({
      type: "toolbar",
      buttons: [{ label: "Play", action: "make-play", variant: canSavePlaylists() ? "secondary" : "accent" }]
        .concat(canSavePlaylists() ? [{ label: m.saving ? "Saving\u2026" : "Save as playlist", action: "make-save", variant: "accent", disabled: m.saving || m.loading }] : []),
      status: m.status,
      statusVariant: m.statusVariant
    });
  }
  if (m.error) {
    out.push({
      type: "toolbar", buttons: [{ label: "Try again", action: "make-retry" }],
      status: "Not read: " + nameList(m.failed) + ". " + radioError(m.error), statusVariant: "error"
    });
  }
  if (m.loading) out.push({ type: "loading", message: "Loading what they played\u2026" });
  var notes = [];
  var leftOut = function (stations, why) { if (stations.length) notes.push("Left out: " + nameList(stations) + " (" + why + ")."); };
  var stationsOf = function (test) { return readings.filter(function (r) { return test(r.reading); }).map(function (r) { return r.station; }); };
  leftOut(m.unlisted, "not in the Radio Browser directory, so the radio service doesn't know what they play");
  var silent = stationsOf(function (r) { return !r.followed && !r.songs.length; });
  leftOut(m.silent.concat(silent), "the radio service keeps no list of what they played");
  leftOut(stationsOf(function (r) { return r.followed && !r.songs.length; }), "no songs named in the last 7 days");
  if (m.more) notes.push("Only the first " + MADE_STATIONS + " stations are used.");
  var slogans = readings.reduce(function (n, r) { return n + r.reading.slogans; }, 0);
  if (slogans) notes.push(slogans === 1 ? "A station slogan was removed." : slogans + " station slogans were removed.");
  if (!m.loading && !m.error && !m.songs.length) notes.unshift("There is nothing to make a playlist from: none of these stations has a list of what it played.");
  if (!m.loading && notes.length) out.push({ type: "text", content: notes.map(function (n) { return "<p>" + escapeHtml(n) + "</p>"; }).join("") });
  // Stations found to have no history gave up their place: offer it to the next.
  if (!m.loading && m.more && silent.length) out.push({ type: "button", label: "Use the next stations", action: "make-next", variant: "secondary" });
  if (m.songs.length) {
    out.push({
      type: "track-row-list",
      numbered: true,
      items: m.songs.map(function (s, i) {
        return { id: "made:" + i, title: s.title, subtitle: s.artist, artistName: s.artist, kind: "audio", action: "play-made" };
      }),
      selectable: true,
      artwork: "cached",
      actions: [{ id: "play-made", label: "Play this song", icon: "▶" }]
    });
  }
  return out;
}

/** The songs in the open playlist that a list action names. */
function playedSongs(data) {
  var ids = rowIds(data);
  return playlist.plays.filter(function (p, i) { return ids.indexOf("played:" + i) >= 0; }).map(function (p) {
    return { title: p.title, artist_name: p.artist, kind: "audio" };
  });
}

function heardTab() {
  if (!heard.length) {
    return [{ type: "text", content: "<p>Songs your stations play are listed here, when the station says what it is playing.</p>" }];
  }
  var now = Date.now();
  var out = [confirmClear
    ? { type: "confirm", message: "Clear the list of songs you heard?", confirmLabel: "Clear", confirmVariant: "danger", confirmAction: "clear-heard", cancelAction: "cancel-clear" }
    : { type: "toolbar", buttons: [{ label: "Clear list", action: "ask-clear" }], status: heard.length + (heard.length === 1 ? " song" : " songs") }];
  // A song, not the station's recording of it: playing one finds it in the
  // library or through the streaming plugins, like any track known by name.
  out.push({
    type: "track-row-list",
    items: heard.slice(0, HEARD_SHOWN).map(function (h) {
      return {
        id: "heard:" + h.at,
        title: h.title,
        subtitle: h.artist + " · " + h.station + " · " + formatWhen(h.at, now),
        artistName: h.artist,
        kind: "audio",
        action: "play-heard"
      };
    }),
    selectable: true,
    artwork: "cached",
    actions: [{ id: "play-heard", label: "Play this song", icon: "▶" }]
  });
  return out;
}

function render() {
  if (!api) return;
  var body = maker.open ? makerBody() : playlist.station ? playlistBody() : tab === "discover" ? discoverTab() : tab === "onair" ? onAirTab() : tab === "heard" ? heardTab() : homeTab();
  if (edit && hostDrawsDialogs()) body = body.concat([editForm()]);
  api.ui.setViewData(VIEW, column([
    {
      type: "tabs",
      tabs: [
        { id: "stations", label: "Home" },
        { id: "discover", label: "Discover" },
        { id: "onair", label: "On air" },
        { id: "heard", label: "Songs heard", count: heard.length }
      ],
      activeTab: tab,
      action: "set-tab"
    }
  ].concat(body)), { scrollKey: maker.open ? "maker" : playlist.station ? "playlist:" + playlist.station.id : tab });
}

function openTab(next) {
  closePlaylist();
  tab = next;
  confirmClear = false;
  arranging = false;
  render();
  if (tab === "discover") {
    if (!results.started) search(false);
    loadMenus();
  } else if (tab === "onair") {
    loadAir(false);
  } else if (tab === "stations") {
    refreshSaved();
    loadSuggestions(false);
  }
  refreshOnAir();
}

// ---------------------------------------------------------------------------
// Host hooks
// ---------------------------------------------------------------------------

/** What `/json/classify` says a stream title is: the song it names, null for
 *  "not a song" (an ad, a show's name, a jingle, a title the station repeats),
 *  or undefined when the answer says nothing usable. */
function classifiedSong(answer) {
  if (!answer || typeof answer.is_song !== "boolean") return undefined;
  if (!answer.is_song) return null;
  var artist = trim(answer.artist), title = trim(answer.title);
  return artist && title ? { artistName: artist, title: title } : undefined;
}

/** The name the radio service may be sent for a station: the directory's, for
 *  a station listed there. Never a name the user typed, and nothing for a
 *  station of their own (its name may be its private server's address). */
function directoryName(station) {
  if (!station || !station.uuid) return "";
  return trim(station.ownName ? listedNames[station.uuid] : station.name);
}

/** The radio service's word on a stream title, or undefined when it isn't
 *  asked or can't answer: the host's guess stands then. A known answer is kept
 *  VERDICT_TTL_MS (the repetition rule can change it within the hour). Asked
 *  only when `ask` (the newest title waiting), at most once per station every
 *  CLASSIFY_GAP_MS, and not while a refusal or an outage pauses it: a busy
 *  service answered with more requests bans the whole address. */
async function titleVerdict(change, url, text, ask) {
  var station = isHttp(url) ? stationByUrl({ url: url, name: trim(change.station.title) }) : null;
  var uuid = station && station.uuid;
  var key = (uuid || url || trim(change.station.title).toLowerCase()) + "\n" + text.replace(/\s+/g, " ");
  var now = Date.now();
  var hit = titleVerdicts[key];
  if (hit && now - hit.at < VERDICT_TTL_MS) return hit.song;
  var stationKey = uuid || url;
  if (!ask || !api || now < classifyPausedUntil || now - (classifyAskedAt[stationKey] || 0) < CLASSIFY_GAP_MS) return undefined;
  classifyAskedAt[stationKey] = now;
  var name = directoryName(station);
  var song;
  try {
    song = classifiedSong(await radio("/json/classify?title=" + encodeURIComponent(text)
      + (uuid ? "&uuid=" + encodeURIComponent(uuid) : "") + (name ? "&name=" + encodeURIComponent(name) : "")));
  } catch (e) {
    // An older service has no such question: don't ask again for a while.
    classifyPausedUntil = Date.now() + (e && e.status === 404 ? CLASSIFY_PAUSE_MISSING_MS : CLASSIFY_PAUSE_MS);
    console.error("Live Radio: couldn't ask the radio service whether a stream title is a song (asking again in a while):", e);
    return undefined;
  }
  if (song === undefined) return undefined;
  delete titleVerdicts[key];
  titleVerdicts[key] = { song: song, at: now };
  var keys = Object.keys(titleVerdicts);
  for (var i = 0; i < keys.length - MAX_VERDICTS; i++) delete titleVerdicts[keys[i]];
  return song;
}

/** A stream title, taken in the order they came, since the heard list must
 *  keep it. Only the newest waiting is asked about: a backlog (Vibo Mobile
 *  handing over a screen-off hour) keeps the host's guess for the rest. */
function onStreamTitle(change) {
  if (!change || !change.station) return titleChain;
  var gen = titleGen;
  var heardNow = Date.now();
  titlesWaiting++;
  titleChain = titleChain.then(function () {
    if (gen !== titleGen) return;
    titlesWaiting--;
    return takeStreamTitle(change, gen, heardNow, titlesWaiting === 0);
  }).catch(function (e) {
    console.error("Live Radio: couldn't take a stream title:", e);
  });
  return titleChain;
}

async function takeStreamTitle(change, gen, heardNow, newest) {
  var url = trim(change.station.path);
  var text = trim(change.text);
  var guess = change.song && trim(change.song.artistName) && trim(change.song.title)
    ? { artistName: trim(change.song.artistName), title: trim(change.song.title) } : null;
  var verdict = text ? await titleVerdict(change, url, text, newest) : undefined;
  if (!api || gen !== titleGen) return;
  // Tell Vibo, so the Now Playing view, likes and lookups agree (≥ 1.0.128 host).
  if (verdict !== undefined && isHttp(url) && typeof api.playback.setStreamSong === "function") {
    Promise.resolve(api.playback.setStreamSong({ stationUrl: url, text: change.text, song: verdict })).catch(function (e) {
      console.error("Live Radio: couldn't tell Vibo what the stream title is:", e);
    });
  }
  var named = verdict !== undefined ? verdict : guess;
  var song = named ? { artist: named.artistName, title: named.title, at: heardNow } : null;
  var before = streamNow;
  streamNow = isHttp(url) ? { url: url, song: song } : null;
  if (!named) {
    // A jingle or a show: the station is no longer on the song it was.
    if (before && before.song) render();
    return;
  }
  var next = addHeard(heard, {
    title: named.title,
    artist: named.artistName,
    station: change.station.title,
    at: heardAt(change, heardNow)
  });
  if (next === heard) {
    if (streamNow && (!before || !before.song || before.url !== streamNow.url)) render();
    return;
  }
  heard = next;
  save("heard", heard);
  render();
}

function rowIds(data) {
  if (!data) return [];
  return data.selectedIds && data.selectedIds.length ? data.selectedIds : data.itemId ? [data.itemId] : [];
}

function withStation(fn) {
  return function (data) {
    var station = findStation(rowIds(data)[0]);
    if (station) fn(station);
  };
}

function registerActions() {
  // Any action is use: "on air" stays current while the view is used.
  var on = function (id, fn) { api.ui.onAction(id, function (d) { used(); return fn(d); }); };
  on("set-tab", function (d) { openTab(d && (d.tabId || d.tab || d.id)); });
  on("open-discover", function () { openTab("discover"); });
  on("open-genre", function (d) {
    var tag = trim(d && (d.tag || (d.data && d.data.tag)));
    if (!tag) return;
    filters.genre = tag;
    filters.query = "";
    filters.similar = null;
    closePlaylist();
    tab = "discover";
    confirmClear = false;
    search(false);
    loadMenus();
  });
  on("retry-suggestions", function () { loadSuggestions(true); });
  on("open-add", function () { form.open = true; form.error = null; render(); });
  on("close-add", function () { if (!form.busy) { form = { open: false, name: "", url: "", busy: false, error: null }; render(); } });
  on("search", function (d) { filters.query = trim(d && d.query); filters.similar = null; search(false); });
  on("set-genre", function (d) { filters.genre = trim(d && d.value); filters.similar = null; search(false); });
  on("clear-similar", function () { filters.similar = null; search(false); });
  // Typing filters at once; the host's input keeps the text, so re-rendering is safe.
  on("air-filter", function (d) {
    air.query = trim(d && d.query);
    air.shown = AIR_PAGE;
    render();
    scheduleFound(AIR_FOUND_DELAY_MS);
  });
  on("air-genre", function (d) { air.genre = trim(d && d.value); air.shown = AIR_PAGE; render(); });
  on("air-sort", function (d) {
    var sort = trim(d && d.value);
    if (AIR_SORTS.some(function (o) { return o.value === sort; })) { air.sort = sort; air.shown = AIR_PAGE; render(); }
  });
  on("air-more", function () { air.shown += AIR_PAGE; render(); });
  on("air-refresh", function () { loadAir(true); });
  on("air-found-retry", function () { air.found.query = ""; scheduleFound(0); });
  on("air-show", function (d) {
    var show = trim(d && d.value);
    if (AIR_SHOWS.indexOf(show) >= 0) { air.show = show; air.shown = AIR_PAGE; render(); }
  });
  on("open-onair", function (d) {
    openOnAir(trim(d && (d.query || (d.data && d.data.query))));
  });
  on("similar", withStation(showSimilar));
  on("website", withStation(openWebsite));
  on("playlist", withStation(openPlaylist));
  on("close-playlist", function () { closePlaylist(); render(); });
  on("refresh-playlist", function () { loadPlaylist(false); });
  on("more-playlist", function () { loadPlaylist(true); });
  on("play-played", function (d) {
    var songs = playedSongs(d);
    if (songs.length) api.playback.playTracks(songs, 0);
  });
  on("make-playlist", function (d) {
    var source = trim(d && (d.source || (d.data && d.data.source)));
    openMaker(source || "favorites", source === "station" ? playlist.station : null);
  });
  on("make-source", function (d) {
    var source = trim(d && d.value);
    if (maker.open && source && source !== maker.source) openMaker(source, maker.station, maker.name);
  });
  // Typing must not re-render: the host's input owns the text meanwhile.
  on("make-name", function (d) { maker.name = (d && d.value) || ""; });
  on("make-name:submit", function (d) { maker.name = (d && d.value) || ""; saveMade(); });
  on("make-save", saveMade);
  on("make-retry", loadMaker);
  on("make-next", function () { if (maker.open) openMaker(maker.source, maker.station, maker.name); });
  on("make-play", function () {
    if (!maker.songs.length) return;
    api.playback.playTracks(songTracks(maker.songs), 0, { name: trim(maker.name) || suggestedName(maker.source, maker.station, Date.now()), source: "live-radio" });
  });
  on("play-made", function (d) {
    var ids = rowIds(d);
    var songs = maker.songs.filter(function (s, i) { return ids.indexOf("made:" + i) >= 0; });
    if (songs.length) api.playback.playTracks(songTracks(songs), 0);
  });
  on("close-maker", function () { closeMaker(); render(); });
  on("set-country", function (d) {
    setCountry(trim(d && d.value));
    search(false);
    loadRegions();
  });
  // Not trimmed: the directory finds a region by its name as listed.
  on("set-region", function (d) { filters.region = String((d && d.value) || ""); search(false); });
  on("set-language", function (d) { setLanguage(trim(d && d.value)); search(false); });
  on("set-quality", function (d) { filters.minBitrate = trim(d && d.value); search(false); });
  on("clear-filters", function () {
    filters.genre = "";
    filters.minBitrate = "";
    setCountry("");
    setLanguage("");
    search(false);
  });
  on("set-order", function (d) { filters.order = trim(d && d.value) || "clickcount"; search(false); });
  on("retry", function () { search(results.stations.length > 0); loadMenus(); });
  on("more", function () { if (!results.loading) search(true); });
  on("play-station", function (d) {
    var station = findStation(rowIds(d)[0]) || stationByUrl(d);
    if (station) play(station);
  });
  on("favorite", withStation(function (s) { setFavorite(s, true); }));
  on("unfavorite", withStation(function (s) { setFavorite(s, false); }));
  on("edit", withStation(openEdit));
  // Typing must not re-render here either.
  on("edit-name", function (d) { if (edit) edit.name = (d && d.value) || ""; });
  on("edit-note", function (d) { if (edit) edit.note = (d && d.value) || ""; });
  on("edit-name:submit", function (d) { if (edit) { edit.name = (d && d.value) || ""; saveEdit(); } });
  on("edit-save", saveEdit);
  on("edit-cancel", function () { edit = null; render(); });
  on("arrange", function () { arranging = true; render(); });
  on("set-fav-order", function (d) {
    favOrder = trim(d && d.value) === "listened" ? "listened" : "yours";
    if (favOrder === "listened") arranging = false;
    save("favoritesOrder", favOrder);
    render();
  });
  on("top-month", function () { topMonthOnly = true; render(); });
  on("top-all", function () { topMonthOnly = false; render(); });
  on("ask-clear-stats", function () { confirmClearStats = true; render(); });
  on("cancel-clear-stats", function () { confirmClearStats = false; render(); });
  on("clear-stats", function () {
    stats = {};
    confirmClearStats = false;
    listen = { id: null, at: 0, lastAt: 0, session: 0, counted: false };
    saveStats(false);
    render();
  });
  on("arrange-done", function () { arranging = false; render(); });
  on("move-top", withStation(function (s) { moveFavorite(s, "top"); }));
  on("move-up", withStation(function (s) { moveFavorite(s, "up"); }));
  on("move-down", withStation(function (s) { moveFavorite(s, "down"); }));
  // Typing must not re-render: the host's input owns the text meanwhile.
  on("form-url", function (d) { form.url = (d && d.value) || ""; });
  on("form-name", function (d) { form.name = (d && d.value) || ""; });
  on("form-url:submit", function (d) { form.url = (d && d.value) || ""; addOwn(); });
  on("form-name:submit", function (d) { form.name = (d && d.value) || ""; addOwn(); });
  on("add-own", addOwn);
  on("ask-clear", function () { confirmClear = true; render(); });
  on("cancel-clear", function () { confirmClear = false; render(); });
  on("clear-heard", function () { heard = []; confirmClear = false; save("heard", heard); render(); });
  on("play-heard", function (d) {
    var ids = rowIds(d);
    var songs = heard.filter(function (h) { return ids.indexOf("heard:" + h.at) >= 0; }).map(function (h) {
      return { title: h.title, artist_name: h.artist, kind: "audio" };
    });
    if (songs.length) api.playback.playTracks(songs, 0);
  });
}

// ---------------------------------------------------------------------------
// Assistant tools: the same stations for an AI assistant driving Vibo (its
// control API / MCP). Each tool is declared in manifest.json
// (`contributes.assistant`); the ones that only read say `readOnly`.
// ---------------------------------------------------------------------------

var TOOL_LIMIT = 20;
var TOOL_ON_AIR_WAIT_MS = 4000;
var SEARCH_ON_AIR_WAIT_MS = 2000;
var TOOL_MAX = 50;

/** A station as a model reads it: what it is, how to name it back, nothing empty. */
function stationForAssistant(station) {
  var fav = favoriteOf(station);
  var out = { id: station.id, name: station.name, url: station.url, favorite: !!fav };
  if (fav && fav.note) out.note = fav.note;
  var heardFor = stats[station.id];
  if (heardFor && heardFor.secs >= 60) {
    out.listenedMinutes = Math.round(heardFor.secs / 60);
    out.listens = heardFor.listens || 0;
  }
  if (station.homepage) out.homepage = station.homepage;
  if (station.country) out.country = station.country;
  if (station.tags && station.tags.length) out.tags = station.tags;
  if (station.codec) out.codec = station.codec;
  if (station.bitrate) out.bitrateKbps = station.bitrate;
  if (station.listenersToday) out.listenersToday = station.listenersToday;
  if (station.offline) out.offline = formatOffline(station.workedAt, Date.now());
  var song = onAirFor(station, Date.now());
  if (song) out.onAir = { artistName: song.artist, title: song.title };
  return out;
}

/** Stations a tool answered with, so a later call can name them by id. */
function remember(stations) {
  offered = dedupe(stations.concat(offered)).slice(0, MAX_OFFERED);
}

function toolLimit(value) {
  var n = typeof value === "number" && isFinite(value) ? Math.floor(value) : TOOL_LIMIT;
  return Math.max(1, Math.min(TOOL_MAX, n));
}

/** A station known here by its exact address, or null. */
function knownAt(url) {
  return favorites.concat(recents, results.stations, airStations(), air.found.stations, suggested(), shelfPicks, offered, playing ? [playing] : [])
    .filter(function (s) { return stationUrls(s).indexOf(url) >= 0; })[0] || null;
}

/** The station a tool call names, by `id` (from another tool) or `url`. */
function toolStation(args) {
  var id = trim(args && args.id);
  if (id) {
    var hit = findStation(id);
    if (!hit) throw new Error("No station with id \"" + id + "\" is known here; find it with find_stations or list_stations first, or pass its url.");
    return hit;
  }
  var url = trim(args && args.url);
  if (!url) throw new Error("Name the station by id (from find_stations, list_stations or suggest_stations) or by url.");
  if (!isHttp(url)) throw new Error("url must be an http:// or https:// stream address.");
  return knownAt(url) || stationByUrl({ url: url, name: args.name });
}

async function findStationsTool(args) {
  args = args || {};
  var limit = toolLimit(args.limit);
  var offset = typeof args.offset === "number" && args.offset > 0 ? Math.floor(args.offset) : 0;
  var order = trim(args.order) || "clickcount";
  if (!ORDERS.some(function (o) { return o.value === order; })) {
    throw new Error("order must be one of: " + ORDERS.map(function (o) { return o.value; }).join(", "));
  }
  var country = trim(args.country).toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) throw new Error("country is a two-letter ISO 3166-1 code, e.g. \"GR\" or \"US\".");
  var region = trim(args.region);
  if (region && !country) throw new Error("region needs a country, e.g. country \"DE\" with region \"Bayern\".");
  var language = trim(args.language).toLowerCase();
  if (/^[a-z]{1,3}([-_]|$)/.test(language) && SHORT_LANGUAGES.indexOf(language) < 0) throw new Error("language is a language's English name, e.g. \"greek\", not a code.");
  var minBitrate = args.minBitrateKbps === undefined || args.minBitrateKbps === null ? "" : args.minBitrateKbps;
  if (minBitrate !== "" && !(typeof minBitrate === "number" && isFinite(minBitrate) && minBitrate > 0)) {
    throw new Error("minBitrateKbps must be a number above 0, e.g. 192.");
  }
  var q = {
    query: trim(args.query), genre: trim(args.genre).toLowerCase(), country: country, region: region, language: language,
    minBitrate: minBitrate === "" ? "" : Math.ceil(minBitrate), order: order, similar: null
  };
  var like = null;
  if (trim(args.similarTo)) {
    like = toolStation({ id: args.similarTo });
    if (!like.tags || !like.tags.length) throw new Error("\"" + like.name + "\" has no tags to find similar stations by.");
    q.similar = { id: like.id, tags: like.tags.slice(0, 2) };
  }
  // One more than asked, so the station itself can be left out of "similar".
  var rows = await directory(searchPath(q, offset, limit + 1));
  if (like && q.similar.tags.length > 1 && (Array.isArray(rows) ? rows.length : 0) < SIMILAR_MIN) {
    q.similar.tags = q.similar.tags.slice(0, 1);
    rows = await directory(searchPath(q, offset, limit + 1));
  }
  var found = toStations(rows).filter(function (s) { return !like || !sameStation(like)(s); });
  var more = Array.isArray(rows) && rows.length === limit + 1;
  found = found.slice(0, limit);
  remember(found);
  used();
  await onAirWithin(TOOL_ON_AIR_WAIT_MS);
  var out = { stations: found.map(stationForAssistant), more: more };
  if (like) out.similarBy = q.similar.tags;
  if (more) out.nextOffset = offset + limit;
  return out;
}

async function listStationsTool() {
  try {
    await refreshSaved();
  } catch (e) {
    console.error("Couldn't refresh your stations for the assistant:", e);
  }
  used();
  await onAirWithin(TOOL_ON_AIR_WAIT_MS);
  var now = currentStation();
  return {
    playing: now ? stationForAssistant(now) : null,
    // In the user's order: the first ones lead Favorite Radios on Home.
    favorites: favorites.map(stationForAssistant),
    recent: recents.filter(function (s) { return !isFavorite(s); }).map(stationForAssistant),
    // By time listened on this device, all time, with this month's minutes.
    mostListened: topListened(stats, null, 10).map(function (id) {
      var out = stationForAssistant(listenedStation(id));
      out.minutesThisMonth = Math.round(listenedSecs(stats[id], monthKey(Date.now())) / 60);
      return out;
    })
  };
}

async function suggestStationsTool() {
  await loadSuggestions(false);
  if (suggest.error && !suggest.groups.length && !suggest.popular.length) throw new Error(suggest.error);
  var own = favorites.concat(recents);
  var fresh = function (list, max) {
    return list.filter(function (s) { return !own.some(sameStation(s)); }).slice(0, max);
  };
  var groups = suggest.groups.map(function (g) {
    return { genre: g.tag, why: g.why, stations: fresh(g.stations, SUGGEST_PER_TAG) };
  }).filter(function (g) { return g.stations.length; });
  var popular = fresh(suggest.popular, SUGGEST_POPULAR);
  remember(groups.reduce(function (all, g) { return all.concat(g.stations); }, []).concat(popular));
  return {
    forYou: groups.map(function (g) { return { genre: g.genre, why: g.why, stations: g.stations.map(stationForAssistant) }; }),
    popular: { label: suggest.popularLabel || "Popular today", stations: popular.map(stationForAssistant) }
  };
}

var WHEN = { now: "now", week: "plays", any: "both" };

async function findStationsPlayingTool(args) {
  args = args || {};
  var query = trim(args.query);
  if (!songQueryOk(query)) throw new Error("query needs a song title, an artist, or both (at least two letters).");
  var when = trim(args.when) || "any";
  if (!WHEN[when]) throw new Error("when must be one of: now, week, any.");
  used();
  var found = mixMatches(await stationsPlaying(WHEN[when], query), toolLimit(args.limit));
  remember(found);
  return {
    stations: found.map(function (s) {
      var m = s.match;
      var match = { artistName: m.artist, title: m.title, onAirNow: m.onAir };
      if (!m.onAir && m.at) match.lastPlayed = new Date(m.at).toISOString();
      if (m.plays) match.playsThisWeek = m.plays;
      if (m.now) match.stationNowPlaying = { artistName: m.now.artist, title: m.now.title };
      return withFields(stationForAssistant(s), { match: match });
    }),
    coverage: when === "now"
      ? "About 500 of the most played directory stations, plus ones people listened to in the last minutes."
      : "About 500 of the most played directory stations; history is kept 7 days."
  };
}

async function onAirNowTool(args) {
  args = args || {};
  var sort = trim(args.sort) || "recent";
  if (!AIR_SORTS.some(function (o) { return o.value === sort; })) {
    throw new Error("sort must be one of: " + AIR_SORTS.map(function (o) { return o.value; }).join(", "));
  }
  used();
  await loadAir(false);
  if (air.error && !air.rows.length) throw new Error(air.error);
  var hits = filterAir(air.rows, trim(args.query), trim(args.genre), sort);
  var picked = hits.slice(0, toolLimit(args.limit));
  remember(picked.map(function (e) { return e.station; }));
  return {
    total: hits.length,
    stations: picked.map(function (e) {
      var out = stationForAssistant(e.station);
      out.onAir = { artistName: e.song.artist, title: e.song.title };
      if (e.song.since) out.onAir.since = new Date(e.song.since).toISOString();
      return out;
    }),
    coverage: "About 500 of the most played directory stations, those whose stream names a song now."
  };
}

async function stationPlaylistTool(args) {
  args = args || {};
  var station = toolStation(args);
  if (!station.uuid) {
    var listed = await listedAt(stationUrls(station));
    if (!listed) throw new Error("\"" + station.name + "\" isn't in the Radio Browser directory, so its playlist isn't known.");
    station = withFields(listed, { url: station.url });
  }
  var before = trim(args.before);
  if (before && isNaN(Date.parse(before))) throw new Error("before is an ISO 8601 time, from a previous answer's nextBefore.");
  used();
  var page = await stationHistory(station.uuid, before || null, toolLimit(args.limit));
  remember([station]);
  var out = {
    station: stationForAssistant(station),
    followed: page.followed,
    plays: page.plays.map(function (p) {
      return { artistName: p.artist, title: p.title, playedAt: p.at ? new Date(p.at).toISOString() : null };
    }),
    more: page.more
  };
  if (page.more && page.before) out.nextBefore = page.before;
  if (!page.followed) {
    out.note = "The radio service keeps no history for this station; onAirNow is all it knows.";
    try {
      var now = await stationNow(station.uuid);
      if (now) out.onAirNow = { artistName: now.artist, title: now.title };
    } catch (e) {
      console.error("Couldn't ask what the station is playing for the assistant:", e);
    }
  }
  return out;
}

function songsHeardTool(args) {
  args = args || {};
  var limit = toolLimit(args.limit);
  var station = trim(args.station).toLowerCase();
  var songs = station ? heard.filter(function (h) { return trim(h.station).toLowerCase() === station; }) : heard;
  return {
    total: songs.length,
    songs: songs.slice(0, limit).map(function (h) {
      return { title: h.title, artistName: h.artist, station: h.station, heardAt: new Date(h.at).toISOString() };
    })
  };
}

function playStationTool(args) {
  var station = toolStation(args);
  play(station);
  return { playing: stationForAssistant(station) };
}

async function setFavoriteTool(args) {
  args = args || {};
  if (typeof args.favorite !== "boolean") throw new Error("favorite must be true (add) or false (remove).");
  var url = trim(args.url);
  var station;
  if (!trim(args.id) && url && args.favorite && !knownAt(url)) {
    if (!isHttp(url)) throw new Error("url must be an http:// or https:// stream address.");
    try {
      station = await stationAt(url, args.name);
    } catch (e) {
      console.error("Couldn't add the station for the assistant:", e);
      throw new Error("Couldn't read a stream address from that playlist file; pass the station's direct stream address.");
    }
  } else {
    station = toolStation(args);
  }
  var was = isFavorite(station);
  if (was !== args.favorite) setFavorite(station, args.favorite);
  return { station: stationForAssistant(station), changed: was !== args.favorite };
}

function editFavoriteTool(args) {
  args = args || {};
  var station = favoriteOf(toolStation(args));
  if (!station) throw new Error("That station isn't one of the user's favorites; add it with set_favorite first.");
  var position = args.position === undefined || args.position === null || args.position === "" ? null : trim(args.position);
  if (position !== null && position !== "top" && position !== "bottom") {
    if (!/^[1-9][0-9]*$/.test(position)) throw new Error("position is \"top\", \"bottom\" or a place counted from 1, e.g. \"3\".");
    position = Number(position);
  }
  if (args.name !== undefined && typeof args.name !== "string") throw new Error("name must be a string (empty gives back the directory's name).");
  if (args.note !== undefined && typeof args.note !== "string") throw new Error("note must be a string (empty removes it).");
  if (args.note !== undefined && String(args.note).length > MAX_NOTE) throw new Error("note is at most " + MAX_NOTE + " characters.");
  var changes = {};
  if (args.name !== undefined) changes.name = args.name;
  if (args.note !== undefined) changes.note = args.note;
  if (changes.name !== undefined || changes.note !== undefined) editFavorite(station, changes);
  if (position !== null) moveFavorite(favoriteOf(station), position);
  var now = favoriteOf(station);
  return { station: stationForAssistant(now), position: favorites.indexOf(now) + 1, of: favorites.length };
}

function registerTools() {
  if (!api.assistant || typeof api.assistant.onTool !== "function") return;
  var tools = {
    find_stations: findStationsTool,
    list_stations: listStationsTool,
    suggest_stations: suggestStationsTool,
    find_stations_playing: findStationsPlayingTool,
    on_air_now: onAirNowTool,
    station_playlist: stationPlaylistTool,
    songs_heard: songsHeardTool,
    play_station: playStationTool,
    set_favorite: setFavoriteTool,
    edit_favorite: editFavoriteTool
  };
  Object.keys(tools).forEach(function (name) {
    var off = api.assistant.onTool(name, async function (args) { return tools[name](args); });
    if (typeof off === "function") unsubs.push(off);
  });
}

async function load(key, fallback) {
  try {
    var value = await api.storage.get(key);
    return Array.isArray(fallback) ? (Array.isArray(value) ? value : fallback) : (value || fallback);
  } catch (e) {
    console.error("Failed to read " + key + ":", e);
    return fallback;
  }
}

async function activate(hostApi) {
  api = hostApi;
  registerActions();
  var saved = savedOn() ? await loadSavedFavorites() : null;
  if (saved) {
    try {
      favorites = await moveFavoritesToSaved(saved);
    } catch (e) {
      console.error("Couldn't move your favorites to saved items:", e);
      favorites = saved;
    }
    if (typeof api.saved.onChanged === "function") {
      unsubs.push(api.saved.onChanged(SAVED_FAVORITES, function () {
        reloadFavorites().catch(function (e) { console.error("Couldn't reload your favorites:", e); });
      }));
    }
  } else {
    favorites = sortFavorites(await load("favorites", []));
  }
  recents = await load("recents", []);
  heard = await load("heard", []);
  filters.country = await load("country", "");
  filters.language = await load("language", "");
  shelfPicks = await load("suggested", []);
  var savedStats = await load("listening", {});
  stats = savedStats && typeof savedStats === "object" && !Array.isArray(savedStats) ? savedStats : {};
  favOrder = (await load("favoritesOrder", "yours")) === "listened" ? "listened" : "yours";
  foldKnownStats();
  listenTimer = setInterval(tickListening, LISTEN_TICK_MS);
  if (listenTimer && typeof listenTimer.unref === "function") listenTimer.unref();

  if (typeof api.playback.onStreamTitle === "function") unsubs.push(api.playback.onStreamTitle(onStreamTitle));
  if (typeof api.playback.onQueueChanged === "function") {
    unsubs.push(api.playback.onQueueChanged(function () {
      updatePlaying();
      // A worker's getCurrentTrack is a snapshot pushed every 250ms, so it can
      // still name the previous entry when the change arrives: look again.
      setTimeout(updatePlaying, 400);
    }));
  }
  if (typeof api.playback.onStationHistory === "function") unsubs.push(api.playback.onStationHistory(stationPlaysBefore));
  if (typeof api.playback.onOpenStation === "function") unsubs.push(api.playback.onOpenStation(openStations));
  if (api.contextMenu && typeof api.contextMenu.onAction === "function") {
    api.contextMenu.onAction(MENU_ADD, function (target) {
      var station = stationFromTarget(target);
      if (station) setFavorite(station, true);
    });
    api.contextMenu.onAction(MENU_REMOVE, function (target) {
      var station = stationFromTarget(target);
      if (station) setFavorite(station, false);
    });
    api.contextMenu.onAction(MENU_EDIT, function (target) {
      used();
      var station = favoriteOf(stationFromTarget(target));
      if (!station) return;
      openEdit(station);
      if (api.ui && typeof api.ui.navigateToView === "function") api.ui.navigateToView(VIEW);
    });
    api.contextMenu.onAction(MENU_ARTIST, function (target) {
      var artist = artistOfTarget(target);
      if (!artist) return;
      used();
      openOnAir(artist);
      if (api.ui && typeof api.ui.navigateToView === "function") api.ui.navigateToView(VIEW);
    });
    api.contextMenu.onAction(MENU_PLAYLIST, function (target) {
      used();
      showPlaylistOf(stationFromTarget(target)).catch(function (e) {
        console.error("Couldn't open what the station played:", e);
      });
    });
  }
  registerMenu();
  registerTools();
  playing = currentStation();

  unsubs.push(api.home.onFetchShelf("favorites", async function (limit) {
    used();
    if (!favorites.length) return { status: "empty" };
    return shelfAnswer(favorites, limit);
  }));

  unsubs.push(api.home.onFetchShelf("suggested", async function (limit) {
    used();
    if (!shelfPicks.length) {
      var waited = loadSuggestions(false);
      await Promise.race([waited, new Promise(function (r) { setTimeout(r, SHELF_WAIT_MS); })]);
    }
    // A station starred since the picks were drawn is in Favorites now.
    var list = shelfPicks.filter(function (s) { return !isFavorite(s); });
    if (!list.length) return { status: "empty" };
    return shelfAnswer(list, limit);
  }));

  unsubs.push(api.home.onFetchShelf(PLAYLISTS_SHELF, async function (limit) {
    var cards = playlistCards(limit);
    return cards.length ? { status: "ok", items: cards } : { status: "empty" };
  }));
  unsubs.push(api.home.onResolvePlay(PLAYLISTS_SHELF, function (item) { used(); return playCard(item); }));
  unsubs.push(api.home.onItemClick(PLAYLISTS_SHELF, function (item) {
    used();
    var card = cardSource(item);
    closePlaylist();
    openMaker(card.source, card.station);
    if (api.ui && typeof api.ui.navigateToView === "function") api.ui.navigateToView(VIEW);
  }));

  unsubs.push(api.search.onQuery("stations", async function (query, limit) {
    used();
    try {
      // Your own stations first: a station you added by its address is in no
      // directory, and this is how an assistant plays one without extra rights.
      var needle = trim(query).toLowerCase();
      var own = needle ? favorites.concat(recents).filter(function (s) {
        return s.name.toLowerCase().indexOf(needle) >= 0 || (s.note || "").toLowerCase().indexOf(needle) >= 0;
      }) : [];
      var listed = [];
      try {
        listed = toStations(await directory(searchPath({ query: trim(query), order: "clickcount" }, 0, Math.max(limit || 10, 10))));
      } catch (e) {
        if (!own.length) throw e;
        console.error("Station search failed; answering with your own stations:", e);
      }
      var found = dedupe(own.concat(listed));
      if (!found.length) return { status: "empty" };
      remember(found);
      await onAirWithin(SEARCH_ON_AIR_WAIT_MS);
      return {
        status: "ok",
        tracks: found.slice(0, limit || 10).map(function (s) {
          var t = toTrack(s);
          t.snippet = subtitle(s);
          return t;
        })
      };
    } catch (e) {
      console.error("Station search failed:", e);
      return { status: "error", message: "Couldn't reach the station directory" };
    }
  }));

  // Stations by what they play: on air now first, then this week's plays,
  // keeping room for both.
  unsubs.push(api.search.onQuery("airplay", async function (query, limit) {
    used();
    if (!songQueryOk(query)) return { status: "empty" };
    try {
      var found = await stationsPlaying("both", query);
      if (!found.length) return { status: "empty" };
      remember(found);
      var now = Date.now();
      return {
        status: "ok",
        tracks: mixMatches(found, limit || 10).map(function (s) {
          var t = toTrack(s);
          t.snippet = describeMatch(s.match, now);
          return t;
        })
      };
    } catch (e) {
      console.error("Airplay search failed:", e);
      return { status: "error", message: e && e.busy ? "The radio service is busy; try again in a minute" : "Couldn't reach the radio service" };
    }
  }));

  render();
  refreshSaved();
  loadSuggestions(false);
}

function deactivate() {
  if (listenTimer) clearInterval(listenTimer);
  listenTimer = null;
  if (statsDirty && api) saveStats(false);
  unsubs.forEach(function (off) { if (typeof off === "function") off(); });
  unsubs = [];
  closeMaker();
  results.seq++;
  air.seq++;
  air.found.seq++;
  if (air.foundTimer) clearTimeout(air.foundTimer);
  air.foundTimer = null;
  pendingAir = null;
  suggest.seq++;
  suggest.loading = false;
  pendingSuggestions = null;
  if (onAirTimer) clearTimeout(onAirTimer);
  onAirTimer = null;
  pendingOnAir = null;
  titleGen++;
  titlesWaiting = 0;
  titleChain = Promise.resolve();
  api = null;
}

return {
  activate: activate,
  deactivate: deactivate,
  _toStation: toStation,
  _airEntries: airEntries,
  _filterAir: filterAir,
  _airGenres: airGenres,
  _toStations: toStations,
  _describe: describe,
  _formatListeners: formatListeners,
  _listenersToday: listenersToday,
  _formatOffline: formatOffline,
  _version: VERSION,
  _searchPath: searchPath,
  _languageOptions: languageOptions,
  _regionOptions: regionOptions,
  _isPlaylistUrl: isPlaylistUrl,
  _firstStreamUrl: firstStreamUrl,
  _playlistEntries: playlistEntries,
  _differentStations: differentStations,
  _addHeard: addHeard,
  _formatWhen: formatWhen,
  _compareVersions: compareVersions,
  _tagKey: tagKey,
  _directoryTagIndex: directoryTagIndex,
  _tasteTags: tasteTags,
  _onAirIndex: onAirIndex,
  _songMatches: songMatches,
  _stationMatches: stationMatches,
  _mixMatches: mixMatches,
  _airSearchList: airSearchList,
  _describeMatch: describeMatch,
  _formatAgo: formatAgo,
  _songQueryOk: songQueryOk,
  _firstCreditedArtist: firstCreditedArtist,
  _artistOfTarget: artistOfTarget,
  _songSearchPath: songSearchPath,
  _sortFavorites: sortFavorites,
  _placeAt: placeAt,
  _cleanNote: cleanNote,
  _noteLine: noteLine,
  _addListening: addListening,
  _foldStats: foldStats,
  _topListened: topListened,
  _listenedSecs: listenedSecs,
  _formatListened: formatListened,
  _monthKey: monthKey,
  _tickListening: tickListening,
  _songKey: songKey,
  _dropSlogans: dropSlogans,
  _mixSongs: mixSongs,
  _pickStations: pickStations,
  _suggestedName: suggestedName
};
