import { describe, it, expect } from "vitest";
import { resolveProviderUrl, redactUrl, maskUrlSecrets, restoreMaskedSecrets } from "../provider-url.js";

describe("resolveProviderUrl", () => {
  describe("official endpoints", () => {
    it.each([undefined, "", "   "])("uses official URLs for empty base %j", base => {
      expect(resolveProviderUrl("openai", base, "gpt-4o")).toBe("https://api.openai.com/v1/chat/completions");
      expect(resolveProviderUrl("claude", base, "c")).toBe("https://api.anthropic.com/v1/messages");
      expect(resolveProviderUrl("gemini", base, "gemini-2.0-flash")).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent");
    });

    it("encodes and defaults the Gemini model", () => {
      expect(resolveProviderUrl("gemini", "", "my model/1")).toContain("/models/my%20model%2F1:generateContent");
      expect(resolveProviderUrl("gemini", "", undefined)).toContain("/models/gemini-2.0-flash:generateContent");
    });
  });

  describe("openai", () => {
    it("appends /chat/completions to a bare base", () => {
      expect(resolveProviderUrl("openai", "https://host/v1")).toBe("https://host/v1/chat/completions");
      expect(resolveProviderUrl("openai", "https://host")).toBe("https://host/chat/completions");
    });
    it("keeps a full endpoint and tolerates trailing slashes", () => {
      expect(resolveProviderUrl("openai", "https://host/v1/chat/completions")).toBe("https://host/v1/chat/completions");
      expect(resolveProviderUrl("openai", "https://host/v1/chat/completions/")).toBe("https://host/v1/chat/completions");
      expect(resolveProviderUrl("openai", "https://host/v1///")).toBe("https://host/v1/chat/completions");
    });
    it("preserves Azure-style query strings after the path", () => {
      expect(resolveProviderUrl("openai", "https://r.openai.azure.com/openai/deployments/d?api-version=2024-02-01")).toBe("https://r.openai.azure.com/openai/deployments/d/chat/completions?api-version=2024-02-01");
      expect(resolveProviderUrl("openai", "https://h/v1/?api-version=1")).toBe("https://h/v1/chat/completions?api-version=1");
      expect(resolveProviderUrl("openai", "https://h/v1/chat/completions?api-version=1")).toBe("https://h/v1/chat/completions?api-version=1");
    });
    it("works with ports and http", () => {
      expect(resolveProviderUrl("openai", "http://127.0.0.1:18562/v1")).toBe("http://127.0.0.1:18562/v1/chat/completions");
    });
  });

  describe("claude", () => {
    it("appends /v1/messages to a host-only base", () => {
      expect(resolveProviderUrl("claude", "https://proxy.example.com")).toBe("https://proxy.example.com/v1/messages");
      expect(resolveProviderUrl("claude", "https://proxy.example.com/")).toBe("https://proxy.example.com/v1/messages");
      expect(resolveProviderUrl("claude", "https://proxy.example.com/anthropic")).toBe("https://proxy.example.com/anthropic/v1/messages");
    });
    it("appends only /messages when the base ends with /v1", () => {
      expect(resolveProviderUrl("claude", "https://proxy.example.com/v1")).toBe("https://proxy.example.com/v1/messages");
      expect(resolveProviderUrl("claude", "https://proxy.example.com/v1/")).toBe("https://proxy.example.com/v1/messages");
    });
    it("keeps a full endpoint", () => {
      expect(resolveProviderUrl("claude", "https://p/v1/messages")).toBe("https://p/v1/messages");
      expect(resolveProviderUrl("claude", "https://p/api/messages/")).toBe("https://p/api/messages");
    });
    it("keeps the query string", () => {
      expect(resolveProviderUrl("claude", "https://p?x=1")).toBe("https://p/v1/messages?x=1");
    });
  });

  describe("gemini", () => {
    const suffix = "models/gemini-2.0-flash:generateContent";
    it("appends the versioned path to a host-only base", () => {
      expect(resolveProviderUrl("gemini", "https://proxy.example.com", "gemini-2.0-flash")).toBe(`https://proxy.example.com/v1beta/${suffix}`);
      expect(resolveProviderUrl("gemini", "https://proxy.example.com/", "gemini-2.0-flash")).toBe(`https://proxy.example.com/v1beta/${suffix}`);
    });
    it("does not duplicate an existing version segment", () => {
      expect(resolveProviderUrl("gemini", "https://p/v1beta", "gemini-2.0-flash")).toBe(`https://p/v1beta/${suffix}`);
      expect(resolveProviderUrl("gemini", "https://p/v1", "gemini-2.0-flash")).toBe(`https://p/v1/${suffix}`);
      expect(resolveProviderUrl("gemini", "https://p/gw/v1beta/", "gemini-2.0-flash")).toBe(`https://p/gw/v1beta/${suffix}`);
    });
    it("completes a base ending in /models", () => {
      expect(resolveProviderUrl("gemini", "https://p/v1beta/models", "gemini-2.0-flash")).toBe("https://p/v1beta/models/gemini-2.0-flash:generateContent");
    });
    it("uses a full :generateContent URL as is and substitutes {model}", () => {
      expect(resolveProviderUrl("gemini", "https://p/v1beta/models/x:generateContent", "m")).toBe("https://p/v1beta/models/x:generateContent");
      expect(resolveProviderUrl("gemini", "https://p/v1beta/models/{model}:generateContent", "gem ini")).toBe("https://p/v1beta/models/gem%20ini:generateContent");
    });
    it("keeps the query string", () => {
      expect(resolveProviderUrl("gemini", "https://p?x=1", "m")).toBe("https://p/v1beta/models/m:generateContent?x=1");
    });
  });

  describe("custom", () => {
    it("returns the URL unchanged", () => {
      expect(resolveProviderUrl("custom", "http://localhost:11434/v1/chat/completions/")).toBe("http://localhost:11434/v1/chat/completions/");
      expect(resolveProviderUrl("custom", "http://h/x?a=1")).toBe("http://h/x?a=1");
    });
    it("returns an empty string without a base", () => {
      expect(resolveProviderUrl("custom", undefined)).toBe("");
    });
  });
});

describe("redactUrl", () => {
  it("removes secret query parameters but keeps others", () => {
    expect(redactUrl("https://h/v1/chat/completions?api-version=1&key=abc&api_key=d&token=e&Key=f")).toBe("https://h/v1/chat/completions?api-version=1");
  });
  it("removes credentials in the authority", () => {
    expect(redactUrl("https://user:pass@h/v1")).toBe("https://h/v1");
  });
  it("leaves clean URLs untouched", () => {
    expect(redactUrl("https://h/v1/messages")).toBe("https://h/v1/messages");
  });
  it("falls back for unparsable input", () => {
    expect(redactUrl("not a url?key=secret&a=1")).toBe("not a url?a=1");
  });
});

describe("maskUrlSecrets / restoreMaskedSecrets", () => {
  it("keeps parameter names and masks secret values and userinfo", () => {
    expect(maskUrlSecrets("http://u:p@h/v1?api-version=1&key=abc&Sig=d")).toEqual({ url: "http://h/v1?api-version=1&key=***&Sig=***", hasSecrets: true, hasCredentials: true });
    expect(maskUrlSecrets("https://h/v1?api-version=1")).toEqual({ url: "https://h/v1?api-version=1", hasSecrets: false, hasCredentials: false });
  });

  it("restores placeholders from the stored URL and keeps typed values", () => {
    expect(restoreMaskedSecrets("https://h/v1?key=***&a=2", "https://h/v1?a=1&key=real")).toBe("https://h/v1?key=real&a=2");
    expect(restoreMaskedSecrets("https://h/v1?key=new", "https://h/v1?key=real")).toBe("https://h/v1?key=new");
    expect(restoreMaskedSecrets("https://h/v1?key=***", null)).toBe("https://h/v1?key=***");
  });
});
