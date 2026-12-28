import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor, screen } from "@testing-library/react";
import type { Collection } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));
vi.mock("../utils/tauriEvents", () => ({ subscribe: () => () => undefined, safeUnlisten: vi.fn() }));

const { EditCollectionModal } = await import("../components/EditCollectionModal");

function collection(intervalMins: number): Collection {
  return {
    id: 1, kind: "local", name: "Music", path: "/music", url: null, username: null, last_synced_at: null,
    auto_update: true, auto_update_interval_mins: intervalMins, enabled: true, last_sync_duration_secs: null,
    last_sync_error: null,
  } as Collection;
}

const frequency = () => screen.getByRole("combobox") as HTMLSelectElement;

afterEach(cleanup);

describe("EditCollectionModal update frequency", () => {
  it("offers 15 minutes to 30 days", () => {
    render(<EditCollectionModal collection={collection(60)} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(Array.from(frequency().options, (o) => o.text)).toEqual([
      "15 minutes", "30 minutes", "1 hour", "3 hours", "6 hours", "12 hours", "24 hours",
      "3 days", "7 days", "30 days",
    ]);
  });

  it.each([["3 days", 4320], ["7 days", 10080], ["30 days", 43200]])(
    "saves %s and has it selected on reopening",
    async (label, mins) => {
      const onSave = vi.fn(async () => undefined);
      render(<EditCollectionModal collection={collection(60)} onSave={onSave} onClose={vi.fn()} />);
      fireEvent.change(frequency(), { target: { value: String(mins) } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(onSave).toHaveBeenCalledWith(1, "Music", true, mins, true, undefined));

      cleanup();
      render(<EditCollectionModal collection={collection(mins)} onSave={onSave} onClose={vi.fn()} />);
      expect(frequency().selectedOptions[0].text).toBe(label);
    },
  );
});
