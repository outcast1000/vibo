import { describe, it, expect } from "vitest";
import { playSourceClass } from "../utils/playSourceClass";

describe("playSourceClass", () => {
  it("names the app's own play sources", () => {
    for (const s of ["album", "artist", "tag", "playlist", "radio", "mixtape", "queue", "track", "control-api"]) {
      expect(playSourceClass(s)).toBe(s);
    }
  });

  it("reads a bare play as none", () => {
    expect(playSourceClass(null)).toBe("none");
    expect(playSourceClass(undefined)).toBe("none");
    expect(playSourceClass("")).toBe("none");
  });

  it("never sends a plugin's own source string", () => {
    // A plugin writes its context's source; it could be anything, a name included.
    expect(playSourceClass("spotify")).toBe("other");
    expect(playSourceClass("My Road Trip Mix")).toBe("other");
    expect(playSourceClass("Album")).toBe("other");
  });
});
