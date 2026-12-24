import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, waitFor, cleanup } from "@testing-library/react";

const storeData: Record<string, unknown> = {};
vi.mock("../store", () => ({
  store: {
    get: vi.fn(async (k: string) => storeData[k]),
    set: vi.fn(async (k: string, v: unknown) => {
      storeData[k] = v;
    }),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (p: string) => `asset://${p}`, invoke: vi.fn() }));

import { ContinueCard } from "../components/ContinueCard";
import { store } from "../store";
import type { ContinuitySession } from "../utils/continuity";

function session(over: Partial<ContinuitySession> = {}): ContinuitySession {
  return {
    deviceId: "phone",
    deviceName: "Pixel 8",
    state: "paused",
    positionSecs: 61,
    index: 0,
    queueIndex: 0,
    queueLength: 1,
    updatedAt: Math.floor(Date.now() / 1000) - 120,
    servers: [],
    entries: [{ title: "Angel", artistName: "Massive Attack", albumName: "Mezzanine", durationSecs: 379 }],
    ...over,
  };
}

function renderCard(fetchSession: () => Promise<ContinuitySession | null>, over: { isVisible?: boolean; onContinue?: (s: ContinuitySession) => void } = {}) {
  const onContinue = over.onContinue ?? vi.fn();
  const props = {
    isVisible: over.isVisible ?? true,
    providerVersion: 0,
    fetchSession,
    collections: [],
    albumImageFor: () => null,
    onContinue,
  };
  const r = render(<ContinueCard {...props} />);
  return { ...r, props, onContinue };
}

describe("ContinueCard", () => {
  beforeEach(() => {
    for (const k of Object.keys(storeData)) delete storeData[k];
    vi.mocked(store.set).mockClear();
  });
  afterEach(cleanup);

  it("shows the session: device, song, position and when", async () => {
    renderCard(async () => session());
    expect(await screen.findByText("Continue from Pixel 8")).toBeTruthy();
    expect(screen.getByText("Angel · Massive Attack")).toBeTruthy();
    expect(screen.getByText("Paused at 1:01 · 1 song · 2 min ago")).toBeTruthy();
  });

  it("shows nothing when no plugin has a session, and doesn't ask while Home is hidden", async () => {
    const none = vi.fn(async () => null);
    const { container } = renderCard(none);
    await waitFor(() => expect(none).toHaveBeenCalledTimes(1));
    expect(container.querySelector(".continue-card")).toBeNull();

    const hidden = vi.fn(async () => session());
    renderCard(hidden, { isVisible: false });
    await act(async () => {});
    expect(hidden).not.toHaveBeenCalled();
  });

  it("asks again when a provider registers", async () => {
    const fetch = vi.fn(async () => null as ContinuitySession | null);
    const { rerender, props } = renderCard(fetch);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fetch.mockResolvedValue(session());
    rerender(<ContinueCard {...props} providerVersion={1} />);
    expect(await screen.findByText("Continue from Pixel 8")).toBeTruthy();
  });

  it("a click continues and puts the card away", async () => {
    const s = session();
    const { onContinue, container } = renderCard(async () => s);
    fireEvent.click(await screen.findByText("Continue from Pixel 8"));
    expect(onContinue).toHaveBeenCalledWith(s);
    expect(container.querySelector(".continue-card")).toBeNull();
  });

  it("× hides this session until a newer one arrives", async () => {
    const fetch = vi.fn(async () => session({ updatedAt: 1000 }));
    const { container, rerender, props } = renderCard(fetch);
    fireEvent.click(await screen.findByLabelText("Not now"));
    expect(container.querySelector(".continue-card")).toBeNull();
    expect(store.set).toHaveBeenCalledWith("continuityDismissed", "phone:1000");

    // Same session again: still hidden.
    rerender(<ContinueCard {...props} providerVersion={1} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(container.querySelector(".continue-card")).toBeNull();

    // A newer one shows.
    fetch.mockResolvedValue(session({ updatedAt: 2000 }));
    rerender(<ContinueCard {...props} providerVersion={2} />);
    expect(await screen.findByText("Continue from Pixel 8")).toBeTruthy();
  });

  it("a dismissal survives a restart", async () => {
    storeData.continuityDismissed = "phone:1000";
    const fetch = vi.fn(async () => session({ updatedAt: 1000 }));
    const { container } = renderCard(fetch);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(container.querySelector(".continue-card")).toBeNull();
  });

  it("window focus asks again, at most every 30s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetch = vi.fn(async () => null as ContinuitySession | null);
      renderCard(fetch);
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 31_000);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
