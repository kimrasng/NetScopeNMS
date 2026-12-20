import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { paceBrowserTest } from "./pace";

test.beforeEach(paceBrowserTest);

// PR-F rack advanced: full/left/right slots, keyboard-only 1U placement moves and rack duplication.
// Fixtures are created through the API with run-unique names, so the spec is self-contained.
const apiUrl = process.env.TEST_API_URL ?? "http://localhost:4000";
const password = "QA-local-2026!";
const RUN = Date.now().toString(36);
const RACK = `PRF E2E Rack ${RUN}`;
const DEV = `PRF E2E Dev ${RUN}`;
const COPY = `PRF E2E Copy ${RUN}`;
let rackId = "";
let token = "";

async function loginRequest(request: APIRequestContext) {
  if (token) return token;
  const response = await request.post(`${apiUrl}/api/auth/login`, { data: { email: "qa-admin@example.test", password } });
  expect(response.ok(), "login qa-admin").toBe(true);
  const { token: jwt } = (await response.json()) as { token: string };
  token = jwt;
  return jwt;
}

async function api<T>(request: APIRequestContext, path: string, method: string, body?: unknown): Promise<{ status: number; data: T }> {
  const response = await request.fetch(`${apiUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await loginRequest(request)}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { data: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status(), data: JSON.parse(text || "{}") as T };
}

async function loginPage(page: Page, request: APIRequestContext) {
  await page.addInitScript(value => localStorage.setItem("netpulse_token", value), await loginRequest(request));
  await page.addInitScript(() => localStorage.setItem("netpulse_locale", "en"));
}

async function openRack(page: Page, request: APIRequestContext, id: string) {
  await loginPage(page, request);
  await page.goto(`/racks/${id}`);
  await expect(page.getByRole("heading", { name: /PRF E2E/, exact: true })).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  const device = await api<{ id: string }>(request, "/api/devices", "POST", { name: DEV, ip: "192.0.2.77", type: "switch", pollingEnabled: false });
  expect(device.status).toBe(201);
  const rack = await api<{ id: string }>(request, "/api/racks", "POST", { name: RACK, site: "PRF", room: "E2E", totalUnits: 8 });
  expect(rack.status).toBe(201);
  rackId = rack.data.id;
  const unit = await api(request, `/api/racks/${rackId}/units`, "POST", { kind: "device", deviceId: device.data.id, startUnit: 2, slot: "left", face: "front" });
  expect(unit.status).toBe(201);
  // Blocks ArrowDown: for ascending numbering, moving the U2 device one U down reaches this full-width PDU at U1.
  expect((await api(request, `/api/racks/${rackId}/units`, "POST", { kind: "pdu", label: "U1 Block", startUnit: 1, face: "front" })).status).toBe(201);
  expect((await api(request, `/api/racks/${rackId}/units`, "POST", { kind: "pdu", label: "U4 Wall", startUnit: 4, face: "front" })).status).toBe(201);
  const panel = await api<{ id: string }>(request, `/api/racks/${rackId}/units`, "POST", { kind: "patch_panel", label: `PP E2E ${RUN}`, startUnit: 6, face: "both" });
  expect(panel.status).toBe(201);
  expect((await api(request, `/api/racks/units/${panel.data.id}/patch-panel-ports`, "POST", { count: 2 })).status).toBe(201);
  // An in-rack cable that must not appear in the duplicated rack.
  const cable = await api(request, "/api/rack-import/commit", "POST", { kind: "cables", csv: `a_device,a_port,b_device,b_port,label_id\n${DEV},Gi1,panel:PP E2E ${RUN},1F,PRF-E2E-CABLE\n` });
  expect(cable.status).toBe(200);
});

test("elevation draws half-width placements and keeps occupied halves placeable", async ({ page, request }) => {
  await openRack(page, request, rackId);
  const left = page.getByRole("button", { name: new RegExp(`${DEV}, Left half, U2`) });
  await expect(left).toBeVisible();
  await expect(page.getByRole("button", { name: "Place equipment on the right at U2", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /U1 Block, U1/, exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Place equipment at U1", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: "Place equipment at U4", exact: true })).toBeHidden();
  // A fully free unit still shows one full-width placeable slot.
  await expect(page.getByRole("button", { name: "Place equipment at U5", exact: true })).toBeVisible();
});

test("placing equipment from a free half slot keeps the chosen slot", async ({ page, request }) => {
  await openRack(page, request, rackId);
  await page.getByRole("button", { name: "Place equipment on the right at U2", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Equipment type", { exact: true }).click();
  await page.getByRole("option", { name: "PDU", exact: true }).click();
  await expect(dialog.getByLabel("Slot", { exact: true })).toContainText("Right half");
  await dialog.getByLabel("Label", { exact: true }).fill("U2 Bench");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /U2 Bench, Right half, U2/ })).toBeVisible();
});

test("keyboard moves the selected placement by one U with conflict feedback", async ({ page, request }) => {
  await openRack(page, request, rackId);
  const unit = page.getByRole("button", { name: new RegExp(`${DEV}, Left half, U2`) });
  await unit.click();
  await expect(unit).toBeFocused();
  // For ascending numbering, ArrowDown moves the placement towards the bottom; the U1 slot collides with the full-width PDU there.
  await unit.press("ArrowDown");
  await expect(page.getByText("Unit 1 is already occupied", { exact: true })).toBeVisible();
  await expect(unit).toBeFocused();
  await expect(page.getByRole("button", { name: new RegExp(`${DEV}, Left half, U2`) })).toBeVisible();
  // ArrowUp reaches free U3 and the move is announced.
  await unit.press("ArrowUp");
  await expect(page.getByText("Placement moved. U3", { exact: true })).toBeVisible();
  const atU3 = page.getByRole("button", { name: new RegExp(`${DEV}, Left half, U3`) });
  await expect(atU3).toBeVisible();
  await expect(atU3).toBeFocused();
  // The move buttons continue the same flow by one U at a time.
  await page.getByRole("button", { name: /Move down 1U \(U2\)/ }).click();
  await expect(page.getByText("Placement moved. U2", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(`${DEV}, Left half, U2`) })).toBeVisible();
});

test("rack duplication copies the elevation without managed devices or cables", async ({ page, request }) => {
  await openRack(page, request, rackId);
  await page.getByRole("button", { name: "Duplicate rack", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("New rack name", { exact: true }).fill(COPY);
  await dialog.getByRole("button", { name: "Duplicate rack", exact: true }).click();
  await page.waitForURL(/\/racks\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: COPY, exact: true })).toBeVisible();
  // The managed device seat became an anonymous reservation; the device itself is nowhere.
  await expect(page.getByRole("button", { name: "Reserved space, Left half, U2", exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(DEV);
  await expect(page.locator("body")).not.toContainText("PRF-E2E-CABLE");
  // No cable record followed: every copied panel port reports neither peer nor cable.
  const portsResponse = page.waitForResponse(response => response.url().includes("/api/cables/ports") && response.url().includes("rackUnitId"));
  await page.getByRole("button", { name: new RegExp(`PP E2E ${RUN}, U6`) }).click();
  const portRows: { data: Array<{ peer: unknown; cable: unknown }> } = await (await portsResponse).json();
  expect(portRows.data).toHaveLength(4);
  expect(portRows.data.every(port => port.peer === null && port.cable === null)).toBe(true);
  // The original rack keeps the device, both halves and its own cable.
  await openRack(page, request, rackId);
  await expect(page.getByRole("button", { name: new RegExp(`${DEV}, Left half, U2`) })).toBeVisible();
  await expect(page.getByRole("button", { name: /U2 Bench, Right half, U2/ })).toBeVisible();
});

test("duplicate rack action is available from the rack list", async ({ page, request }) => {
  await loginPage(page, request);
  await page.goto("/racks");
  const row = page.getByRole("row").filter({ hasText: RACK });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Duplicate rack", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("New rack name", { exact: true })).toBeVisible();
  // Cancel keeps the user on the list without creating anything.
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
});
