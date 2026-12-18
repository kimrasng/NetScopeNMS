import { AI_DEFAULT_MODELS } from "@netpulse/shared/ai-defaults";
import type { AIProviderType } from "./index.js";

// ─── Official Endpoints ──────────────────────────────

export const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
export const CLAUDE_URL = "https://api.anthropic.com/v1/messages";
export const GEMINI_HOST = "https://generativelanguage.googleapis.com";
export const DEFAULT_GEMINI_MODEL = AI_DEFAULT_MODELS.gemini;

// ─── URL Resolution ──────────────────────────────────

function splitQuery(raw: string) {
  const hashAt = raw.indexOf("#");
  const withoutHash = hashAt === -1 ? raw : raw.slice(0, hashAt);
  const queryAt = withoutHash.indexOf("?");
  const path = (queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt)).replace(/\/+$/, "");
  return { path, query: queryAt === -1 ? "" : withoutHash.slice(queryAt) };
}

function geminiUrl(model: string) {
  return `/models/${encodeURIComponent(model)}:generateContent`;
}

/**
 * Builds the request URL for a provider. An empty base URL selects the official endpoint;
 * otherwise the base is completed with the provider's path unless it already contains it.
 * Query strings (for example Azure `?api-version=`) stay after the path.
 */
export function resolveProviderUrl(type: AIProviderType, baseUrl: string | undefined, model?: string): string {
  const trimmed = baseUrl?.trim() ?? "";
  const geminiModel = model || DEFAULT_GEMINI_MODEL;
  if (type === "custom") return trimmed;
  if (!trimmed) {
    if (type === "openai") return OPENAI_URL;
    if (type === "claude") return CLAUDE_URL;
    return `${GEMINI_HOST}/v1beta${geminiUrl(geminiModel)}`;
  }

  const { path, query } = splitQuery(trimmed);
  switch (type) {
    case "openai":
      return `${path}${/\/chat\/completions$/.test(path) ? "" : "/chat/completions"}${query}`;
    case "claude":
      if (/\/messages$/.test(path)) return `${path}${query}`;
      return `${path}${/\/v1$/.test(path) ? "/messages" : "/v1/messages"}${query}`;
    case "gemini": {
      if (path.includes(":generateContent")) return `${path.replaceAll("{model}", encodeURIComponent(geminiModel))}${query}`;
      if (/\/models$/.test(path)) return `${path}/${encodeURIComponent(geminiModel)}:generateContent${query}`;
      const versioned = /\/v1(?:beta)?(?:\/|$)/.test(path);
      return `${path}${versioned ? "" : "/v1beta"}${geminiUrl(geminiModel)}${query}`;
    }
    default:
      return trimmed;
  }
}

// ─── Redaction ───────────────────────────────────────

const SECRET_PARAM = /^(?:key|api[_-]?key|token|access[_-]?token|auth|authorization|secret|signature|sig)$/i;

/** Removes credentials and secret-looking query parameters so a URL can be shown in errors. */
export function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    for (const name of [...new Set(url.searchParams.keys())]) if (SECRET_PARAM.test(name)) url.searchParams.delete(name);
    url.hash = "";
    return url.toString();
  } catch {
    return raw.replace(/\/\/[^/@\s]*@/, "//").replace(/([?&])(?:key|api[_-]?key|token|access[_-]?token|auth|authorization|secret|signature|sig)=[^&#\s]*&?/gi, "$1").replace(/[?&]$/, "");
  }
}

// ─── Masking for display ─────────────────────────────

export const SECRET_PLACEHOLDER = "***";

export interface MaskedUrl {
  url: string;
  hasSecrets: boolean;
  hasCredentials: boolean;
}

/** Keeps parameter names but replaces secret query values with a placeholder and drops userinfo. */
export function maskUrlSecrets(raw: string): MaskedUrl {
  try {
    const url = new URL(raw);
    const hasCredentials = Boolean(url.username || url.password);
    let hasSecrets = hasCredentials;
    url.username = "";
    url.password = "";
    for (const [name, value] of [...url.searchParams]) {
      if (!SECRET_PARAM.test(name) || !value) continue;
      hasSecrets = true;
      url.searchParams.set(name, SECRET_PLACEHOLDER);
    }
    return { url: url.toString().replace(/%2A%2A%2A/g, SECRET_PLACEHOLDER), hasSecrets, hasCredentials };
  } catch {
    const redacted = redactUrl(raw);
    return { url: redacted, hasSecrets: redacted !== raw, hasCredentials: /\/\/[^/@\s]*@/.test(raw) };
  }
}

/** Replaces placeholder values in a submitted URL with the secrets of the stored URL (matched by parameter name). */
export function restoreMaskedSecrets(submitted: string, stored: string | null | undefined): string {
  if (!stored) return submitted;
  try {
    const next = new URL(submitted);
    const previous = new URL(stored);
    let changed = false;
    for (const [name, value] of [...next.searchParams]) {
      if (value !== SECRET_PLACEHOLDER || !SECRET_PARAM.test(name)) continue;
      const original = previous.searchParams.get(name);
      if (original === null) continue;
      next.searchParams.set(name, original);
      changed = true;
    }
    return changed ? next.toString() : submitted;
  } catch {
    return submitted;
  }
}
