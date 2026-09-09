import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, joinEndpoint, loadSettings, validateSettings } from "../src/settings-model";

describe("settings model", () => {
  it("merges persisted values over safe defaults", () => {
    expect(loadSettings({ endpoint: "/custom" })).toEqual({
      ...DEFAULT_SETTINGS,
      endpoint: "/custom",
    });
  });

  it("joins the configured URL without duplicate slashes", () => {
    expect(joinEndpoint("http://192.168.50.149:8001/", "/v1/audio/transcriptions/"))
      .toBe("http://192.168.50.149:8001/v1/audio/transcriptions/");
  });

  it.each([
    [{ ...DEFAULT_SETTINGS, apiUrl: "file:///tmp/api" }, "http or https"],
    [{ ...DEFAULT_SETTINGS, endpoint: "" }, "endpoint"],
    [{ ...DEFAULT_SETTINGS, timeoutSeconds: 0 }, "timeout"],
  ])("rejects invalid settings", (settings, message) => {
    expect(() => validateSettings(settings)).toThrow(message);
  });
});
