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
var VERSION = "0.4.0";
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

// Radio Browser's most used tags are a mix of genres, countries and regions
// ("south-america", "usa"), so the genre list is chosen by hand.
var GENRES = [
  "ambient", "blues", "chillout", "christmas", "classical", "classic rock", "country", "dance",
  "disco", "drum and bass", "electronic", "folk", "funk", "hip hop", "house", "indie", "jazz",
  "latin", "lounge", "metal", "news", "oldies", "pop", "punk", "reggae", "rock", "soul",
  "sports", "talk", "techno", "trance", "world music", "80s", "90s"
];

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
  var codec = trim(row.codec);
  return {
    id: trim(row.stationuuid) || url,
    uuid: trim(row.stationuuid) || null,
    name: name,
    url: url,
    image: isHttp(favicon) ? favicon : null,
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

var FRESH_FIELDS = ["listenersToday", "offline", "workedAt"];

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

function toTrack(station) {
  return {
    path: station.url,
    title: station.name,
    artist_name: null,
    album_title: null,
    duration_secs: null,
    image_url: station.image,
    kind: "audio",
    is_live: true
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
  return "/json/stations/search?" + q.join("&");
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
var tab = "stations";
// `similar` ({ id, name, tags }) replaces name and genre with "stations like
// this one" until the user searches or picks a genre.
var filters = { query: "", country: "", genre: "", order: "clickcount", similar: null };
var refreshedAt = 0;
// `seq` outdates answers to a search the user has already changed.
var results = { stations: [], offset: 0, more: false, loading: false, error: null, started: false, seq: 0 };
var form = { open: false, name: "", url: "", busy: false, error: null };
// Home's suggestions. `groups` are `{ tag, label, why, stations }`; the
// stations are kept whole and favorites are left out when drawn, so starring
// one moves it up into Favorites without asking the directory again.
var suggest = { at: 0, loading: false, error: null, groups: [], popular: [], popularLabel: "", seq: 0 };
var tagIndex = null;
// What Vibo's Home shelf shows while there are no favorites: the last
// suggestions, saved, so the shelf has an answer at once after a restart.
var shelfPicks = [];
// The shelf's fetch should answer within the host's 5s budget.
var SHELF_WAIT_MS = 4000;
var confirmClear = false;
// The station Vibo is playing (a queue entry with `is_live`), or null. Shown
// at the top of Home so it can be starred without hunting for it.
var playing = null;
// Vibo's track menus: a station (queue row, player bar) gets Add / Remove
// from favorites. Two items, filtered by stream address, because the host
// builds a menu without asking the plugin anything.
var MENU_ADD = "menu-favorite";
var MENU_REMOVE = "menu-unfavorite";
// Old addresses kept per station after the directory moved it.
var MAX_FORMER_URLS = 3;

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

async function search(append) {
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
      return search(false);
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
  } catch (e) {
    if (seq !== suggest.seq) return;
    console.error("Couldn't load suggested stations:", e);
    suggest.error = "Couldn't reach the station directory for suggestions.";
  }
  suggest.loading = false;
  render();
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
  return favorites.concat(recents, results.stations, suggested(), shelfPicks, playing ? [playing] : [], offered).filter(function (s) { return s.id === id; })[0] || null;
}

/** The station the host's own list asks to play: `url`, and `name` / `image` in
 *  case it isn't known here any more (the plugin restarted since). */
function stationByUrl(data) {
  var url = trim(data && data.url);
  if (!isHttp(url)) return null;
  return favorites.concat(recents, results.stations, suggested(), shelfPicks, offered).filter(function (s) { return stationUrls(s).indexOf(url) >= 0; })[0] || {
    id: url, uuid: null, name: trim(data.name) || url, url: url, image: isHttp(trim(data.image)) ? trim(data.image) : null,
    country: null, tags: [], codec: null, bitrate: null
  };
}

function play(station) {
  api.playback.playTracks([toTrack(station)], 0, { name: station.name, coverUrl: station.image, source: "live-radio" });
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

function setFavorite(station, on) {
  var gone = favorites.filter(sameStation(station));
  favorites = favorites.filter(function (s) { return !sameStation(station)(s); });
  var added = null;
  if (on) {
    // Starring it again keeps its place in the list.
    added = withFields(station, { addedAt: gone[0] && gone[0].addedAt ? gone[0].addedAt : Date.now() });
    favorites = favorites.concat([added]);
  }
  storeFavorites(gone.filter(function (s) { return !added || s.id !== added.id; }), added ? [added] : []);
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

/** The saved favorites, in the order they were starred. */
function fromSaved(items) {
  return (Array.isArray(items) ? items : [])
    .filter(function (i) { return i && i.value && isHttp(trim(i.value.url)) && trim(i.value.name); })
    .map(function (i) { return withFields(i.value, { id: i.key }); })
    .sort(function (a, b) { return (a.addedAt || 0) - (b.addedAt || 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0); });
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
}

/** The station a menu target names: one known here, else one made from it. */
function stationFromTarget(target) {
  return stationByUrl({ url: target && target.stationUrl, name: target && target.title, image: target && target.imageUrl });
}

/** What Vibo is playing, as a station, or null when it isn't a station. */
function currentStation() {
  var t = api && typeof api.playback.getCurrentTrack === "function" ? api.playback.getCurrentTrack() : null;
  if (!t || t.is_live !== true || !isHttp(trim(t.path))) return null;
  return stationByUrl({ url: t.path, name: t.title, image: t.image_url });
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
  var update = function (list) {
    return list.map(function (s) {
      var f = s.uuid && fresh[s.uuid];
      if (!f) return s;
      // A name the user typed when adding the station stays theirs.
      if (s.ownName) f = withFields(f, { name: s.name, ownName: true });
      if (s.addedAt) f = withFields(f, { addedAt: s.addedAt });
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

function showSimilar(station) {
  if (!station.tags || !station.tags.length) return;
  filters.similar = { id: station.id, name: station.name, tags: station.tags.slice(0, 2) };
  filters.query = "";
  filters.genre = "";
  tab = "discover";
  confirmClear = false;
  search(false);
  loadCountries();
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
    image: null, country: null, tags: [], codec: null, bitrate: null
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
// View
// ---------------------------------------------------------------------------

function stationRow(station) {
  return {
    id: station.id,
    title: station.name,
    subtitle: describe(station),
    imageUrl: station.image || undefined,
    path: station.url,
    kind: "audio",
    isLive: true,
    action: "play-station",
    actions: ["play-station", isFavorite(station) ? "unfavorite" : "favorite"]
      .concat(station.tags && station.tags.length ? ["similar"] : [])
  };
}

function stationList(stations) {
  return {
    type: "track-row-list",
    items: stations.map(stationRow),
    selectable: true,
    selectionMode: "single",
    artwork: "cached",
    actions: [
      { id: "play-station", label: "Play", icon: "▶" },
      { id: "favorite", label: "Add to favorites", icon: "☆" },
      { id: "unfavorite", label: "Remove from favorites", icon: "★" },
      { id: "similar", label: "More like this", icon: "≈" }
    ]
  };
}

function column(children) {
  return { type: "layout", direction: "vertical", children: children };
}

var MAX_SHELF = 20;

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

function homeTab() {
  var out = [];
  if (playing) out.push({ type: "section", title: "Now playing", children: [stationList([playing])] });
  var addButton = { label: "Add a station\u2026", action: "open-add" };
  if (favorites.length) {
    out.push({ type: "section", title: "Favorites", children: [stationList(favorites), { type: "toolbar", buttons: [addButton] }] });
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
  var others = recents.filter(function (s) { return !isFavorite(s); });
  if (others.length) out.push({ type: "section", title: "Recently played", children: [stationList(others)] });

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

function discoverTab() {
  var option = function (g) { return { value: g, label: g.charAt(0).toUpperCase() + g.slice(1) }; };
  var out = [
    { type: "search-input", placeholder: "Search stations by name", action: "search", value: filters.query, submitOnly: true, buttonLabel: "Search" },
    {
      type: "layout",
      direction: "horizontal",
      children: [
        { type: "select", label: "Genre", action: "set-genre", value: filters.genre, options: [{ value: "", label: "Any genre" }]
          .concat((filters.genre && GENRES.indexOf(filters.genre) < 0 ? [filters.genre] : []).concat(GENRES).map(option)) },
        { type: "select", label: "Country", action: "set-country", value: filters.country, options: [{ value: "", label: "Any country" }].concat(countries) },
        { type: "select", label: "Sort by", action: "set-order", value: filters.order, options: ORDERS }
      ]
    }
  ];
  if (filters.similar) {
    out.push({
      type: "toolbar",
      buttons: [{ label: "Show all stations", action: "clear-similar" }],
      status: "Stations like \u201c" + filters.similar.name + "\u201d: " + filters.similar.tags.join(", ")
    });
  }
  if (results.stations.length) out.push(stationList(results.stations));
  if (results.error) {
    out.push({ type: "toolbar", buttons: [{ label: "Try again", action: "retry" }], status: results.error, statusVariant: "error" });
  } else if (results.loading) {
    out.push({ type: "loading", message: "Loading stations…" });
  } else if (!results.stations.length) {
    out.push({ type: "text", content: filters.similar
      ? "<p>No other stations share these tags" + (filters.country ? " in this country" : "") + ".</p>"
      : "<p>No stations match. Try another name, genre or country.</p>" });
  } else if (results.more) {
    out.push({ type: "button", label: "Show more", action: "more", variant: "secondary" });
  }
  return out;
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
  var body = tab === "discover" ? discoverTab() : tab === "heard" ? heardTab() : homeTab();
  api.ui.setViewData(VIEW, column([
    {
      type: "tabs",
      tabs: [
        { id: "stations", label: "Home" },
        { id: "discover", label: "Discover" },
        { id: "heard", label: "Songs heard", count: heard.length }
      ],
      activeTab: tab,
      action: "set-tab"
    }
  ].concat(body)), { scrollKey: tab });
}

function openTab(next) {
  tab = next;
  confirmClear = false;
  render();
  if (tab === "discover") {
    if (!results.started) search(false);
    loadCountries();
  } else if (tab === "stations") {
    refreshSaved();
    loadSuggestions(false);
  }
}

// ---------------------------------------------------------------------------
// Host hooks
// ---------------------------------------------------------------------------

function onStreamTitle(change) {
  if (!change || !change.song || !change.station) return;
  var next = addHeard(heard, {
    title: change.song.title,
    artist: change.song.artistName,
    station: change.station.title,
    at: heardAt(change, Date.now())
  });
  if (next === heard) return;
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
  var on = function (id, fn) { api.ui.onAction(id, fn); };
  on("set-tab", function (d) { openTab(d && (d.tabId || d.tab || d.id)); });
  on("open-discover", function () { openTab("discover"); });
  on("open-genre", function (d) {
    var tag = trim(d && (d.tag || (d.data && d.data.tag)));
    if (!tag) return;
    filters.genre = tag;
    filters.query = "";
    filters.similar = null;
    tab = "discover";
    confirmClear = false;
    search(false);
    loadCountries();
  });
  on("retry-suggestions", function () { loadSuggestions(true); });
  on("open-add", function () { form.open = true; form.error = null; render(); });
  on("close-add", function () { if (!form.busy) { form = { open: false, name: "", url: "", busy: false, error: null }; render(); } });
  on("search", function (d) { filters.query = trim(d && d.query); filters.similar = null; search(false); });
  on("set-genre", function (d) { filters.genre = trim(d && d.value); filters.similar = null; search(false); });
  on("clear-similar", function () { filters.similar = null; search(false); });
  on("similar", withStation(showSimilar));
  on("set-country", function (d) {
    filters.country = trim(d && d.value);
    save("country", filters.country);
    suggest.at = 0; // "Popular in …" follows the country
    search(false);
  });
  on("set-order", function (d) { filters.order = trim(d && d.value) || "clickcount"; search(false); });
  on("retry", function () { search(results.stations.length > 0); loadCountries(); });
  on("more", function () { if (!results.loading) search(true); });
  on("play-station", function (d) {
    var station = findStation(rowIds(d)[0]) || stationByUrl(d);
    if (station) play(station);
  });
  on("favorite", withStation(function (s) { setFavorite(s, true); }));
  on("unfavorite", withStation(function (s) { setFavorite(s, false); }));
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
var TOOL_MAX = 50;

/** A station as a model reads it: what it is, how to name it back, nothing empty. */
function stationForAssistant(station) {
  var out = { id: station.id, name: station.name, url: station.url, favorite: isFavorite(station) };
  if (station.country) out.country = station.country;
  if (station.tags && station.tags.length) out.tags = station.tags;
  if (station.codec) out.codec = station.codec;
  if (station.bitrate) out.bitrateKbps = station.bitrate;
  if (station.listenersToday) out.listenersToday = station.listenersToday;
  if (station.offline) out.offline = formatOffline(station.workedAt, Date.now());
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
  return favorites.concat(recents, results.stations, suggested(), shelfPicks, offered, playing ? [playing] : [])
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
  var q = { query: trim(args.query), genre: trim(args.genre).toLowerCase(), country: country, order: order, similar: null };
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
  var now = currentStation();
  return {
    playing: now ? stationForAssistant(now) : null,
    favorites: favorites.map(stationForAssistant),
    recent: recents.filter(function (s) { return !isFavorite(s); }).map(stationForAssistant)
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

function registerTools() {
  if (!api.assistant || typeof api.assistant.onTool !== "function") return;
  var tools = {
    find_stations: findStationsTool,
    list_stations: listStationsTool,
    suggest_stations: suggestStationsTool,
    songs_heard: songsHeardTool,
    play_station: playStationTool,
    set_favorite: setFavoriteTool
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
    favorites = await load("favorites", []);
  }
  recents = await load("recents", []);
  heard = await load("heard", []);
  filters.country = await load("country", "");
  shelfPicks = await load("suggested", []);

  if (typeof api.playback.onStreamTitle === "function") unsubs.push(api.playback.onStreamTitle(onStreamTitle));
  if (typeof api.playback.onQueueChanged === "function") {
    unsubs.push(api.playback.onQueueChanged(function () {
      updatePlaying();
      // A worker's getCurrentTrack is a snapshot pushed every 250ms, so it can
      // still name the previous entry when the change arrives: look again.
      setTimeout(updatePlaying, 400);
    }));
  }
  if (api.contextMenu && typeof api.contextMenu.onAction === "function") {
    api.contextMenu.onAction(MENU_ADD, function (target) {
      var station = stationFromTarget(target);
      if (station) setFavorite(station, true);
    });
    api.contextMenu.onAction(MENU_REMOVE, function (target) {
      var station = stationFromTarget(target);
      if (station) setFavorite(station, false);
    });
  }
  registerMenu();
  registerTools();
  playing = currentStation();

  unsubs.push(api.home.onFetchShelf("favorites", async function (limit) {
    var list = favorites;
    if (!list.length) {
      // No favorites yet: suggestions, so the shelf is a way in.
      if (!shelfPicks.length) {
        var waited = loadSuggestions(false);
        await Promise.race([waited, new Promise(function (r) { setTimeout(r, SHELF_WAIT_MS); })]);
      }
      list = shelfPicks;
    }
    if (!list.length) return { status: "empty" };
    return {
      status: "ok",
      items: list.slice(0, limit || 20).map(function (s) {
        return { id: s.id, name: s.name, coverUrl: s.image || undefined, subtitle: describe(s), tracks: [toTrack(s)] };
      })
    };
  }));

  unsubs.push(api.search.onQuery("stations", async function (query, limit) {
    try {
      // Your own stations first: a station you added by its address is in no
      // directory, and this is how an assistant plays one without extra rights.
      var needle = trim(query).toLowerCase();
      var own = needle ? favorites.concat(recents).filter(function (s) { return s.name.toLowerCase().indexOf(needle) >= 0; }) : [];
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
      return {
        status: "ok",
        tracks: found.slice(0, limit || 10).map(function (s) {
          var t = toTrack(s);
          t.snippet = describe(s);
          return t;
        })
      };
    } catch (e) {
      console.error("Station search failed:", e);
      return { status: "error", message: "Couldn't reach the station directory" };
    }
  }));

  render();
  refreshSaved();
  loadSuggestions(false);
}

function deactivate() {
  unsubs.forEach(function (off) { if (typeof off === "function") off(); });
  unsubs = [];
  results.seq++;
  suggest.seq++;
  suggest.loading = false;
  pendingSuggestions = null;
  api = null;
}

return {
  activate: activate,
  deactivate: deactivate,
  _toStation: toStation,
  _toStations: toStations,
  _describe: describe,
  _formatListeners: formatListeners,
  _listenersToday: listenersToday,
  _formatOffline: formatOffline,
  _version: VERSION,
  _searchPath: searchPath,
  _isPlaylistUrl: isPlaylistUrl,
  _firstStreamUrl: firstStreamUrl,
  _addHeard: addHeard,
  _formatWhen: formatWhen,
  _compareVersions: compareVersions,
  _tagKey: tagKey,
  _directoryTagIndex: directoryTagIndex,
  _tasteTags: tasteTags
};
