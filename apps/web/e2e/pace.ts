import { test } from "@playwright/test";

const apiUrl = process.env.TEST_API_URL ?? "http://localhost:4000";
const MIN_REMAINING = 60;

// The API allows 200 requests/min per IP and one browser test can use ~50 of them. Before each test,
// read the remaining budget and, when it is low, sleep until the window resets instead of hitting 429s.
export async function paceBrowserTest() {
  const delay = Number(process.env.QA_BROWSER_PACE_MS ?? 0);
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
  const response = await fetch(`${apiUrl}/api/auth/me`);
  const remaining = Number(response.headers.get("x-ratelimit-remaining") ?? Number.POSITIVE_INFINITY);
  const reset = Number(response.headers.get("x-ratelimit-reset") ?? 0);
  if (response.status !== 429 && remaining >= MIN_REMAINING) return;
  const wait = (reset > 0 ? reset : 60) * 1000 + 1000;
  test.setTimeout(test.info().timeout + wait);
  await new Promise(resolve => setTimeout(resolve, wait));
}
