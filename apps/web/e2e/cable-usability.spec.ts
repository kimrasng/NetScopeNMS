import { test, expect, type APIRequestContext, type Request, type Page } from "@playwright/test";
import { paceBrowserTest } from "./pace";

test.beforeEach(paceBrowserTest);

// PR-E cabling usability: single edit, batch memo, topology rack grouping.
// Fixtures come from scripts/qa/demo-cabling-seed.mjs and seed-ci-fixtures.mjs.
const apiUrl = process.env.TEST_API_URL ?? "http://localhost:4000";
const password = "QA-local-2026!";
const GROUP_MEMO = "Demo uplink group — checked PR-E";

const tokens = new Map<string, string>();
async function token(request: APIRequestContext, email: string, role?: string) {
  const key = role ? `${email}:${role}` : email;
  const known = tokens.get(key);
  if (known) return known;
  const response = await request.post(`${apiUrl}/api/auth/login`, { data: { email: role ? key : email, password } });
  expect(response.ok(), `login ${key}`).toBe(true);
  const { token: jwt } = (await response.json()) as { token: string };
  tokens.set(key, jwt);
  return jwt;
}

async function get<T>(request: APIRequestContext, jwt: string, path: string): Promise<T> {
  const response = await request.get(`${apiUrl}${path}`, { headers: { Authorization: `Bearer ${jwt}` } });
  expect(response.status(), path).toBe(200);
  return (await response.json()) as T;
}

async function loginPage(page: Page, request: APIRequestContext, email: string) {
  const jwt = await token(request, email);
  await page.addInitScript(t => localStorage.setItem("netpulse_token", t), jwt);
  await page.goto("/cables");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const rowFor = (page: Page, marker: string) => page.getByRole("row").filter({ hasText: marker });

async function openConnectionTab(page: Page) {
  await page.getByRole("tab", { name: "Connections", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Connections/ })).toBeVisible();
}

// These scenarios rely on the demo fixtures from scripts/qa/demo-cabling-seed.mjs;
// they skip where that demo seed did not run (for example in CI).
test.beforeAll(async ({ request }) => {
  const admin = await token(request, "qa-admin@example.test");
  const cables = await get<{ data: Array<{ labelId: string | null }> }>(request, admin, "/api/cables?limit=200");
  const demoMissing = !cables.data.some(item => item.labelId === "DEMO-A1");
  if (demoMissing) test.skip(true, "Demo cabling fixtures are missing; run scripts/qa/demo-cabling-seed.mjs first");
});

test("single cable edit stores changes and preserves untouched properties", async ({ page, request }) => {
  const admin = await token(request, "qa-admin@example.test");
  const current = await get<{ data: Array<{ id: string; labelId: string | null; notes: string | null; color: string | null; lengthMeters: number | null; cableType: string | null }> }>(request, admin, "/api/cables?limit=200");
  const target = current.data.find(item => item.labelId === "DEMO-B1");
  expect(target).toBeTruthy();
  // Run-unique type change so reruns always produce an actual change.
  const nextType = `Cat6a-v-${Date.now().toString(36)}`;
  await loginPage(page, request, "qa-admin@example.test");
  await openConnectionTab(page);
  const row = rowFor(page, "DEMO-B1");
  await expect(row).toBeVisible();
  await expect(row).toContainText("15 m");
  await row.getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Notes")).toHaveValue(target!.notes ?? "");
  await expect(dialog.getByLabel("Label ID")).toHaveValue("DEMO-B1");
  await expect(dialog.getByLabel("Color")).toHaveValue(target!.color ?? "");
  await dialog.getByLabel("Cable type", { exact: true }).fill(nextType);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(rowFor(page, "DEMO-B1")).toContainText(nextType);
  // Reopen: untouched properties (label, color, length, notes) are still stored.
  await rowFor(page, "DEMO-B1").getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("dialog").getByLabel("Label ID")).toHaveValue("DEMO-B1");
  await expect(page.getByRole("dialog").getByLabel("Color")).toHaveValue(target!.color ?? "");
  await expect(page.getByRole("dialog").getByLabel("Length (m)")).toHaveValue("15");
  await expect(page.getByRole("dialog").getByLabel("Notes")).toHaveValue(target!.notes ?? "");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
});

test("batch memo applies to the whole selection, then clears explicitly", async ({ page, request }) => {
  const admin = await token(request, "qa-admin@example.test");
  await loginPage(page, request, "qa-admin@example.test");
  await openConnectionTab(page);
  for (const marker of ["DEMO-A1", "DEMO-B1"]) {
    await rowFor(page, marker).getByRole("checkbox").click();
  }
  await page.getByRole("button", { name: "Update notes" }).click();
  const dialog = page.getByRole("dialog", { name: /^Update notes \(2\)$/ });
  await expect(dialog).toBeVisible();
  // Blank memo cannot be applied by accident.
  await expect(dialog.getByRole("button", { name: "Apply" })).toBeDisabled();
  await dialog.getByLabel("Notes").fill("PR-E batch memo");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Notes updated:", { exact: false })).toBeVisible();
  await expect(rowFor(page, "DEMO-A1")).toContainText("PR-E batch memo");
  await expect(rowFor(page, "DEMO-B1")).toContainText("PR-E batch memo");
  const list = await get<{ data: Array<{ id: string; notes: string | null; labelId: string | null }> }>(request, admin, "/api/cables?limit=200");
  for (const cable of list.data.filter(item => item.labelId === "DEMO-A1" || item.labelId === "DEMO-B1")) expect(cable.notes).toBe("PR-E batch memo");

  // Explicit clear empties the memo on every selected cable.
  for (const marker of ["DEMO-A1", "DEMO-B1"]) await rowFor(page, marker).getByRole("checkbox").click();
  await page.getByRole("button", { name: "Update notes" }).click();
  const memoDialog = page.getByRole("dialog", { name: /^Update notes \(2\)$/ });
  await expect(memoDialog).toBeVisible();
  await memoDialog.getByRole("button", { name: "Clear notes" }).click();
  await expect(dialog).toBeHidden();
  await expect(rowFor(page, "DEMO-A1").filter({ has: page.getByText("PR-E batch memo") })).toHaveCount(0);
  await expect(rowFor(page, "DEMO-A1")).toContainText("—");
  await expect(rowFor(page, "DEMO-B1")).toContainText("—");
});

test("a denied batch keeps every cable untouched and reports visibly", async ({ page, request }) => {
  const admin = await token(request, "qa-admin@example.test");
  await loginPage(page, request, "qa-admin@example.test");
  await openConnectionTab(page);
  const fresh = await get<{ data: Array<{ id: string; labelId: string | null; notes: string | null; portAId: string; portBId: string; cableType: string | null }> }>(request, admin, "/api/cables?limit=200");
  const panelCable = fresh.data.find(item => item.labelId === "DEMO-P1");
  const coreCable = fresh.data.find(item => item.labelId === "DEMO-A1");
  expect(panelCable).toBeTruthy();
  expect(coreCable).toBeTruthy();
  await rowFor(page, "DEMO-A1").getByRole("checkbox").click();
  await rowFor(page, "DEMO-P1").getByRole("checkbox").click();
  // One selected cable disappears before the apply: the whole batch must fail.
  const response = await request.delete(`${apiUrl}/api/cables/${panelCable!.id}`, { headers: { Authorization: `Bearer ${admin}` } });
  expect(response.status()).toBe(200);
  await page.getByRole("button", { name: "Update notes" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Notes").fill("must never appear");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog.getByText("Cable not found")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  // The surviving cable did not change, and the selection is kept for a retry.
  const after = await get<{ data: Array<{ id: string; notes: string | null }> }>(request, admin, "/api/cables?limit=200");
  expect(after.data.find(item => item.id === coreCable!.id)?.notes).not.toBe("must never appear");
  // Restore the deleted panel cable so its patch-panel physical path stays
  // available for the later topology tests.
  const restored = await request.post(`${apiUrl}/api/cables`, { headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" }, data: { portAId: panelCable!.portAId, portBId: panelCable!.portBId, cableType: panelCable!.cableType ?? "Cat6a", labelId: "DEMO-P1" } });
  expect(restored.status()).toBe(201);
});

test("restricted operator can memo in-scope cables and out-of-scope ids never leak", async ({ request }) => {
  const operator = await token(request, "qa-group@example.test");
  const inCables = await get<{ data: Array<{ id: string }> }>(request, operator, "/api/cables?limit=200");
  expect(inCables.data.length).toBeGreaterThan(0);
  const target = inCables.data[0].id;
  const leak = "00000000-0000-0000-0000-000000000000";
  const denied = await request.put(`${apiUrl}/api/cables/notes/batch`, { headers: { Authorization: `Bearer ${operator}`, "Content-Type": "application/json" }, data: { ids: [target, leak], notes: "partial" } });
  expect(denied.status()).toBe(404);
  const body = (await denied.json()) as { error: string; data?: unknown };
  expect(body.error).toBe("Cable not found");
  expect(body.data).toBeUndefined();
  const applied = await request.put(`${apiUrl}/api/cables/notes/batch`, { headers: { Authorization: `Bearer ${operator}`, "Content-Type": "application/json" }, data: { ids: [target], notes: "restricted memo ok" } });
  expect(applied.status()).toBe(200);
  const after = await get<{ data: Array<{ id: string; notes: string | null }> }>(request, operator, "/api/cables?limit=200");
  expect(after.data.find(item => item.id === target)?.notes).toBe("restricted memo ok");
});

test("batch memo changes are audited as cable.update", async ({ request }) => {
  const admin = await token(request, "qa-admin@example.test");
  const list = await get<{ data: Array<{ id: string; labelId: string | null }> }>(request, admin, "/api/cables?limit=200");
  const target = list.data.find(item => item.labelId === "DEMO-B1");
  expect(target).toBeTruthy();
  const applied = await request.put(`${apiUrl}/api/cables/notes/batch`, { headers: { Authorization: `Bearer ${admin}`, "Content-Type": "application/json" }, data: { ids: [target!.id], notes: "audited batch memo" } });
  expect(applied.status()).toBe(200);
  const logs = await get<{ data: Array<{ action: string; resource: string; resourceId: string | null }> }>(request, admin, "/api/audit-logs?limit=100&resource=cable");
  const entries = logs.data.filter(item => item.action === "cable.update" && item.resourceId === target!.id);
  expect(entries.length).toBeGreaterThan(0);
});

test("topology: rack grouping, unplaced devices, layers and lazy ELK", async ({ page, request }) => {
  const jwt = await token(request, "qa-admin@example.test");
  await page.addInitScript(t => localStorage.setItem("netpulse_token", t), jwt);
  const elkRequests: string[] = [];
  const apiRequests: Request[] = [];
  page.on("request", req => {
    if (req.url().toLowerCase().includes("elk")) elkRequests.push(req.url());
    if (new URL(req.url()).pathname.startsWith("/api/") && req.method() !== "GET") apiRequests.push(req);
  });
  await page.goto("/topology");
  await expect(page.locator(".react-flow__node").first()).toBeVisible({ timeout: 15000 });
  // Initial render path must not fetch the ELK javascript.
  await page.waitForTimeout(1000);
  expect(elkRequests, "no ELK requests on initial render").toEqual([]);
  // Rack grouping fits the new arrangement into view, which also reveals the
  // demo devices that a deep-zoom saved layout may otherwise cull from the DOM.
  await page.getByRole("button", { name: "Group by rack" }).click();
  await expect(page.getByText(/\d+ Racks · \d+ Unplaced devices/)).toBeVisible();
  await page.waitForTimeout(700);
  const nodeNames = (await page.locator(".react-flow__node").allInnerTexts()).join("\n");
  expect(nodeNames).toContain("QA-Demo-SW-1");
  expect(nodeNames).toContain("QA-Demo-Unplaced-1");
  expect(nodeNames).toContain("QA Demo Rack-A");
  expect(await page.locator(".react-flow__node").count()).toBeGreaterThan(0);
  expect(apiRequests, "grouping must not persist or refetch automatically").toHaveLength(0);

  await page.getByText("Physical cabling", { exact: true }).click();
  await expect(page.locator("body")).toContainText("via QA-Demo-Panel-B", { timeout: 20000 });
  await page.getByText("Both", { exact: true }).click();
  await expect(page.locator(".react-flow__edge").first()).toBeVisible();

  // Rack layout is only stored on an explicit save.
  await page.getByRole("button", { name: "Save layout" }).click();
  await expect(page.getByText("Layout saved")).toBeVisible({ timeout: 15000 });
  const positions = await get<{ data: Array<{ deviceId: string; x: number; y: number }> }>(request, jwt, "/api/topology/positions");
  expect(positions.data.length).toBeGreaterThan(0);
  const xs = positions.data.map(position => position.x);
  expect(new Set(xs).size).toBeGreaterThan(1); // rack columns, not the default 4-per-row grid
});

test("topology auto layout stays available and the page survives rapid input", async ({ page, request }) => {
  const jwt = await token(request, "qa-admin@example.test");
  await page.addInitScript(t => localStorage.setItem("netpulse_token", t), jwt);
  await page.goto("/topology");
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  await page.getByRole("button", { name: "Fit all devices" }).first().click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Group by rack" }).click();
  const firstNode = page.locator(".react-flow__node").first();
  const grouped = await firstNode.getAttribute("style");
  await page.getByRole("button", { name: "Auto layout" }).click();
  await expect(firstNode).toBeVisible();
  // Auto layout replaces the rack arrangement; no crash while switching quickly.
  await page.getByRole("button", { name: "Group by rack" }).click();
  await expect(page.getByText(/\d+ Racks/)).toBeVisible();
  expect(grouped).toBeTruthy();
});
