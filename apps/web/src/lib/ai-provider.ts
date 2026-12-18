import { AI_DEFAULT_MODELS, type AiProviderKind } from "@netpulse/shared/ai-defaults";

export function effectiveModel(type: AiProviderKind, model: string | null | undefined): { name: string; isDefault: boolean } {
  const trimmed = model?.trim();
  return trimmed ? { name: trimmed, isDefault: false } : { name: AI_DEFAULT_MODELS[type], isDefault: true };
}

export function hasUrlCredentials(value: string): boolean {
  try {
    const url = new URL(value);
    return Boolean(url.username || url.password);
  } catch {
    return false;
  }
}

const PROVIDER_ERROR_MESSAGES = [
  "Remove the user name and password from the URL; use the API key field",
  "Enter an HTTP or HTTPS URL.",
];

/** Translates provider validation errors such as "baseUrl: Enter an HTTP or HTTPS URL." */
export function translateProviderError(message: string, t: (key: string) => string): string {
  return message.split("; ").map(part => {
    const text = part.replace(/^baseUrl: /, "");
    return PROVIDER_ERROR_MESSAGES.includes(text) ? t(text) : part;
  }).join("; ");
}
