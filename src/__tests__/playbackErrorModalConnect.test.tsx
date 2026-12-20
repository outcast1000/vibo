import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import PlaybackErrorModal from "../components/PlaybackErrorModal";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const base = {
  error: "The drive “other” isn’t connected — connect it and try again",
  trackTitle: "Song",
  onDismiss: () => {},
  onReportProblem: () => {},
};

describe("PlaybackErrorModal Connect", () => {
  it("offers no Connect without a drive to connect", () => {
    render(<PlaybackErrorModal {...base} onSkip={() => {}} />);
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("holds the auto-skip while connecting, and shows why it failed", async () => {
    vi.useFakeTimers();
    const onSkip = vi.fn();
    let reject: (e: unknown) => void = () => {};
    const onConnect = vi.fn(() => new Promise<void>((_, r) => { reject = r; }));
    render(<PlaybackErrorModal {...base} onSkip={onSkip} onConnect={onConnect} />);

    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Connecting…" })).toHaveProperty("disabled", true);

    // A password dialog can take a while: the countdown must not skip away.
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(onSkip).not.toHaveBeenCalled();

    await act(async () => { reject("smb://nas/other didn’t show up"); });
    expect(screen.getByText("smb://nas/other didn’t show up")).toBeTruthy();
    // Still paused after a failure, so the reason stays readable.
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(onSkip).not.toHaveBeenCalled();
  });
});
