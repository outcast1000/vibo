import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { EqPopover } from "../components/EqPopover";

afterEach(cleanup);

function renderPopover(onClose = vi.fn()) {
  const fn = () => vi.fn();
  render(
    <EqPopover
      enabled mode="simple" preset="flat" gains={Array(10).fill(0)} preGainDb={0} bassDb={0} trebleDb={0}
      clipProtection="limiter" customPresets={[]}
      onEnabledChange={fn()} onModeChange={fn()} onPresetChange={fn()} onGainChange={fn()} onPreGainChange={fn()}
      onBassChange={fn()} onTrebleChange={fn()} onClipProtectionChange={fn()} onResetAll={fn()} onSaveAs={fn()}
      showBarControl onShowBarControlChange={fn()} onClose={onClose} anchorRef={createRef<HTMLElement>()}
    />,
  );
  return onClose;
}

describe("the equalizer popover and Escape", () => {
  // In fullscreen, App's Escape handlers (window capture) leave the key to any
  // open [data-closes-on-escape] element, so Escape closes the equalizer
  // before it leaves fullscreen.
  it("marks itself as closing on Escape, and closes on it", () => {
    const onClose = renderPopover();
    // No anchor button here, so the panel stays unplaced (visibility: hidden).
    const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Equalizer"]')!;
    expect(panel.hasAttribute("data-closes-on-escape")).toBe(true);
    expect(document.querySelector("[data-closes-on-escape]")).toBe(panel);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
