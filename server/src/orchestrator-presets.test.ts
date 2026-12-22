import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openDatabase, type AppDatabase } from "./db.ts";
import { getPreset, seedDefaultPresets, type OrchestratorPreset } from "./capabilities.ts";
import { presetCliStatus, scoreCandidates, type OrchestratorInventory } from "./orchestrator.ts";

function inventory(readyCli: Array<{ id: string; name: string; models?: string[] }>): OrchestratorInventory {
  return {
    models: [{ providerId: "ollama-1", providerName: "Local", model: "llama3", kind: "ollama" }],
    agents: [],
    readyCliTools: readyCli.map((t) => ({ ...t, models: t.models ?? [] })),
    profiles: [],
  } as unknown as OrchestratorInventory;
}

describe("Yönlendirme preset'leri — CLI tercihi", () => {
  let dir: string;
  let db: AppDatabase;
  let cursorPreset: OrchestratorPreset;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), "mar-preset-cli-test-"));
    db = openDatabase(join(dir, "test.db"));
    seedDefaultPresets(db);
    cursorPreset = getPreset(db, "builtin-preset-cursor") as OrchestratorPreset;
  });

  after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("tercih edilen CLI hazır değilse durum uyarısı üretir ve CLI adayı eklemez", () => {
    const inv = inventory([{ id: "antigravity", name: "Antigravity" }]);
    const status = presetCliStatus(inv, cursorPreset);
    assert.equal(status.requested, true);
    assert.equal(status.ready, false);
    assert.match(status.message ?? "", /cursor/);

    const candidates = scoreCandidates(inv, "coding", cursorPreset);
    assert.ok(candidates.every((c) => c.targetType !== "cli" || c.targetId === "antigravity"));
  });

  it("tercih edilen CLI hazırsa CLI adayları yalnızca o araçtan oluşur", () => {
    const inv = inventory([
      { id: "antigravity", name: "Antigravity", models: ["gemini-x"] },
      { id: "cursor", name: "Cursor", models: ["composer-2.5"] },
    ]);
    const status = presetCliStatus(inv, cursorPreset);
    assert.equal(status.ready, true);
    assert.equal(status.message, null);

    const cliCandidates = scoreCandidates(inv, "coding", cursorPreset).filter((c) => c.targetType === "cli");
    assert.ok(cliCandidates.length > 0);
    assert.ok(cliCandidates.every((c) => c.targetId === "cursor"));
  });

  it("preset CLI tercihi yoksa tüm CLI araçları değerlendirilir", () => {
    const inv = inventory([
      { id: "antigravity", name: "Antigravity", models: ["gemini-x"] },
      { id: "cursor", name: "Cursor", models: ["composer-2.5"] },
    ]);
    const cliIds = new Set(
      scoreCandidates(inv, "coding", getPreset(db, "builtin-preset-auto") as OrchestratorPreset)
        .filter((c) => c.targetType === "cli")
        .map((c) => c.targetId),
    );
    assert.ok(cliIds.has("antigravity") && cliIds.has("cursor"));
  });
});
