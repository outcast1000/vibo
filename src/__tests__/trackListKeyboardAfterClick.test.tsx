// A click moves the TrackList's keyboard cursor (so Shift+↑/↓ continue from
// the clicked row), but must not make the list take Space / Enter: Space after
// a click is the window's play/pause, and the list handling it toggled the
// clicked row out of the selection and swallowed the pause.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup, createEvent } from "@testing-library/react";
import { createRef } from "react";
import { TrackList } from "../components/TrackList";
import type { Track, ColumnConfig } from "../types";

vi.mock("../nativeMenu", () => ({ showNativeMenu: vi.fn().mockResolvedValue(undefined) }));

afterEach(cleanup);
// jsdom has no layout; the list scrolls its cursor row into view.
Element.prototype.scrollIntoView = vi.fn();

function libTrack(id: number, title: string): Track {
  return {
    id, path: `file:///${title}.flac`, title, artist_id: 1, artist_name: "Bjork",
    album_id: 3, album_title: "Homogenic", year: 1997, track_number: id, duration_secs: 200,
    format: "flac", file_size: 1, collection_id: 1, collection_name: "Music", liked: 0,
    added_at: null, modified_at: null,
  };
}

const COLUMNS: ColumnConfig[] = (["num", "title"] as const).map(id => ({ id, visible: true }));

function mount() {
  const props: React.ComponentProps<typeof TrackList> = {
    tracks: [libTrack(1, "Hunter"), libTrack(2, "Joga"), libTrack(3, "Unravel"), libTrack(4, "Bachelorette")],
    currentTrack: null,
    highlightedIndex: -1,
    sortField: null,
    trackListRef: createRef<HTMLDivElement>(),
    columns: COLUMNS,
    onColumnsChange: vi.fn(),
    onDoubleClick: vi.fn(),
    onContextMenu: vi.fn(),
    onArtistClick: vi.fn(),
    onAlbumClick: vi.fn(),
    onSort: vi.fn(),
    sortIndicator: () => "",
    onToggleLike: vi.fn(),
  };
  const utils = render(<TrackList {...props} />);
  const list = utils.container.querySelector<HTMLElement>("[role=listbox]")!;
  const rows = () => [...utils.container.querySelectorAll<HTMLElement>(".track-row[role=option]")];
  const selected = () => rows().filter(r => r.getAttribute("aria-selected") === "true").map(r => r.querySelector(".col-title-text")!.textContent);
  return { props, list, rows, selected };
}

function pressOnList(list: HTMLElement, init: KeyboardEventInit) {
  const ev = createEvent.keyDown(list, init);
  fireEvent(list, ev);
  return ev;
}

describe("TrackList keyboard after a click", () => {
  it("leaves Space to play/pause: not prevented, the selection untouched", () => {
    const { list, rows, selected } = mount();
    fireEvent.click(rows()[1]);
    list.focus();
    const ev = pressOnList(list, { key: " " });
    expect(ev.defaultPrevented).toBe(false);
    expect(selected()).toEqual(["Joga"]);
  });

  it("does not play the clicked row on Enter", () => {
    const { props, list, rows } = mount();
    fireEvent.click(rows()[1]);
    const ev = pressOnList(list, { key: "Enter" });
    expect(ev.defaultPrevented).toBe(false);
    expect(props.onDoubleClick).not.toHaveBeenCalled();
  });

  it("Shift+↓ extends from the clicked row", () => {
    const { list, rows, selected } = mount();
    fireEvent.click(rows()[1]);
    pressOnList(list, { key: "ArrowDown", shiftKey: true });
    expect(selected()).toEqual(["Joga", "Unravel"]);
  });

  it("Shift+↓ extends from a right-clicked row too", () => {
    const { list, rows, selected } = mount();
    fireEvent.click(rows()[0]);
    fireEvent.contextMenu(rows()[2]);
    pressOnList(list, { key: "ArrowDown", shiftKey: true });
    expect(selected()).toEqual(["Unravel", "Bachelorette"]);
  });

  it("once the keyboard has moved the cursor, Space and Enter are the list's again", () => {
    const { props, list, rows, selected } = mount();
    fireEvent.click(rows()[1]);
    pressOnList(list, { key: "ArrowDown" });
    const ev = pressOnList(list, { key: " " });
    expect(ev.defaultPrevented).toBe(true);
    expect(selected()).toEqual([]);
    pressOnList(list, { key: "Enter" });
    expect(props.onDoubleClick).toHaveBeenCalled();
  });
});
