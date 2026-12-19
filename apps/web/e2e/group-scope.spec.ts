import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { paceBrowserTest } from "./pace";

test.beforeEach(paceBrowserTest);

const apiUrl = process.env.TEST_API_URL ?? "http://localhost:4000";
const password = "QA-local-2026!";
const OUT_NAMES = ["QA-Scope-Out-1", "QA-Scope-Out-2"];
const OUT_IPS = ["172.28.242.21", "172.28.242.22"];
const OUT_SECRETS = [...OUT_NAMES, ...OUT_IPS, "QA Group Out"];

interface PortRow { id: string; name: string; peer: unknown; peerRestricted: boolean }
interface Fixtures { rackId: string; ids: Record<string, string>; ports: Record<string, string> }

const tokens = new Map<string, string>();
async function token(request: APIRequestContext, email: string) {
  const known = tokens.get(email);
  if (known) return known;
  const response = await request.post(`${apiUrl}/api/auth/login`, { data: { email, password } });
  expect(response.ok()).toBe(true);
  const { token: jwt } = (await response.json()) as { token: string };
  tokens.set(email, jwt);
  return jwt;
}

async function get<T>(request: APIRequestContext, jwt: string, path: string): Promise<T> {
  const response = await request.get(`${apiUrl}${path}`, { headers: { Authorization: `Bearer ${jwt}` } });
  expect(response.status(), path).toBe(200);
  return (await response.json()) as T;
}

let cached: Fixtures | null = null;
async function fixtures(request: APIRequestContext): Promise<Fixtures> {
  if (cached) return cached;
  const admin = await token(request, "qa-admin@example.test");
  const ids: Record<string, string> = {};
  const ports: Record<string, string> = {};
  for (const name of ["QA-Scope-In-1", "QA-Scope-In-2", ...OUT_NAMES]) {
    const found = (await get<{ data: Array<{ id: string; name: string }> }>(request, admin, `/api/devices?search=${name}`)).data.find(item => item.name === name);
    expect(found, `fixture device ${name}`).toBeTruthy();
    ids[name] = found!.id;
    for (const port of (await get<{ data: PortRow[] }>(request, admin, `/api/cables/ports?deviceId=${found!.id}`)).data) ports[`${name}/${port.name}`] = port.id;
  }
  const rack = (await get<{ data: Array<{ id: string; name: string }> }>(request, admin, "/api/racks")).data.find(item => item.name === "QA Scope Rack");
  expect(rack, "fixture rack").toBeTruthy();
  cached = { rackId: rack!.id, ids, ports };
  return cached;
}

function expectNoOutData(value: unknown, label: string) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of OUT_SECRETS) expect(text, `${label} must not contain ${secret}`).not.toContain(secret);
}

async function login(page: Page, request: APIRequestContext) {
  const jwt = await token(request, "qa-group@example.test");
  await page.addInitScript(value => {
    localStorage.setItem("netpulse_locale", "en");
    localStorage.setItem("netpulse_token", value);
  }, jwt);
}

async function bodyText(page: Page) {
  return page.locator("body").innerText();
}

test("rack detail shows OUT equipment only as Restricted units", async ({ page, request }) => {
  const { rackId } = await fixtures(request);
  await login(page, request);
  await page.goto(`/racks/${rackId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("QA Scope Rack");
  await expect(page.getByRole("button", { name: /^QA-Scope-In-1,/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^QA-Scope-In-2,/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^QA-Scope-Panel,/ })).toBeVisible();
  const restricted = page.getByRole("button", { name: /^Restricted,/ });
  await expect(restricted).toHaveCount(2);
  expectNoOutData(await bodyText(page), "rack page");
  await restricted.first().click();
  await expect(page.getByRole("heading", { level: 2, name: "Restricted", exact: true })).toBeVisible();
  const text = await bodyText(page);
  expectNoOutData(text, "rack page after selecting a restricted unit");
  await expect(page.getByRole("link", { name: /QA-Scope/ })).toHaveCount(0);
  await expect(page.getByText("Ports", { exact: true })).toHaveCount(0);
});

test("device cabling tab hides OUT peers and trace hops", async ({ page, request }) => {
  const { ids } = await fixtures(request);
  await login(page, request);
  await page.goto(`/devices/${ids["QA-Scope-In-2"]}`);
  await page.getByRole("tab", { name: "Ports & cabling", exact: true }).click();
  const direct = page.getByRole("row").filter({ hasText: "Gi2" });
  await expect(direct).toContainText("Restricted");
  expectNoOutData(await bodyText(page), "in-2 cabling tab");

  await page.goto(`/devices/${ids["QA-Scope-In-1"]}`);
  await page.getByRole("tab", { name: "Ports & cabling", exact: true }).click();
  const viaPanel = page.getByRole("row").filter({ hasText: "Gi2" });
  await expect(viaPanel).toContainText("QA-Scope-Panel");
  await viaPanel.getByText("Trace path", { exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Through patch panel");
  const hops = dialog.locator("ol > li");
  await expect(hops).toHaveCount(4);
  await expect(hops.nth(0)).toContainText("QA-Scope-In-1");
  await expect(hops.nth(1)).toContainText("QA-Scope-Panel");
  await expect(hops.nth(3)).toHaveText("Restricted");
  expectNoOutData(await dialog.innerText(), "trace dialog");
});

test("cables page excludes OUT cables and masks verification", async ({ page, request }) => {
  await fixtures(request);
  await login(page, request);
  await page.goto("/cables");
  await expect(page.getByRole("heading", { level: 1, name: "Cables" })).toBeVisible();
  const table = page.getByRole("table").first();
  await expect(table).toContainText("QA-Scope-In-1 · Gi1");
  await expect(table).toContainText("QA-Scope-In-2 · Gi1");
  expectNoOutData(await bodyText(page), "connections tab");

  await page.getByRole("tab", { name: "Verification", exact: true }).click();
  const conflicts = page.getByRole("table").filter({ hasText: "LLDP sees" });
  const row = conflicts.getByRole("row").filter({ hasText: "QA-Scope-In-2 · Gi2" });
  await expect(row).toContainText("Restricted");
  for (const label of ["LLDP links checked:", "New suggestions:", "Removed suggestions:"]) {
    await expect(page.getByText(label, { exact: true }).locator("..")).toContainText("—");
  }
  expectNoOutData(await bodyText(page), "verification tab");
});

test("topology graph has no OUT nodes, links or placements", async ({ page, request }) => {
  await fixtures(request);
  await login(page, request);
  await page.goto("/topology");
  const nodes = page.locator(".react-flow__node");
  await expect(nodes.first()).toBeVisible();
  await expect(nodes).toHaveCount(2);
  await expect(nodes.filter({ hasText: "QA-Scope-In-1" })).toContainText("QA Scope Rack");
  await expect(nodes.filter({ hasText: "QA-Scope-In-2" })).toContainText("QA Scope Rack");
  await page.getByText("Physical cabling", { exact: true }).click();
  expectNoOutData(await bodyText(page), "topology page");
});

test.describe("API responses for a group-scoped user", () => {
  test("rack detail masks OUT units", async ({ request }) => {
    const { rackId } = await fixtures(request);
    const jwt = await token(request, "qa-group@example.test");
    const rack = await get<{ units: Array<{ restricted: boolean; deviceId: string | null; deviceName: string | null; deviceIp: string | null; label: string | null }> }>(request, jwt, `/api/racks/${rackId}`);
    expectNoOutData(rack, "GET /api/racks/:id");
    const restricted = rack.units.filter(unit => unit.restricted);
    expect(restricted).toHaveLength(2);
    for (const unit of restricted) expect(unit).toMatchObject({ deviceId: null, deviceName: null, deviceIp: null, label: "Restricted" });
    expectNoOutData(await get(request, jwt, "/api/racks"), "GET /api/racks");
    expectNoOutData(await get(request, jwt, "/api/racks/panels"), "GET /api/racks/panels");
  });

  test("cables, ports and traces do not expose OUT devices", async ({ request }) => {
    const { ids, ports } = await fixtures(request);
    const jwt = await token(request, "qa-group@example.test");
    for (const path of ["/api/cables?limit=200", "/api/cables?status=suggested&limit=200", "/api/cables?status=confirmed&limit=200"]) {
      const list = await get<{ data: Array<{ portA: { deviceName: string | null } | null; portB: { deviceName: string | null } | null }> }>(request, jwt, path);
      expectNoOutData(list, path);
      expect(list.data.length, path).toBeGreaterThan(0);
    }
    const in2 = await get<{ data: PortRow[] }>(request, jwt, `/api/cables/ports?deviceId=${ids["QA-Scope-In-2"]}`);
    expectNoOutData(in2, "ports of In-2");
    const restrictedPort = in2.data.find(port => port.name === "Gi2");
    expect(restrictedPort).toMatchObject({ peer: null, peerRestricted: true });
    const in1 = await get<{ data: PortRow[] }>(request, jwt, `/api/cables/ports?deviceId=${ids["QA-Scope-In-1"]}`);
    expectNoOutData(in1, "ports of In-1");

    const outPorts = await request.get(`${apiUrl}/api/cables/ports?deviceId=${ids["QA-Scope-Out-1"]}`, { headers: { Authorization: `Bearer ${jwt}` } });
    expect([403, 404]).toContain(outPorts.status());
    expectNoOutData(await outPorts.text(), "ports of an OUT device");
    const outTrace = await request.get(`${apiUrl}/api/cables/trace/${ports["QA-Scope-Out-1/Gi1"]}`, { headers: { Authorization: `Bearer ${jwt}` } });
    expect(outTrace.status()).toBe(404);
    const outPlacement = await request.get(`${apiUrl}/api/racks/by-device/${ids["QA-Scope-Out-1"]}`, { headers: { Authorization: `Bearer ${jwt}` } });
    expect(outPlacement.status()).toBe(404);

    const trace = await get<{ hops: Array<{ restricted: boolean; port: unknown }> }>(request, jwt, `/api/cables/trace/${ports["QA-Scope-In-1/Gi2"]}`);
    expectNoOutData(trace, "trace through patch panel");
    expect(trace.hops).toHaveLength(4);
    expect(trace.hops[3]).toMatchObject({ restricted: true, port: null });
  });

  test("suggestion runs mask the conflicting OUT peer", async ({ request }) => {
    await fixtures(request);
    const jwt = await token(request, "qa-group@example.test");
    const latest = await get<{ data: { id: string; edges: number | null; created: number | null; removed: number | null; conflicts: Array<{ sourceDeviceName: string; localPort: string; conflictingPeer: string | null; conflictingPeerRestricted?: boolean; conflictingCableId?: string }> } }>(request, jwt, "/api/cables/suggestion-runs/latest");
    expectNoOutData(latest, "suggestion-runs/latest");
    expect(latest.data).toMatchObject({ edges: null, created: null, removed: null });
    const conflict = latest.data.conflicts.find(item => item.sourceDeviceName === "QA-Scope-In-2" && item.localPort === "Gi2");
    expect(conflict).toMatchObject({ conflictingPeer: null, conflictingPeerRestricted: true });
    expect(conflict?.conflictingCableId).toBeUndefined();
    const runs = await get<{ data: Array<{ id: string }> }>(request, jwt, "/api/cables/suggestion-runs?limit=20");
    expectNoOutData(runs, "suggestion-runs");
    expectNoOutData(await get(request, jwt, `/api/cables/suggestion-runs/${latest.data.id}`), "suggestion-runs/:id");
  });

  test("topology graph contains only IN devices, links and placements", async ({ request }) => {
    const { ids } = await fixtures(request);
    const jwt = await token(request, "qa-group@example.test");
    const graph = await get<{ nodes: Array<{ id: string }>; edges: unknown[]; placements: Array<{ deviceId: string }>; physicalLinks: Array<{ sourceDeviceId: string; targetDeviceId: string }> }>(request, jwt, "/api/topology/graph");
    expectNoOutData(graph, "topology graph");
    const allowed = new Set([ids["QA-Scope-In-1"], ids["QA-Scope-In-2"]]);
    expect(graph.nodes.map(node => node.id).sort()).toEqual([...allowed].sort());
    expect(graph.placements.length).toBeGreaterThan(0);
    for (const placement of graph.placements) expect(allowed.has(placement.deviceId)).toBe(true);
    expect(graph.physicalLinks.length).toBeGreaterThan(0);
    for (const link of graph.physicalLinks) { expect(allowed.has(link.sourceDeviceId)).toBe(true); expect(allowed.has(link.targetDeviceId)).toBe(true); }
    for (const edge of graph.edges as Array<{ sourceDeviceId: string; targetDeviceId: string }>) { expect(allowed.has(edge.sourceDeviceId)).toBe(true); expect(allowed.has(edge.targetDeviceId)).toBe(true); }
    const logical = await get<typeof graph>(request, jwt, "/api/topology/graph?includePhysical=false");
    expect(logical.nodes).toEqual(graph.nodes);
    expect(logical.edges).toHaveLength(graph.edges.length);
    expect(logical.edges).toEqual(expect.arrayContaining(graph.edges));
    expect(logical.placements).toHaveLength(graph.placements.length);
    expect(logical.placements).toEqual(expect.arrayContaining(graph.placements));
    expect(logical.physicalLinks).toEqual([]);
    const physical = await get<{ data: typeof graph.physicalLinks }>(request, jwt, "/api/topology/physical-links");
    expect(physical.data).toHaveLength(graph.physicalLinks.length);
    expect(physical.data).toEqual(expect.arrayContaining(graph.physicalLinks));
  });

  test("device listing and groups do not expose OUT resources", async ({ request }) => {
    await fixtures(request);
    const jwt = await token(request, "qa-group@example.test");
    expectNoOutData(await get(request, jwt, "/api/devices?limit=200"), "devices");
    expectNoOutData(await get(request, jwt, "/api/device-groups?limit=200"), "device-groups");
  });

  test("AI physical context is masked for restricted users", async () => {
    test.skip(true, "No endpoint returns the assembled AI physical context without calling a provider; masking is covered by the AI mock-based test.");
  });
});
