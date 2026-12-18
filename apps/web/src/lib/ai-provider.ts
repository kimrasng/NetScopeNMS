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
