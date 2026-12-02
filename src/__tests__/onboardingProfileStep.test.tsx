import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

/**
 * The wizard's first step asks where the user's music lives — Local folder or
 * Server — with the streaming-only path as a quiet link under the cards
 * (owner decision, 2026-12-02). The music step then opens on what was picked,
 * with the other kind one "… instead" link away.
 */
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ audioDir: vi.fn(() => Promise.resolve("/Users/me/Music")) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const { ProfileStep, MusicStep } = await import("../components/OnboardingWizard");

afterEach(cleanup);

function cards(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLButtonElement>(".onboarding-profile-card")];
}

describe("ProfileStep", () => {
  it("offers Local folder and Server cards, and streaming only as a link", () => {
    const { container } = render(
      <ProfileStep profile="normal" musicSource="folder" onSelectSource={vi.fn()} onSelectStreaming={vi.fn()} />,
    );
    expect(cards(container).map((c) => c.querySelector(".onboarding-profile-title")?.textContent)).toEqual([
      "Local folder",
      "Server",
    ]);
    expect(cards(container)[0].getAttribute("aria-pressed")).toBe("true");
    const link = container.querySelector(".onboarding-streaming-choice .onboarding-link");
    expect(link?.textContent).toMatch(/streaming plugins/);
    // The honest note shows only once streaming is chosen.
    expect(container.querySelector(".onboarding-streaming-note")).toBeNull();
  });

  it("routes a card click to the music source and the link to streaming", () => {
    const onSelectSource = vi.fn();
    const onSelectStreaming = vi.fn();
    const { container } = render(
      <ProfileStep profile="normal" musicSource="folder" onSelectSource={onSelectSource} onSelectStreaming={onSelectStreaming} />,
    );
    fireEvent.click(cards(container)[1]);
    expect(onSelectSource).toHaveBeenCalledWith("server");
    fireEvent.click(container.querySelector(".onboarding-streaming-choice .onboarding-link")!);
    expect(onSelectStreaming).toHaveBeenCalledTimes(1);
  });

  it("marks no card while streaming is chosen, and explains what it means", () => {
    const { container } = render(
      <ProfileStep profile="streaming" musicSource="server" onSelectSource={vi.fn()} onSelectStreaming={vi.fn()} />,
    );
    expect(cards(container).every((c) => c.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(container.querySelector(".onboarding-streaming-note")?.textContent).toMatch(/depends on/);
  });
});

describe("MusicStep", () => {
  const base = { collections: [], resync: null, onCollectionAdded: vi.fn() };

  it("opens on the server form when Server was picked", () => {
    const { container, queryByText } = render(<MusicStep {...base} source="server" onSourceChange={vi.fn()} />);
    expect(container.querySelector('[role="tablist"][aria-label="Server type"]')).not.toBeNull();
    expect(queryByText("Choose folder…")).toBeNull();
    expect(queryByText("Add a folder instead")).not.toBeNull();
  });

  it("opens on the folder picker when Local folder was picked, server one link away", () => {
    const onSourceChange = vi.fn();
    const { container, getByText } = render(<MusicStep {...base} source="folder" onSourceChange={onSourceChange} />);
    expect(getByText("Choose folder…")).toBeTruthy();
    expect(container.querySelector('[role="tablist"][aria-label="Server type"]')).toBeNull();
    fireEvent.click(getByText("Connect a server instead"));
    expect(onSourceChange).toHaveBeenCalledWith("server");
  });
});
