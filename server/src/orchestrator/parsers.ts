import type { CapabilityTargetType } from "../capabilities.ts";

export const MAX_RUNAWAY_AGENTS = Math.max(
  16,
  Number(process.env.MAR_MAX_RUNAWAY_AGENTS ?? "64") || 64,
);
export const MAX_DELEGATION_ROUNDS = Math.max(
  2,
  Number(process.env.MAR_MAX_DELEGATION_ROUNDS ?? "8") || 8,
);
export const MAX_SUBAGENT_DEPTH = Math.max(
  2,
  Number(process.env.MAR_MAX_SUBAGENT_DEPTH ?? "6") || 6,
);

export type DynamicSubAgentRequest = {
  name: string;
  instruction: string;
  targetType?: CapabilityTargetType | null;
  targetId?: string | null;
  providerId?: string | null;
  model?: string | null;
  checkAfterSec?: number;
};

export type ContinueSubAgentRequest = {
  name?: string;
  stepIndex?: number;
  instruction: string;
  checkAfterSec?: number;
};

export function parseDynamicSubAgentRequests(output: string): DynamicSubAgentRequest[] {
  const requests: DynamicSubAgentRequest[] = [];
  const regex = /\[\[SUBAGENT:\s*(\{[\s\S]*?\})\s*\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as Record<string, unknown>;
      const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "";
      const instruction =
        typeof parsed.instruction === "string" && parsed.instruction.trim()
          ? parsed.instruction.trim()
          : "";
      if (!name || !instruction) continue;
      const targetType =
        parsed.targetType === "cli" || parsed.targetType === "agent" || parsed.targetType === "model"
          ? parsed.targetType
          : null;
      const targetId =
        typeof parsed.targetId === "string" && parsed.targetId.trim() ? parsed.targetId.trim() : null;
      const providerId =
        typeof parsed.providerId === "string" && parsed.providerId.trim()
          ? parsed.providerId.trim()
          : null;
      const model =
        typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null;
      const rawCheck = Number(parsed.checkAfterSec);
      const checkAfterSec =
        Number.isFinite(rawCheck) && rawCheck >= 15 && rawCheck <= 600
          ? Math.round(rawCheck)
          : undefined;
      requests.push({ name, instruction, targetType, targetId, providerId, model, checkAfterSec });
    } catch {
      // geçersiz direktifi yoksay
    }
  }
  return requests;
}

// Bir ajanın çıktısında açık yazma/izin engeli bildirilmiş mi? (ör. "salt okunur sandbox", "yazma izni yok")
// Not: JS /i bayrağı Türkçe I/ı eşleşmesini güvenilir yapmaz; bu yüzden metin tr-TR ile küçültülüp desenler küçük harfle yazılır.
const EXECUTION_BLOCKER_PATTERN =
  /salt[- ]okunur|yazma (izni|yetkisi)|dosya sistemi izni|izin engeli|izin yok|read[- ]only (file|filesystem|sandbox)|permission denied|oluşturup düzenleyemem|tamamlayamadım|yapamıyorum/;

// Doğrulama/test adımı açık bir BAŞARISIZ kararı verdi mi? ("Genel Sonuç: BAŞARISIZ")
const VERIFICATION_FAILURE_PATTERN = /(genel sonuç|sonuç|durum)\s*:\s*\**\s*başarısız/;

const toTrLower = (s: string) => s.toLocaleLowerCase("tr-TR");

export function detectExecutionBlocker(output: string): boolean {
  return EXECUTION_BLOCKER_PATTERN.test(toTrLower(output.slice(0, 4000)));
}

export function detectVerificationFailure(output: string): boolean {
  return VERIFICATION_FAILURE_PATTERN.test(toTrLower(output.slice(0, 2000)));
}

export function parseContinueSubAgentRequests(output: string): ContinueSubAgentRequest[] {
  const requests: ContinueSubAgentRequest[] = [];
  const regex = /\[\[CONTINUE_SUBAGENT:\s*(\{[\s\S]*?\})\s*\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as Record<string, unknown>;
      const instruction =
        typeof parsed.instruction === "string" && parsed.instruction.trim()
          ? parsed.instruction.trim()
          : "";
      if (!instruction) continue;
      const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : undefined;
      const rawIdx = Number(parsed.stepIndex);
      const stepIndex = Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : undefined;
      if (name === undefined && stepIndex === undefined) continue;
      const rawCheck = Number(parsed.checkAfterSec);
      const checkAfterSec =
        Number.isFinite(rawCheck) && rawCheck >= 15 && rawCheck <= 600
          ? Math.round(rawCheck)
          : undefined;
      requests.push({ name, stepIndex, instruction, checkAfterSec });
    } catch {
      // geçersiz direktifi yoksay
    }
  }
  return requests;
}
