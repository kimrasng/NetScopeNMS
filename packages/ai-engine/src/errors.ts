import { redactUrl } from "./provider-url.js";

// ─── Sanitizing ──────────────────────────────────────

const URL_IN_TEXT = /https?:\/\/[^\s"'<>)\]]+/gi;
const SECRET_PARAM = /^(?:key|api[_-]?key|token|access[_-]?token|auth|authorization|secret|signature|sig)$/i;
const MIN_SECRET_LENGTH = 3;

export interface ErrorSecrets {
  apiKey?: string;
  baseUrl?: string;
}

/** Collects the userinfo and secret query values of a URL so they can be masked wherever they appear. */
export function collectUrlSecrets(raw: string | undefined): string[] {
  if (!raw) return [];
  const values: string[] = [];
  try {
    const url = new URL(raw);
    values.push(url.username, url.password, decodeURIComponent(url.username), decodeURIComponent(url.password));
    for (const [name, value] of url.searchParams) if (SECRET_PARAM.test(name)) values.push(value);
  } catch {
    return [];
  }
  return values.filter(value => value.length >= MIN_SECRET_LENGTH);
}

/** Redacts every URL in the message and masks the API key, URL password and secret query values. */
export function sanitizeErrorMessage(message: string, secrets: ErrorSecrets = {}): string {
  let result = message.replace(URL_IN_TEXT, match => {
    const trailing = /[.,;:]+$/.exec(match)?.[0] ?? "";
    return redactUrl(trailing ? match.slice(0, -trailing.length) : match) + trailing;
  });
  const masked = [secrets.apiKey && secrets.apiKey.length >= 6 ? secrets.apiKey : "", ...collectUrlSecrets(secrets.baseUrl)]
    .filter(value => value.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const value of new Set(masked)) result = result.split(value).join("***");
  return result;
}

// ─── Upstream HTTP errors ────────────────────────────

const MAX_DETAIL = 200;

function truncate(text: string, max = MAX_DETAIL): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function stripMarkup(text: string): string {
  return text
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function pickMessage(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value)) return value.map(pickMessage).find(Boolean);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return pickMessage(record.message) ?? pickMessage(record.detail) ?? pickMessage(record.errors) ?? pickMessage(record.error) ?? pickMessage(record.innererror) ?? pickMessage(record.innerError);
  }
  return undefined;
}

/** Extracts a short human-readable message from an upstream error body (JSON, HTML or plain text). */
export function summarizeErrorBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const message = pickMessage(parsed);
    if (message) return truncate(message.replace(/\s+/g, " "));
  } catch {
    // not JSON
  }
  return truncate(stripMarkup(trimmed));
}

export async function describeHttpError(provider: string, res: Pick<Response, "status" | "statusText" | "text">): Promise<string> {
  const body = await res.text().catch(() => "");
  const detail = summarizeErrorBody(body);
  const status = [res.status, res.statusText].filter(Boolean).join(" ");
  return `${provider} API error: ${status}${detail ? ` - ${detail}` : ""}`;
}

// ─── Network errors ──────────────────────────────────

const CODE_LABELS: Record<string, string> = {
  ECONNREFUSED: "connection refused",
  ENOTFOUND: "host not found",
  EAI_AGAIN: "DNS lookup failed",
  ETIMEDOUT: "connection timed out",
  UND_ERR_CONNECT_TIMEOUT: "connection timed out",
  ECONNRESET: "connection reset by the server",
  EHOSTUNREACH: "host unreachable",
  ENETUNREACH: "network unreachable",
  UND_ERR_SOCKET: "connection closed unexpectedly",
};

function causeOf(err: unknown): { code?: string; message?: string } {
  const cause: unknown = err instanceof Error ? err.cause : undefined;
  if (!cause || typeof cause !== "object") return {};
  const record = cause as { code?: unknown; message?: unknown; errors?: unknown };
  const nested = Array.isArray(record.errors) ? record.errors.find((item): item is { code: string } => typeof item?.code === "string") : undefined;
  const code = typeof record.code === "string" ? record.code : nested?.code;
  return { code, message: typeof record.message === "string" && record.message ? record.message : undefined };
}

export function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

export function describeNetworkError(provider: string, err: unknown, timeoutMs: number): string {
  if (isTimeoutError(err)) return `${provider} request timed out after ${timeoutMs / 1000} s`;
  const message = err instanceof Error ? err.message : String(err);
  if (/includes credentials/i.test(message)) return `${provider} request failed: the base URL must not contain a user name and password; use the API key field`;
  const { code, message: causeMessage } = causeOf(err);
  if (code && CODE_LABELS[code]) return `${provider} request failed: ${CODE_LABELS[code]} (${code})`;
  if (code && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code)) return `${provider} request failed: TLS certificate error (${code})${causeMessage ? ` - ${causeMessage}` : ""}`;
  const detail = causeMessage && causeMessage !== message ? `${message}: ${causeMessage}` : message;
  return `${provider} request failed: ${code ? `${detail} (${code})` : detail}`;
}
