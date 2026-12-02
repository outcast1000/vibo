import { describe, expect, it } from "vitest";
import { serverConnectStepText } from "../utils/serverConnectStep";

describe("serverConnectStepText", () => {
  it("names what the dialog is waiting on", () => {
    expect(serverConnectStepText(null, 0)).toBe("Connecting…");
    expect(serverConnectStepText({ step: "probe", url: "https://nas:8096" }, 0.4))
      .toBe("Looking for the server at https://nas:8096…");
    expect(serverConnectStepText({ step: "probe", url: "http://nas:8096" }, 1))
      .toBe("Not found over https — checking http://nas:8096…");
    expect(serverConnectStepText({ step: "sign-in", url: "http://nas:8096" }, 1.9))
      .toBe("Signing in at http://nas:8096…");
  });

  it("adds the seconds once the wait is long enough to wonder about", () => {
    expect(serverConnectStepText({ step: "probe", url: "https://nas:8096" }, 5.7))
      .toBe("Looking for the server at https://nas:8096… 5s");
    expect(serverConnectStepText(null, 2)).toBe("Connecting… 2s");
  });
});
