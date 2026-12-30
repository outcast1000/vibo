// The bundled Last.fm plugin is a scrobbler only (2.0.0 — since 2026-12-01
// Last.fm refuses API reads without Pro, error 33). This runs the real bundled
// source against a stub API and pins the host contract it relies on: the
// `track:scrobbled` handler answers a ScrobbleReport for a QueueTrack, error 33
// reads as words, Now Playing posts on `track:started`, and it no longer
// listens to likes (Community owns like sync).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ScrobbleReport } from "../types/plugin";

type Track = { title: string; artist_name: string; album_title?: string; duration_secs?: number };
type Answer = { status?: number; body: unknown };

interface Harness {
  posts: URLSearchParams[];
  scrobbled: ((t: Track) => ScrobbleReport | Promise<ScrobbleReport> | undefined) | null;
  started: ((t: Track) => void) | null;
  likeSubscribed: boolean;
}

/** Any API path the test doesn't care about: a callable that resolves to null. */
function anything(): unknown {
  const fn = () => Promise.resolve(null);
  return new Proxy(fn, { get: (_t, prop) => (prop === "then" ? undefined : anything()) });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

async function load(signedIn: boolean, answer: Answer = { body: {} }): Promise<Harness> {
  const h: Harness = { posts: [], scrobbled: null, started: null, likeSubscribed: false };
  const api = {
    appVersion: "9.9.9",
    env: { get: async () => "test-key" },
    storage: {
      get: async (key: string) => (key === "lastfm_session" && signedIn ? { sessionKey: "sk-test", username: "alice" } : null),
      set: async () => {},
      delete: async () => {},
    },
    network: {
      fetch: async (_url: string, init?: { method?: string; body?: string }) => {
        if (init?.method === "POST" && init.body) h.posts.push(new URLSearchParams(init.body));
        return { status: answer.status ?? 200, json: async () => answer.body };
      },
    },
    playback: {
      onTrackScrobbled: (fn: Harness["scrobbled"]) => { h.scrobbled = fn; return () => {}; },
      onTrackStarted: (fn: Harness["started"]) => { h.started = fn; return () => {}; },
    },
    library: { onLikeChanged: () => { h.likeSubscribed = true; return () => {}; } },
  } as Record<string, unknown>;
  const withFallback = (o: Record<string, unknown>) =>
    new Proxy(o, { get: (t, prop: string) => (prop in t ? t[prop] : anything()) });
  for (const k of Object.keys(api)) {
    const v = api[k];
    if (v && typeof v === "object") api[k] = withFallback(v as Record<string, unknown>);
  }
  const source = readFileSync(resolve(process.cwd(), "src-tauri/plugins/lastfm/index.js"), "utf8");
  const plugin = new Function("api", source)(undefined) as { activate: (api: unknown) => unknown };
  await plugin.activate(withFallback(api));
  for (let i = 0; i < 5; i++) await flush();
  return h;
}

const JOGA: Track = { title: "Jóga", artist_name: "Björk", album_title: "Homogenic", duration_secs: 305.4 };

describe("bundled Last.fm: scrobbling contract", () => {
  it("scrobbles a play and reports it sent", async () => {
    const h = await load(true);
    expect(await h.scrobbled!(JOGA)).toEqual({ status: "sent" });
    expect(h.posts[0].get("method")).toBe("track.scrobble");
    expect(h.posts[0].get("artist")).toBe("Björk");
    expect(h.posts[0].get("duration")).toBe("305");
  });

  it("signed out, skips the play with a message and sends nothing", async () => {
    const h = await load(false);
    const report = await h.scrobbled!(JOGA);
    expect(report?.status).toBe("skipped");
    expect(report?.message).toMatch(/Connect Last\.fm/);
    expect(h.posts).toEqual([]);
  });

  it("says a Pro-required refusal (error 33) in words", async () => {
    const h = await load(true, { status: 403, body: { error: 33, message: "Pro Required" } });
    expect(await h.scrobbled!(JOGA)).toEqual({ status: "failed", message: "Last.fm now requires a Pro subscription for this" });
  });

  it("sends Now Playing when a track starts", async () => {
    const h = await load(true);
    h.started!(JOGA);
    await flush();
    expect(h.posts[0].get("method")).toBe("track.updateNowPlaying");
  });

  it("no longer listens to likes — Community owns like sync", async () => {
    const h = await load(true);
    expect(h.likeSubscribed).toBe(false);
  });
});
