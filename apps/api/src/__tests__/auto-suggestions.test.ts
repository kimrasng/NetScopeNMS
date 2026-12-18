import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const generate = vi.fn();
const audit = vi.fn();
vi.mock("../services/cable-suggestions.js", () => ({ generateCableSuggestions: generate }));
vi.mock("../routes/audit-logs.js", () => ({ logAudit: audit }));
vi.mock("../services/realtime.js", () => ({ emitDeviceEvent: vi.fn().mockResolvedValue(undefined) }));

const app = { db: {}, log: { error: vi.fn() } } as unknown as FastifyInstance;

describe("Automatic cable suggestion scheduling", () => {
  beforeEach(() => { vi.useFakeTimers(); generate.mockReset(); audit.mockReset(); generate.mockResolvedValue({ edges: 2, created: 1, removed: 0, runId: "r1", conflicts: [], unmatched: [] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("runs once after a burst of discovery callbacks", async () => {
    const { createSuggestionScheduler } = await import("../services/auto-suggestions.js");
    const scheduler = createSuggestionScheduler(app, 1000);
    scheduler.schedule("a"); scheduler.schedule("b"); scheduler.schedule("c");
    await vi.advanceTimersByTimeAsync(999);
    expect(generate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith(app.db, expect.objectContaining({ trigger: "auto" }));
  });

  it("writes an audit entry only when suggestions were created or removed", async () => {
    const { createSuggestionScheduler } = await import("../services/auto-suggestions.js");
    const scheduler = createSuggestionScheduler(app, 10);
    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(20);
    expect(audit).toHaveBeenCalledWith(app.db, expect.objectContaining({ action: "cable.suggest", details: expect.objectContaining({ auto: true, created: 1 }) }));

    audit.mockReset(); generate.mockResolvedValue({ edges: 2, created: 0, removed: 0, runId: "r2", conflicts: [], unmatched: [] });
    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(20);
    expect(audit).not.toHaveBeenCalled();

    generate.mockResolvedValue({ edges: 2, created: 0, removed: 2, runId: "r3", conflicts: [], unmatched: [] });
    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(20);
    expect(audit).toHaveBeenCalledWith(app.db, expect.objectContaining({ details: expect.objectContaining({ removed: 2 }) }));
  });

  it("includes removals in the realtime payload and tolerates unstored runs", async () => {
    const { createSuggestionScheduler } = await import("../services/auto-suggestions.js");
    const { emitDeviceEvent } = await import("../services/realtime.js");
    generate.mockResolvedValue({ edges: 2, created: 0, removed: 2, runId: null, conflicts: [], unmatched: [] });
    const scheduler = createSuggestionScheduler(app, 10);
    scheduler.schedule("dev1");
    await vi.advanceTimersByTimeAsync(20);
    expect(emitDeviceEvent).toHaveBeenCalledWith(app, "topology:updated", "dev1", { cableSuggestions: 0, removed: 2 });
  });

  it("can be cancelled and survives generation failures", async () => {
    const { createSuggestionScheduler } = await import("../services/auto-suggestions.js");
    const scheduler = createSuggestionScheduler(app, 10);
    scheduler.schedule();
    scheduler.cancel();
    await vi.advanceTimersByTimeAsync(20);
    expect(generate).not.toHaveBeenCalled();

    generate.mockRejectedValue(new Error("db down"));
    scheduler.schedule();
    await vi.advanceTimersByTimeAsync(20);
    expect(app.log.error).toHaveBeenCalled();
  });
});
