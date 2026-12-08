import { describe, it, expect, beforeEach } from "vitest";
import {
  beginOpening,
  endOpening,
  isOpening,
  waitWhileOpening,
  pokeOpeningWaiters,
  resetOpeningGateForTests,
} from "../playback/startGate";

const settled = async (p: Promise<void>) => {
  let done = false;
  p.then(() => { done = true; });
  await Promise.resolve();
  await Promise.resolve();
  return done;
};

describe("startGate", () => {
  beforeEach(() => resetOpeningGateForTests());

  it("matches a file however its path is spelled", () => {
    beginOpening("q:1", ["file://D:\\Torrents/clip.mp4"]);
    expect(isOpening("D:/Torrents/clip.mp4")).toBe(true);
    expect(isOpening("file://D:\\Torrents\\clip.mp4")).toBe(true);
    expect(isOpening("file://D:/Torrents/other.mp4")).toBe(false);
  });

  it("matches a Windows file whatever its case or file: prefix", () => {
    beginOpening("q:1", ["D:\\Videos\\A.mkv", "\\\\NAS\\other\\Videos/B.mp4"]);
    expect(isOpening("file://d:\\videos\\a.mkv")).toBe(true);
    expect(isOpening("file:///D:/Videos/A.mkv")).toBe(true);
    expect(isOpening("file://\\\\nas\\other\\videos\\b.mp4")).toBe(true);
  });

  it("keeps case for a POSIX path", () => {
    beginOpening("q:1", ["file:///Users/me/Clip.mp4"]);
    expect(isOpening("/Users/me/Clip.mp4")).toBe(true);
    expect(isOpening("/Users/me/clip.mp4")).toBe(false);
  });

  it("does not hold a file that isn't opening", async () => {
    expect(await settled(waitWhileOpening("file:///a.mp4", () => false))).toBe(true);
  });

  it("holds the opening file until the play starts", async () => {
    beginOpening("q:1", ["file:///a.mp4"]);
    const wait = waitWhileOpening("file:///a.mp4", () => false);
    expect(await settled(wait)).toBe(false);
    endOpening("q:2"); // another track's start releases nothing
    expect(await settled(wait)).toBe(false);
    endOpening("q:1");
    expect(await settled(wait)).toBe(true);
  });

  it("lets go when the session ends or another play replaces it", async () => {
    beginOpening("q:1", ["file:///a.mp4"]);
    const ended = waitWhileOpening("file:///a.mp4", () => false);
    endOpening();
    expect(await settled(ended)).toBe(true);

    beginOpening("q:1", ["file:///a.mp4"]);
    const replaced = waitWhileOpening("file:///a.mp4", () => false);
    beginOpening("q:2", ["file:///b.mp4"]);
    expect(await settled(replaced)).toBe(true);
  });

  it("releases a waiter that was abandoned", async () => {
    beginOpening("q:1", ["file:///a.mp4"]);
    let cancelled = false;
    const wait = waitWhileOpening("file:///a.mp4", () => cancelled);
    cancelled = true;
    pokeOpeningWaiters();
    expect(await settled(wait)).toBe(true);
  });
});
