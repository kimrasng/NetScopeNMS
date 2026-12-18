/**
 * NetPulse AI Engine - Multi-provider AI integration
 * Supports: OpenAI (GPT), Google Gemini, Anthropic Claude, Custom API
 */

import { AI_DEFAULT_MODELS } from "@netpulse/shared/ai-defaults";
import { resolveProviderUrl, DEFAULT_GEMINI_MODEL } from "./provider-url.js";
import { describeHttpError, describeNetworkError, sanitizeErrorMessage } from "./errors.js";

export { resolveProviderUrl, redactUrl, maskUrlSecrets, restoreMaskedSecrets, SECRET_PLACEHOLDER } from "./provider-url.js";
export { sanitizeErrorMessage, summarizeErrorBody } from "./errors.js";

// ─── Types ───────────────────────────────────────────

export type AIProviderType = "openai" | "gemini" | "claude" | "custom";

export interface AIProviderConfig {
  type: AIProviderType;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  enabled: boolean;
}

export interface RcaResult {
  rootCause: string;
  confidence: number;
  affectedScope: string[];
  remediation: string[];
  urgency: "critical" | "high" | "medium" | "low";
  summary: string;
}

export interface AnomalyInterpretation {
  description: string;
  possibleCauses: string[];
  recommendation: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface AIResponse {
  text: string;
}

interface OpenAIResponseBody {
  choices?: { message?: { content?: string } }[];
  text?: string;
  response?: string;
}

interface ClaudeResponseBody {
  content?: { text?: string }[];
}

const URGENCIES: readonly RcaResult["urgency"][] = ["critical", "high", "medium", "low"];

export function getProviderEndpoint(config: AIProviderConfig): string {
  return resolveProviderUrl(config.type, config.baseUrl, config.type === "gemini" ? config.model || DEFAULT_GEMINI_MODEL : config.model);
}

// ─── Provider Implementations ────────────────────────

const DEFAULT_TIMEOUT_MS = 60000;

async function providerFetch(config: AIProviderConfig, name: string, url: string, options: RequestInit) {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let res: Response;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new Error(describeNetworkError(name, err, timeoutMs));
  }
  if (!res.ok) throw new Error(await describeHttpError(name, res));
  return res;
}

async function readJson<T>(name: string, res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(`${name} API returned a response that is not valid JSON`);
  }
}

async function callOpenAI(config: AIProviderConfig, messages: ChatMessage[]): Promise<AIResponse> {
  const model = config.model || AI_DEFAULT_MODELS.openai;
  const res = await providerFetch(config, "OpenAI", resolveProviderUrl("openai", config.baseUrl, model), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({ model, messages, temperature: 0.3, max_tokens: 4096 }),
  });
  const data = await readJson<OpenAIResponseBody>("OpenAI", res);
  return { text: data.choices?.[0]?.message?.content || "" };
}

async function callGemini(config: AIProviderConfig, messages: ChatMessage[]): Promise<AIResponse> {
  const model = config.model || DEFAULT_GEMINI_MODEL;
  const systemMsg = messages.find((m) => m.role === "system");
  const userMsgs = messages.filter((m) => m.role !== "system");
  const contents = userMsgs.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const generationConfig = /^gemini-3[.-]/.test(model)
    ? { temperature: 1, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: "low" } }
    : { temperature: 0.3, maxOutputTokens: 4096 };
  const body: Record<string, unknown> = { contents, generationConfig };
  if (systemMsg) body.systemInstruction = { parts: [{ text: systemMsg.content }] };

  const res = await providerFetch(config, "Gemini",
    resolveProviderUrl("gemini", config.baseUrl, model),
    { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": config.apiKey }, body: JSON.stringify(body) },
  );
  const data = await readJson<{
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  }>("Gemini", res);
  const candidate = data.candidates?.[0];
  const text = candidate?.content?.parts?.filter(part => !part.thought && typeof part.text === "string").map(part => part.text).join("") ?? "";
  if (!text.trim()) throw new Error(`Gemini returned no answer text (${data.promptFeedback?.blockReason ?? candidate?.finishReason ?? "UNKNOWN"})`);
  return { text };
}

async function callClaude(config: AIProviderConfig, messages: ChatMessage[]): Promise<AIResponse> {
  const model = config.model || AI_DEFAULT_MODELS.claude;
  const systemMsg = messages.find((m) => m.role === "system");
  const nonSystemMsgs = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
  const body: Record<string, unknown> = { model, messages: nonSystemMsgs, max_tokens: 4096, temperature: 0.3 };
  if (systemMsg) body.system = systemMsg.content;

  const res = await providerFetch(config, "Claude", resolveProviderUrl("claude", config.baseUrl, model), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  const data = await readJson<ClaudeResponseBody>("Claude", res);
  return { text: data.content?.[0]?.text || "" };
}

async function callCustom(config: AIProviderConfig, messages: ChatMessage[]): Promise<AIResponse> {
  if (!config.baseUrl) throw new Error("Custom provider requires baseUrl");
  const res = await providerFetch(config, "Custom", config.baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    },
    body: JSON.stringify({ model: config.model || "default", messages, temperature: 0.3, max_tokens: 4096 }),
  });
  const data = await readJson<OpenAIResponseBody>("Custom", res);
  return { text: data.choices?.[0]?.message?.content || data.text || data.response || "" };
}

// ─── Router ──────────────────────────────────────────

async function callProvider(config: AIProviderConfig, messages: ChatMessage[]): Promise<AIResponse> {
  try {
    return await dispatchProvider(config, messages);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(sanitizeErrorMessage(message, { apiKey: config.apiKey, baseUrl: config.baseUrl }));
  }
}

function dispatchProvider(config: AIProviderConfig, messages: ChatMessage[]): Promise<AIResponse> {
  switch (config.type) {
    case "openai": return callOpenAI(config, messages);
    case "gemini": return callGemini(config, messages);
    case "claude": return callClaude(config, messages);
    case "custom": return callCustom(config, messages);
    default: return Promise.reject(new Error(`Unknown AI provider: ${config.type}`));
  }
}

function parseJSON<T>(text: string, fallback: T): T {
  try {
    const match = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/);
    if (match) return JSON.parse(match[1].trim());
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// ─── AI Engine Class ─────────────────────────────────

export class AIEngine {
  private config: AIProviderConfig;

  constructor(config: AIProviderConfig) {
    this.config = config;
  }

  getProviderType(): AIProviderType { return this.config.type; }
  getModel(): string { return this.config.model || AI_DEFAULT_MODELS[this.config.type]; }

  private async call(messages: ChatMessage[]): Promise<string> {
    const result = await callProvider(this.config, messages);
    return result.text;
  }

  async generateRCA(context: {
    incident: { title: string; severity: string; metricName?: string; metricValue?: number; startedAt: string };
    device: { name: string; ip: string; type: string; location?: string };
    recentMetrics?: { time: string; metricName: string; value: number }[];
    similarIncidents?: { title: string; resolution?: string }[];
    physicalContext?: string;
  }): Promise<RcaResult> {
    const text = await this.call([
      {
        role: "system",
        content: `You are a network operations expert. Analyze the incident and provide root cause analysis.
Return JSON only: { "rootCause": string, "confidence": 0-100, "affectedScope": string[], "remediation": string[], "urgency": "critical"|"high"|"medium"|"low", "summary": string }`,
      },
      {
        role: "user",
        content: `Incident: ${JSON.stringify(context.incident)}
Device: ${JSON.stringify(context.device)}
Recent Metrics (last 5 min): ${JSON.stringify(context.recentMetrics?.slice(0, 30) || [])}
Similar Past Incidents: ${JSON.stringify(context.similarIncidents?.slice(0, 5) || [])}${context.physicalContext ? `
Physical location and cabling:
${context.physicalContext}
Devices in the same rack or cabled together may share a root cause (power, cooling, uplink, patch panel); consider this when other related incidents or devices are affected.` : ""}`,
      },
    ]);
    return parseJSON<RcaResult>(text, {
      rootCause: text.slice(0, 500),
      confidence: 50,
      affectedScope: [context.device.name],
      remediation: ["Investigate manually"],
      urgency: URGENCIES.find(level => level === context.incident.severity) ?? "medium",
      summary: text.slice(0, 200),
    });
  }

  async interpretAnomaly(context: {
    device: { name: string; ip: string; type: string };
    metricName: string;
    currentValue: number;
    mean: number;
    stddev: number;
    recentValues?: number[];
  }): Promise<AnomalyInterpretation> {
    const text = await this.call([
      {
        role: "system",
        content: `You are a network monitoring expert. Interpret this anomaly.
Return JSON only: { "description": string, "possibleCauses": string[], "recommendation": string }`,
      },
      {
        role: "user",
        content: `Device: ${context.device.name} (${context.device.ip}, ${context.device.type})
Metric: ${context.metricName}, Current: ${context.currentValue}, Mean: ${context.mean}, StdDev: ${context.stddev}
Recent: ${JSON.stringify(context.recentValues?.slice(0, 20) || [])}`,
      },
    ]);
    return parseJSON<AnomalyInterpretation>(text, {
      description: text.slice(0, 300),
      possibleCauses: ["Unknown"],
      recommendation: "Monitor and investigate",
    });
  }

  async chat(messages: ChatMessage[]): Promise<string> {
    return this.call(messages);
  }

  async naturalLanguageQuery(query: string, dbSchema: string): Promise<{ type: "sql" | "answer"; sql?: string; answer?: string; explanation?: string }> {
    const text = await this.call([
      {
        role: "system",
        content: `You are a database expert. Convert natural language to PostgreSQL SELECT queries.
DB Schema: ${dbSchema}
Return JSON only: { "type": "sql", "sql": "SELECT ...", "explanation": "..." } or { "type": "answer", "answer": "..." }
Only generate SELECT statements. Never modify data.`,
      },
      { role: "user", content: query },
    ]);
    return parseJSON(text, { type: "answer" as const, answer: text });
  }

  async generateReportNarrative(data: {
    period: string;
    incidentCount: number;
    resolvedCount: number;
    avgMttr: number;
    topDevices: { name: string; incidentCount: number }[];
    availability: number;
  }): Promise<string> {
    return this.call([
      { role: "system", content: "You are a network operations report writer. Write a concise, professional network health summary. Plain text only." },
      { role: "user", content: `Report data: ${JSON.stringify(data)}` },
    ]);
  }

  async testConnection(): Promise<{ ok: boolean; error?: string; model?: string }> {
    try {
      const text = await this.call([{ role: "user", content: "Reply with exactly: OK" }]);
      return { ok: text.includes("OK"), model: this.config.model || AI_DEFAULT_MODELS[this.config.type] };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
