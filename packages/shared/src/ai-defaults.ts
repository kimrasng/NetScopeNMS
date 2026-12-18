export type AiProviderKind = "openai" | "gemini" | "claude" | "custom";

export const AI_DEFAULT_MODELS: Record<AiProviderKind, string> = {
  openai: "gpt-4o",
  claude: "claude-sonnet-4-20250514",
  gemini: "gemini-2.0-flash",
  custom: "default",
};
