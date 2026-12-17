import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { notifications } from "@netpulse/shared";

const dispatch = vi.fn();
vi.mock("@netpulse/notification", () => ({ dispatchNotification: dispatch }));

const updates: Array<Record<string, unknown>> = [];
const app = {
  db: {
    update: () => ({ set: (values: Record<string, unknown>) => { updates.push(values); return { where: async () => undefined }; } }),
    query: { notificationChannels: { findFirst: async () => ({ id: "channel", type: "webhook", enabled: true, config: { url: "http://127.0.0.1:9/" } }) } },
  },
  log: { error: vi.fn() },
} as unknown as FastifyInstance;

const record = (attempts: number): typeof notifications.$inferSelect => ({
  id: "n1", incidentId: null, channelId: "channel", channelType: "webhook", status: "sending", attempts, error: null, sentAt: null, dedupKey: null,
  nextAttemptAt: new Date(), createdAt: new Date(),
  payload: { deviceName: "d", deviceIp: "192.0.2.1", alertType: "a", severity: "low", timestamp: new Date().toISOString(), metricValue: "0", incidentUrl: "http://x", incidentId: "i", event: "test" },
} as typeof notifications.$inferSelect);

describe("Notification delivery", () => {
  beforeEach(() => { updates.length = 0; dispatch.mockReset(); });

  it("builds a different job id for every attempt so a stale job cannot block a retry", async () => {
    const { deliveryJobId } = await import("../services/delivery.js");
    expect(deliveryJobId("n1", 0)).not.toBe(deliveryJobId("n1", 1));
    expect(deliveryJobId("n1", 2)).toBe(deliveryJobId("n1", 2));
  });

  it("schedules a retry with exponential delay after a failed attempt", async () => {
    const { processRecord } = await import("../services/delivery.js");
    dispatch.mockRejectedValue(new Error("503"));
    const before = Date.now();
    await processRecord(app, record(1));
    const last = updates.at(-1) as { status: string; nextAttemptAt: Date; error: string };
    expect(last.status).toBe("pending");
    expect(last.error).toBe("503");
    expect(last.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(1990);
    expect(last.nextAttemptAt.getTime() - before).toBeLessThan(4000);
  });

  it("marks the record sent after a successful attempt", async () => {
    const { processRecord } = await import("../services/delivery.js");
    dispatch.mockResolvedValue(undefined);
    await processRecord(app, record(2));
    expect(updates.at(-1)).toMatchObject({ status: "sent", error: null });
  });

  it("gives up after the fourth failed attempt", async () => {
    const { processRecord } = await import("../services/delivery.js");
    dispatch.mockRejectedValue(new Error("503"));
    await processRecord(app, record(4));
    expect(updates.at(-1)).toMatchObject({ status: "failed" });
  });
});
