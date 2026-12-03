import { afterEach, describe, it, expect } from "vitest";
import { keyBelongsToAnotherList } from "../utils/listKeys";

afterEach(() => { document.body.innerHTML = ""; });

function keyFrom(target: Element): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "a", metaKey: true });
  Object.defineProperty(e, "target", { value: target });
  return e;
}

describe("keyBelongsToAnotherList", () => {
  document.body.innerHTML = "";
  function setup() {
    document.body.innerHTML = `
      <aside class="queue-panel" tabindex="-1" id="queue"></aside>
      <div id="playlist"><div role="listbox" tabindex="0" id="rows"></div></div>
      <button id="btn">x</button>`;
    return {
      queue: document.getElementById("queue")!,
      playlist: document.getElementById("playlist")!,
      rows: document.getElementById("rows")!,
      btn: document.getElementById("btn")!,
    };
  }

  it("gives way when the queue holds focus (Cmd+A selected both lists)", () => {
    const { queue, playlist } = setup();
    expect(keyBelongsToAnotherList(keyFrom(queue), playlist)).toBe(true);
  });

  it("keeps the key for the list whose own listbox is focused", () => {
    const { rows, playlist } = setup();
    expect(keyBelongsToAnotherList(keyFrom(rows), playlist)).toBe(false);
    expect(keyBelongsToAnotherList(keyFrom(rows), rows)).toBe(false);
  });

  it("lets every list handle it when no list is focused", () => {
    const { btn, playlist } = setup();
    expect(keyBelongsToAnotherList(keyFrom(btn), playlist)).toBe(false);
    expect(keyBelongsToAnotherList(keyFrom(document.body), null)).toBe(false);
  });
});
