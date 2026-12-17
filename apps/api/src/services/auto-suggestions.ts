import type { FastifyInstance } from "fastify";
import { logAudit } from "../routes/audit-logs.js";
import { generateCableSuggestions } from "./cable-suggestions.js";
import { emitDeviceEvent } from "./realtime.js";

export function createSuggestionScheduler(app: FastifyInstance, delayMs = 30_000, maxAgeDays?: number) {
  let timer: NodeJS.Timeout | undefined;
  let running = false;

  const run = async (affectedDeviceId?: string) => {
    if (running) return;
    running = true;
    try {
      const result = await generateCableSuggestions(app.db, { trigger: "auto", maxAgeDays });
      if (result.created > 0 || result.removed > 0) {
        await logAudit(app.db, { action: "cable.suggest", resource: "cable", details: { auto: true, edges: result.edges, created: result.created, removed: result.removed, runId: result.runId, conflicts: result.conflicts.length, unmatched: result.unmatched.length } });
        if (affectedDeviceId) await emitDeviceEvent(app, "topology:updated", affectedDeviceId, { cableSuggestions: result.created, removed: result.removed });
      }
    } catch (error) {
      app.log.error({ err: error }, "Automatic cable suggestion failed");
    } finally {
      running = false;
    }
  };

  return {
    schedule(affectedDeviceId?: string) {
      clearTimeout(timer);
      timer = setTimeout(() => { void run(affectedDeviceId); }, delayMs);
      timer.unref();
    },
    cancel() { clearTimeout(timer); },
  };
}
