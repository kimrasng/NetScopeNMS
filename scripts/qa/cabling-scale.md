# Manual cabling scale benchmark

Use a separate checkout without local `.env` files, Node 22–24, Yarn 1.22,
Docker Compose, and a local Playwright Chromium installation. Run from the
repository root. The Compose services bind only to loopback and use fixed,
disposable credentials and the `netpulse-cabling-scale` project and database.
The harness checks the running containers' project labels, checkout and port
bindings and the database name before touching data. Seeding also requires a
fresh API setup and an empty rack and device inventory.

```sh
yarn install --frozen-lockfile
yarn playwright install chromium
mkdir -p "$PWD/../cabling-scale-evidence"
docker compose -f docker-compose.cabling-scale.yml up -d --build --wait
node scripts/qa/cabling-scale.mjs seed ../cabling-scale-evidence/seed.json
NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=http://127.0.0.1:24000 yarn workspace @netpulse/web build
NEXT_TELEMETRY_DISABLED=1 yarn workspace @netpulse/web start --hostname 127.0.0.1 --port 23000
```

Use another terminal in the same checkout for these commands. Run the API and
browser phases sequentially and leave at least a minute between them for the
normal production request limit. Browser and API samples include per-trial
correctness checks. A failed check leaves the JSON in place and returns a
nonzero exit code. Compare the recorded durations with the targets below.

```sh
node scripts/qa/cabling-scale.mjs api ../cabling-scale-evidence/api.json
node scripts/qa/cabling-scale.mjs plans ../cabling-scale-evidence/plans.json
node scripts/qa/cabling-scale.mjs browser ../cabling-scale-evidence/browser.json
docker compose -f docker-compose.cabling-scale.yml exec -T api cat /sys/fs/cgroup/memory.peak
docker compose -f docker-compose.cabling-scale.yml exec -T postgres cat /sys/fs/cgroup/memory.peak
```

For a before-and-after comparison, copy the Compose file and the two harness
files into an isolated checkout of the baseline, run the same procedure, and
retain the results under distinct filenames. To reuse the exact seeded IDs on
both sides, advance that same disposable checkout to the candidate revision,
rebuild the API image and web build, and keep the database volume. Run both
phases against fresh application processes and keep the hardware, Compose
resources, and browser settings fixed. When finished, stop the web process
with Ctrl-C in its terminal and remove this Compose project's disposable volume.

```sh
docker compose -f docker-compose.cabling-scale.yml down -v
```

## Fixture and checks

- 200 42U racks with 3,000 placed devices (15 per rack), one paired front/rear patch panel per rack and rear PDUs in half the racks. Rack height usage includes 1U and 2U devices and shared front/rear positions.
- 90,000 device ports and 10,000 reciprocal panel ports. Of the 40,000 confirmed cables, 30,000 provide direct device paths and 10,000 form 5,000 two-cable panel paths. The endpoint assignment includes same-rack and cross-rack paths. All 80,000 occupied ports are unique and 20,000 are disconnected.
- 30,000 fresh LLDP observations include 16,000 direct confirmed matches, 5,000 panel matches, 3,000 confirmed path conflicts, 3,000 unresolved observations with missing local and unregistered remote port names, and 3,000 new suggestions. Some observations use inferred ports. History starts with 100 manual and 100 automatic runs.
- The API is authenticated through the normal login route. Reads assert totals, pagination and endpoint and hop counts. Each manual recommendation run asserts its classification counts, persisted cables and reloaded run. A temporary snapshot restores history and suggestions between trials. Inventory and endpoint uniqueness are rechecked at phase boundaries.
- Each CSV contains 5,000 valid rows. Placement imports add 100 50U racks and 5,000 blank units. Cable imports connect existing free ports disjoint from suggestion endpoints. Both flows check all created rows in PostgreSQL and re-read a representative rack or cable path through the API. The browser uses the real file chooser input, preview and confirmation. Fixture rows added by each trial are removed before the next trial.
- One user and one active request or browser workflow at a time. API reads use three warmups and 12 observations per route with nearest-rank p50/p95. API times include reading and parsing the JSON. Mutations and browser workflows use three independent samples. Verification queries and cleanup occur outside the measured interval.
- Chromium uses fresh contexts at 1440×1000 with an authenticated session. Navigation time starts before document navigation and ends at the animation frame callback after the named rack row, placed device, cable row, or seeded topology node becomes visible. The viewport determines which topology devices are visible after fitting the graph. CSV browser timing runs from clicking Preview or Import to the corresponding result appearing. The browser JSON also records topology resource timing, main-thread long tasks, and aggregate Chromium process RSS sampled at 250 ms. cgroup peaks include cache and other memory charged to the container. The DB peak is cumulative if the volume and container are reused.

## Recorded run

The baseline was `9eae4fb4e1212ab04faa3aa8a1df4d2a38507417`. Both sides reused
one seeded volume on an Apple M3 Mac with 8 logical cores and 16 GiB RAM, macOS
27.2.1 and Docker Engine 29.8.0 with 8 VM vCPUs and 7.75 GiB VM RAM. The API
and PostgreSQL containers each had 2 CPUs and 2 GiB RAM. Redis had 1 CPU and
256 MiB RAM. API Node was 22.24.0, PostgreSQL was 16.16, and the host used
Node 24.20.0, Next.js 14.2.35 and Playwright 1.56.1 with bundled Chromium.
Production Next.js builds took 35.34 seconds before and 109.41 seconds for
the final build. Background workstation load varied, including a load
average of 26.36 / 19.46 / 12.61 during final browser trials.

API results are milliseconds. Read rows use p50/p95 and write rows give the
three raw observations in run order.

| API path | Target | Baseline | Candidate first | Candidate repeat |
| --- | ---: | ---: | ---: | ---: |
| Rack list | 300 | 12 / 96 | 13 / 97 | 10 / 16 |
| Rack detail | 300 | 6 / 7 | 7 / 38 | 5 / 7 |
| Confirmed cable list, 50 rows | 500 | 27 / 35 | 45 / 279 | 24 / 29 |
| Direct path, 2 hops | 200 | 6 / 8 | 8 / 32 | 5 / 7 |
| Patch-panel path, 4 hops | 200 | 7 / 13 | 9 / 60 | 6 / 6 |
| Topology graph | 1,500 | HTTP 500 in 15/15 (12/12 measured) | 1,000 / 2,796 | 740 / 770 |
| Generate recommendations | 30,000 | HTTP 500 at 691 / 761 / 764 | 1,451 / 1,390 / 1,429 | 1,379 / 1,318 / 1,379 |
| Placement CSV preview | 15,000 | 155 / 75 / 67 | 72 / 58 / 46 | 68 / 61 / 43 |
| Placement CSV commit | 15,000 | 299 / 270 / 266 | 299 / 255 / 277 | 307 / 347 / 257 |
| Cable CSV preview | 15,000 | 398 / 450 / 340 | 316 / 329 / 281 | 299 / 316 / 279 |
| Cable CSV commit | 15,000 | 708 / 657 / 675 | 672 / 685 / 665 | 675 / 657 / 646 |

The full graph missed its p95 target on the first candidate run. Two of 12
measured responses took over 1.5 seconds. The same build met the target on
repeat. It returned HTTP 200 in all 30 trials across both runs. The logical
graph (11,469,293 bytes) measured 440 / 271 / 268 ms, then 275 / 287 / 288 ms.
The separately requested 35,000 physical links (9,753,010 bytes) measured
454 / 460 / 467 ms, then 464 / 471 / 463 ms. Neither candidate run had HTTP
errors or timeouts in the measured API or browser samples.

The baseline graph exceeded the PostgreSQL driver's bind parameter limit.
The recommendation request raised `RangeError` while preparing expanded
endpoint lists. The new UUID array queries use one bind per array. Link and
recommendation derivation build the trace lookups once and reuse them across
paths. The full graph returned 3,000 devices, 30,000 logical edges and 35,000
physical links (21,222,292 uncompressed bytes). The initial browser request
now fetches the logical graph and placements. The physical layer fetches
the same scoped physical links on selection. The browser renders the graph
elements in the viewport and paginates the connection table in groups of 50.
The intermediate browser build with the viewport and table changes while
still loading the full graph showed a seeded node in 4.20 / 4.61 / 5.53 seconds
on a separate diagnostic run.

Browser results are milliseconds. Each navigation sampled three new contexts.
The physical-layer and next-page interaction checks used one additional
sample each in the third topology context.

| First browser data | Target | Baseline | Candidate first | Candidate repeat |
| --- | ---: | ---: | ---: | ---: |
| Rack list | 2,000 | 421 / 257 / 322 | 1,305 / 1,095 / 773 | 365 / 305 / 251 |
| Rack detail | 2,000 | 240 / 220 / 186 | 1,688 / 1,164 / 1,204 | 240 / 438 / 257 |
| Cable list | 2,000 | 260 / 272 / 316 | 1,139 / 1,118 / 1,672 | 928 / 405 / 450 |
| Logical topology node | 2,000 | HTTP 500 in 3/3 | 3,842 / 3,977 / 5,629 | 1,500 / 1,403 / 1,422 |
| Placement file preview | 15,000 | 304 / 219 / 307 | 2,291 / 1,241 / 1,314 | 251 / 223 / 202 |
| Placement file commit | 15,000 | 514 / 707 / 699 | 4,578 / 2,349 / 2,396 | 403 / 402 / 397 |
| Cable file preview | 15,000 | 1,050 / 899 / 543 | 3,244 / 1,525 / 1,417 | 539 / 507 / 493 |
| Cable file commit | 15,000 | 1,088 / 1,097 / 1,141 | 4,209 / 2,204 / 2,788 | 888 / 763 / 817 |

The logical topology first display missed the 2-second target in all three
first trials and met it in all three repeat trials. In the first run, the
logical fetch took 1.90–2.89 seconds in Chromium resource timing. It took
another 1.30–1.73 seconds after the response to show a node. The physical
layer displayed an edge after 6.71 seconds in the first run and 1.09 seconds
on repeat. Page two showed a different first connection and 50 rows after
567 ms in the first run and 158 ms on repeat. These runs establish the
observed variance on this host. The two topology latency targets were not
consistently met.

`EXPLAIN (ANALYZE, BUFFERS)` captures representative rack, cable, trace,
topology and recommendation queries. On the final build, the array-based
endpoint lookup used a sequential scan and took 12.7 ms (80,000 result rows).
The array-based recommendation cable lookup took 10.3 ms. These timings
exclude transfer to Node, JSON building and browser rendering. The baseline
oversized bind query failed before execution and has no successful query plan.

Peak memory was 612 MiB for the baseline API container and 366 MiB for the
final API-only phase (308 MiB for the final browser phase). The PostgreSQL
container's cumulative peak was 396 MiB after baseline and 588 MiB after
the final run on the same container. Chromium's sampled aggregate RSS was
507 MiB at baseline, 3,015 MiB on the intermediate API fix with the original
browser build, and 615 MiB on the final browser build. Baseline API errors
short-circuited the browser topology flow.

The scale benchmark is manual. Local raw results and screenshots are kept
outside Git. The existing informational cabling QA job and integration suite
continue to cover SNMP discovery and feature behavior on smaller fixtures.
