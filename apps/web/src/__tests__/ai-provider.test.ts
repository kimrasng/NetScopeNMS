import { describe, expect, it } from "vitest";
import { effectiveModel, hasUrlCredentials } from "../lib/ai-provider";

describe("effectiveModel", () => {
  it("shows the default model of each provider when empty", () => {
    expect(effectiveModel("openai", "")).toEqual({ name: "gpt-4o", isDefault: true });
    expect(effectiveModel("claude", null)).toEqual({ name: "claude-sonnet-4-20250514", isDefault: true });
    expect(effectiveModel("gemini", undefined)).toEqual({ name: "gemini-2.0-flash", isDefault: true });
    expect(effectiveModel("custom", "  ")).toEqual({ name: "default", isDefault: true });
  });

  it("keeps an explicit model", () => {
    expect(effectiveModel("openai", "gpt-4.1")).toEqual({ name: "gpt-4.1", isDefault: false });
  });
});

describe("hasUrlCredentials", () => {
  it("detects a user name or password", () => {
    expect(hasUrlCredentials("http://user:pass@host/v1")).toBe(true);
    expect(hasUrlCredentials("http://user@host/v1")).toBe(true);
    expect(hasUrlCredentials("https://host/v1?key=1")).toBe(false);
    expect(hasUrlCredentials("not a url")).toBe(false);
  });
});
