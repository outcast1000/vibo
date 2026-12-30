import { describe, it, expect } from "vitest";
import { parseAppLink } from "../utils/appLinks";

describe("parseAppLink", () => {
  it("parses a play link", () => {
    expect(parseAppLink("viboplr://play?title=J%C3%B3ga&artist=Bj%C3%B6rk&album=Homogenic")).toEqual({
      verb: "play", title: "Jóga", artistName: "Björk", albumTitle: "Homogenic",
    });
  });

  it("treats the album as optional and accepts a trailing slash", () => {
    expect(parseAppLink("viboplr://play/?title=Song&artist=Band")).toEqual({
      verb: "play", title: "Song", artistName: "Band", albumTitle: null,
    });
  });

  it("decodes + as a space", () => {
    expect(parseAppLink("viboplr://play?title=Hey+Jude&artist=The+Beatles")).toMatchObject({
      title: "Hey Jude", artistName: "The Beatles",
    });
  });

  it("refuses a play link without both title and artist", () => {
    expect(parseAppLink("viboplr://play?title=Song")).toBeNull();
    expect(parseAppLink("viboplr://play?artist=Band")).toBeNull();
    expect(parseAppLink("viboplr://play?title=%20&artist=Band")).toBeNull();
    expect(parseAppLink("viboplr://play")).toBeNull();
  });

  it("parses open links for artists and albums", () => {
    expect(parseAppLink("viboplr://open?kind=artist&name=Portishead")).toEqual({
      verb: "open", kind: "artist", name: "Portishead",
    });
    expect(parseAppLink("viboplr://open?kind=album&name=Dummy&artist=Portishead")).toEqual({
      verb: "open", kind: "album", name: "Dummy", artistName: "Portishead",
    });
    expect(parseAppLink("viboplr://open?kind=album&name=Dummy")).toMatchObject({ artistName: null });
  });

  it("parses station links", () => {
    expect(parseAppLink("viboplr://station?url=https%3A%2F%2Fice.example%2Flive%3Fa%3D1&name=Night%0AFM")).toEqual({
      verb: "station", address: { url: "https://ice.example/live?a=1", name: "Night FM" },
    });
    expect(parseAppLink("viboplr://station/?url=http://ice.example/")).toEqual({
      verb: "station", address: { url: "http://ice.example/", name: null },
    });
  });

  it("keeps a station link without a usable address, so the user is told", () => {
    for (const url of ["", "file:///etc/passwd", "javascript:alert(1)", "https://", "ice.example/live", `https://a/${"x".repeat(2048)}`]) {
      expect(parseAppLink(`viboplr://station?url=${encodeURIComponent(url)}`)).toEqual({ verb: "station", address: null });
    }
  });

  it("has no open link for a song, and no other verbs", () => {
    expect(parseAppLink("viboplr://open?kind=track&name=Song&artist=Band")).toBeNull();
    expect(parseAppLink("viboplr://open?kind=artist")).toBeNull();
    expect(parseAppLink("viboplr://enqueue?title=Song&artist=Band")).toBeNull();
    expect(parseAppLink("viboplr://player?title=Song&artist=Band")).toBeNull();
    expect(parseAppLink("viboplr://plugin/community/subject?id=1")).toBeNull();
  });

  it("refuses an implausibly long name", () => {
    expect(parseAppLink(`viboplr://play?title=${"a".repeat(501)}&artist=Band`)).toBeNull();
  });
});
