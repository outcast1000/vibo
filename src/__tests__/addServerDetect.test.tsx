// The Add Server dialog no longer asks which kind of server it is: it probes
// the address (`detect_media_server`, no credentials) and signs in as what
// answered. A manual choice appears only when detection fails.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));
vi.mock("../telemetry", () => ({ track: vi.fn() }));

const { MediaServerForm, describeServer, urlLooksComplete } = await import("../components/AddServerModal");

function detectCalls() {
  return invoke.mock.calls.filter(([cmd]) => cmd === "detect_media_server").length;
}

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

function fill(container: HTMLElement, url: string, user: string, pass: string) {
  const [urlInput, userInput, passInput] = Array.from(container.querySelectorAll("input"));
  fireEvent.change(urlInput, { target: { value: url } });
  fireEvent.change(userInput, { target: { value: user } });
  fireEvent.change(passInput, { target: { value: pass } });
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const b = Array.from(container.querySelectorAll("button")).find((x) => x.textContent === label);
  if (!b) throw new Error(`no ${label} button`);
  return b as HTMLButtonElement;
}

describe("describeServer", () => {
  it("names the product, its version and the protocol it speaks", () => {
    expect(describeServer({ kind: "subsonic", product: "Navidrome", version: "0.53.3 (13af8ed4)", serverName: null }))
      .toBe("Navidrome 0.53.3 · Subsonic");
    expect(describeServer({ kind: "jellyfin", product: "Jellyfin", version: "10.10.3", serverName: "Den" }))
      .toBe("Jellyfin 10.10.3");
    expect(describeServer({ kind: "subsonic", product: "Subsonic", version: null, serverName: null }))
      .toBe("Subsonic");
  });
});

describe("urlLooksComplete", () => {
  it("probes while typing only once the address looks finished", () => {
    for (const u of ["http://nas", "https://music.example.com/", "nas:4533", "10.0.0.2", "music.example.com", "nas.lan"]) {
      expect(urlLooksComplete(u), u).toBe(true);
    }
    for (const u of ["", "nas", "music.e", "music.", "http:/", "nas:"]) {
      expect(urlLooksComplete(u), u).toBe(false);
    }
  });
});

describe("MediaServerForm auto-detection", () => {
  it("waits on the probe already running instead of starting a second", async () => {
    let answer: (v: unknown) => void = () => {};
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "detect_media_server") return new Promise((r) => { answer = r; });
      return Promise.resolve("Connected successfully");
    });
    const { container, findByText } = render(<MediaServerForm onAdded={vi.fn()} />);
    fill(container, "nas", "alex", "secret");
    fireEvent.blur(container.querySelector("input")!); // a bare name: probed on blur
    fireEvent.click(button(container, "Test"));
    answer({ kind: "subsonic", product: "Navidrome", version: null, serverName: null });
    await findByText("Connected successfully");
    expect(detectCalls()).toBe(1);
  });

  it("lets the user override a detected type", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "detect_media_server") return { kind: "jellyfin", product: "Emby", version: "4.8", serverName: "nas" };
      if (cmd === "jellyfin_test_connection") throw "401 Unauthorized";
      return "Connected successfully";
    });
    const { container, findByText } = render(<MediaServerForm onAdded={vi.fn()} />);
    fill(container, "nas:4533", "alex", "secret");
    fireEvent.click(button(container, "Test"));
    await findByText(/401 Unauthorized/);
    // A failed sign-in offers the manual choice; picking it wins over detection.
    fireEvent.click(button(container, "Subsonic / Navidrome"));
    fireEvent.click(button(container, "Test"));
    await findByText("Connected successfully");
    expect(invoke).toHaveBeenCalledWith("subsonic_test_connection", expect.objectContaining({ url: "nas:4533" }));
  });

  it("drops a result for an address the user has since edited", async () => {
    let answer: (v: unknown) => void = () => {};
    invoke.mockImplementation((cmd: string) => {
      if (cmd === "detect_media_server") return new Promise((r) => { answer = r; });
      return Promise.resolve("Connected successfully");
    });
    const { container, queryByText } = render(<MediaServerForm onAdded={vi.fn()} />);
    fill(container, "nas", "alex", "secret");
    fireEvent.click(button(container, "Test"));
    fireEvent.change(container.querySelector("input")!, { target: { value: "nas2" } });
    answer({ kind: "subsonic", product: "Navidrome", version: null, serverName: null });
    await waitFor(() => expect(button(container, "Test").textContent).toBe("Test"));
    expect(queryByText("Connected successfully")).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith("subsonic_test_connection", expect.anything());
  });

  it("adds a detected Jellyfin server as jellyfin, named after the server", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "detect_media_server") return { kind: "jellyfin", product: "Jellyfin", version: "10.10.3", serverName: "Den" };
      return null;
    });
    const onAdded = vi.fn();
    const { container } = render(<MediaServerForm onAdded={onAdded} />);
    fill(container, "nas:8096", "alex", "");
    fireEvent.click(button(container, "Connect"));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith("add_collection", {
      kind: "jellyfin",
      name: "Den",
      url: "nas:8096",
      username: "alex",
      password: "",
    });
  });

  it("refuses a detected Subsonic server without a password", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "detect_media_server") return { kind: "subsonic", product: "Navidrome", version: null, serverName: null };
      return null;
    });
    const { container, findByText } = render(<MediaServerForm onAdded={vi.fn()} />);
    fill(container, "nas:4533", "alex", "");
    fireEvent.click(button(container, "Test"));
    await findByText(/needs a password/);
    expect(invoke).not.toHaveBeenCalledWith("subsonic_test_connection", expect.anything());
  });

  it("offers a manual type when detection fails, and uses it", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "detect_media_server") throw "Couldn't reach the server: connection refused";
      return "Connected successfully";
    });
    const { container, findByText } = render(<MediaServerForm onAdded={vi.fn()} />);
    fill(container, "nas:4533", "alex", "secret");
    fireEvent.click(button(container, "Test"));
    await findByText(/pick the type above/);
    fireEvent.click(button(container, "Subsonic / Navidrome"));
    fireEvent.click(button(container, "Test"));
    await findByText("Connected successfully");
    expect(invoke).toHaveBeenCalledWith("subsonic_test_connection", {
      url: "nas:4533",
      username: "alex",
      password: "secret",
    });
  });
});
