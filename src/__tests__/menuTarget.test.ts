import { describe, it, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { armMenuTarget, claimMenuTarget, releaseMenuTarget, getActiveMenuTarget, menuTargetClass, useMenuTarget } from "../utils/menuTarget";

describe("useMenuTarget", () => {
  it("outlines the armed rows only while their menu is open", () => {
    const keys = ["a", "b", "c", "d"];
    const { result } = renderHook(() => useMenuTarget<string>());
    act(() => result.current.arm(["b", "c"]));
    // Armed, but no menu has opened yet.
    expect(result.current.rowClass(keys, 1)).toBe("");
    let claim: number | null = null;
    act(() => { claim = claimMenuTarget(); });
    expect(result.current.rowClass(keys, 0)).toBe("");
    expect(result.current.rowClass(keys, 1)).toBe(" menu-target menu-target--join-down");
    expect(result.current.rowClass(keys, 2)).toBe(" menu-target menu-target--join-up");
    act(() => releaseMenuTarget(claim));
    expect(result.current.rowClass(keys, 1)).toBe("");
  });
});

describe("menu target", () => {
  it("is active from claim to release for the armed token", () => {
    const token = armMenuTarget();
    const claim = claimMenuTarget();
    expect(claim).toBe(token);
    expect(getActiveMenuTarget()).toBe(token);
    releaseMenuTarget(claim);
    expect(getActiveMenuTarget()).toBeNull();
  });

  it("arming is consumed by one menu", () => {
    armMenuTarget();
    releaseMenuTarget(claimMenuTarget());
    // A later menu nobody armed for (a hero ⋯) outlines nothing.
    expect(claimMenuTarget()).toBeNull();
    expect(getActiveMenuTarget()).toBeNull();
  });

  it("a stale arm (right-click that opened no menu) expires", () => {
    armMenuTarget();
    expect(claimMenuTarget(Date.now() + 10_000)).toBeNull();
    expect(getActiveMenuTarget()).toBeNull();
  });

  it("releasing an older claim leaves a newer menu's target alone", () => {
    armMenuTarget();
    const first = claimMenuTarget();
    const second = armMenuTarget();
    claimMenuTarget();
    releaseMenuTarget(first);
    expect(getActiveMenuTarget()).toBe(second);
    releaseMenuTarget(second);
  });

  it("joins contiguous target rows into one outline", () => {
    expect(menuTargetClass(false, true, true)).toBe("");
    expect(menuTargetClass(true, false, false)).toBe(" menu-target");
    expect(menuTargetClass(true, false, true)).toBe(" menu-target menu-target--join-down");
    expect(menuTargetClass(true, true, true)).toBe(" menu-target menu-target--join-up menu-target--join-down");
  });
});
