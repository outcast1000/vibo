import { describe, it, expect, beforeEach, vi } from "vitest";

const getMock = vi.fn();
const setMock = vi.fn().mockResolvedValue(undefined);
vi.mock("../store", () => ({
  store: {
    get: (...args: unknown[]) => getMock(...args),
    set: (...args: unknown[]) => setMock(...args),
    init: vi.fn().mockResolvedValue(undefined),
  },
}));

import {
  getHeroEffectModeSnapshot,
  setHeroEffectMode,
  subscribeHeroEffectMode,
  loadHeroEffectModeForTest,
  __resetHeroEffectModeForTest,
} from "../heroEffectMode";

beforeEach(() => {
  getMock.mockReset();
  setMock.mockReset();
  setMock.mockResolvedValue(undefined);
  __resetHeroEffectModeForTest();
});

describe("heroEffectMode store", () => {
  it("defaults to daydream before any load", () => {
    expect(getHeroEffectModeSnapshot()).toBe("daydream");
  });

  it("setHeroEffectMode updates the snapshot and persists the string", () => {
    setHeroEffectMode("aurora-drift");
    expect(getHeroEffectModeSnapshot()).toBe("aurora-drift");
    expect(setMock).toHaveBeenCalledWith("heroEffectMode", "aurora-drift");
  });

  it("notifies subscribers when the value changes", () => {
    const cb = vi.fn();
    const unsub = subscribeHeroEffectMode(cb);
    cb.mockClear();
    setHeroEffectMode("aurora-drift");
    expect(cb).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("does not notify or persist when set to the current value", () => {
    const cb = vi.fn();
    const unsub = subscribeHeroEffectMode(cb);
    cb.mockClear();
    setHeroEffectMode("daydream"); // already default
    expect(cb).not.toHaveBeenCalled();
    expect(setMock).not.toHaveBeenCalled();
    unsub();
  });

  it("loads a stored mode string and notifies", async () => {
    getMock.mockResolvedValueOnce("late-night");
    const cb = vi.fn();
    subscribeHeroEffectMode(cb);
    await loadHeroEffectModeForTest();
    expect(getHeroEffectModeSnapshot()).toBe("late-night");
    expect(cb).toHaveBeenCalled();
  });

  it("falls back to default when a removed look id is stored", async () => {
    // A user who had `worn-tape` saved before it was removed. The stored value
    // fails isValidMode -> default daydream.
    getMock.mockResolvedValueOnce("worn-tape");
    await loadHeroEffectModeForTest();
    expect(getHeroEffectModeSnapshot()).toBe("daydream");
  });

  it("keeps default (daydream) when nothing is stored", async () => {
    getMock.mockResolvedValueOnce(undefined);
    await loadHeroEffectModeForTest();
    expect(getHeroEffectModeSnapshot()).toBe("daydream");
  });

  it("does not persist the default on a fresh install", async () => {
    getMock.mockResolvedValueOnce(undefined);
    await loadHeroEffectModeForTest();
    expect(setMock).not.toHaveBeenCalled();
  });
});
