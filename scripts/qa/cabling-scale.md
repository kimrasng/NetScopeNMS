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

## Topology follow-up on `7b32e5c`

An independent verification before the follow-up used three runs on an M3
with 8 logical cores and 16 GiB RAM and the same production builds and
Compose limits. Each API run had three warmups and 12 measured reads. Full
graph p95 was 732 / 730 / 757 ms. In Chromium, the first visible logical
node took 1.08–1.35 seconds, the first visible link 1.08–1.26 seconds, and
zoom was applied 1.41–1.56 seconds after navigation began. The original slow
run included 2.717 seconds in Fastify on its slowest observed request and
1.30–1.73 seconds from receipt of the logical graph to a visible node across
its three browser trials. The slow run recorded a one-minute host load of
26.36, compared with observed maxima of 12.77 for the independent API runs
and 6.97 for their browser runs. The load readings are observational and the
cause of the original slow run remains undetermined.

The follow-up used the same M3, production entry points, Compose limits,
and one fresh seeded volume for all comparisons. A second resource profile
reduced only the disposable API container to 1 vCPU, keeping its 2 GiB RAM
and the PostgreSQL and Redis limits fixed. No synthetic host load was used.
The first stock-equivalent measurements began after readiness. Each
comparison ran API first and browser second, in sequence. Topology API
measurements use three warmups and 12 timed requests. The browser trials
used three new Chromium contexts per run, an authenticated state acquired
through the actual form, and a new navigation starting the clock before
`goto`. The existing first-node animation-frame endpoint was retained in
the matched reruns. The supplemental browser timestamps use a separate
in-page clock and include the first intersecting logical SVG link, zoom
input and its resulting frame, and the number of rendered nodes.

For the diagnosis, a temporary route recorded monotonic timestamps around
authentication, awaits for DB results, physical-link derivation, Fastify
serialization and server response completion. Queries can overlap. The
time to a resolved query includes PostgreSQL, DB-to-Node transfer, driver
decoding and scheduling. The server send phase measures Fastify completion,
while client-side header, body-text and JSON-parse measurements are taken
through the real HTTP connection. Browser Resource Timing measures body
transfer. The native `Response.json()` completion minus resource response
end estimates remaining browser parsing and scheduling time.

### Matched HTTP and browser results

All API values below are p50 / p95 in milliseconds. The candidate only
delays allocating the visited-port set until a trace crosses its first
patch-panel pair. The direct-path and no-cable cases avoid the allocation.

| Resource profile and run | Full HTTP baseline | Full HTTP candidate | Physical derivation baseline | Physical derivation candidate |
| --- | ---: | ---: | ---: | ---: |
| 2 vCPU, after readiness | 719 / 768 | 704 / 741 | 118 / 127 | 107 / 119 |
| 2 vCPU, repeat | 726 / 847 | 714 / 773 | 118 / 126 | 113 / 131 |
| 1 vCPU, after readiness | 951 / 1,069 | 924 / 971 | 146 / 202 | 193 / 222 |

In the ready 2-vCPU baseline, the median and p95 were 260 / 282 ms from
authentication to the last physical query result, 151 / 215 ms in the
endpoint query await, 197 / 264 ms in serialization, and 81 / 98 ms in the
server send phase. In the HTTP client, time to headers was 592 / 636 ms,
body read and UTF-8 decoding 86 / 98 ms, and JSON parsing 40 / 64 ms.
With the 1-vCPU cap, the query-to-result phase grew to 352 / 422 ms and
serialization to 262 / 362 ms. Even this profile did not reproduce the old
2.796-second p95. A separate joined-endpoint query candidate measured
702 / 759 ms at 2 vCPU, with 247 / 285 ms to the final query result. The
change was small compared with run-to-run variance, so production retains
the existing UUID-array lookup.

For the matched 2-vCPU repeat, the stock first-node times were
1,102 / 1,316 / 1,093 ms at baseline and 1,370 / 1,313 / 1,336 ms with the
candidate. The in-page first visible logical link took 1,080–1,132 ms at
baseline and 1,093–1,135 ms with the candidate. Zoom took 1,422–1,447 ms and
1,437–1,502 ms from navigation, respectively, and 59–77 ms and 60–61 ms
from input to its resulting frame. The browser decoded the logical response
in about 24–29 ms after body transfer at baseline. After parsing, the first
node took another 326–338 ms. At the measured zoom, 184 nodes were rendered.
The DOM counts represent the viewport. The API counts are for the full
graph. The browser timings do not establish a first-display improvement.

In a separate host Node 24.20.0 loop, both implementations used the same
80,000 occupied endpoint records and 40,000 confirmed cables. Each iteration
traced the same 70,000 device endpoints against prebuilt indexes. After
three warmup iterations per implementation, 15 alternating iterations per
implementation measured p50/p95 of 47.4 / 63.7 ms at baseline and
31.9 / 50.9 ms with the candidate. The loop confirms a lower traversal cost
for this fixture. The complete physical phase includes lookup construction,
link derivation and effects from other work in the process, and varied by
resource profile.

The full and split API payloads agreed on 3,000 nodes, 30,000 logical edges,
35,000 physical links and 5,000 patch-panel paths. A restricted viewer with
four allowed devices saw only the links with both devices in scope
(40 logical edges and 48 physical links). Anonymous graph and physical-link
requests returned HTTP 401. The baseline and candidate matched on sorted
link payloads. In the browser, Physical and Both rendered links, a panel label
matched its two-cable API path, zoom changed the viewport, and page two
displayed a different first row and 50 connections. All timed follow-up
requests completed successfully. The historical outliers remain part of the
performance record.

An uninstrumented rebuild then passed the stock scale harness against the
same volume. Its full graph was 700 / 736 ms p50/p95. Direct and patch-panel
trace p95 were both 7 ms. Recommendation generation completed in 1.23–1.31
seconds, and both 5,000-row CSV preview and commit flows completed within
0.64 seconds. The browser first-node samples were 1,323 / 1,335 / 1,312 ms. The
first visible logical links appeared at 1,086 / 1,101 / 1,093 ms on the
separate in-page clock, and zoom was applied at 1,453 / 1,462 / 1,438 ms
after navigation. Physical, Both, panel labels, and the second table page
also passed in this rebuild.

## PR-E topology on the same fixture (`084ab58`→`fb47e6e`)

The PR-E scale lab reuses this fixture (200 racks, 3,000 devices, 100,000
ports, 40,000 confirmed cables) through `docker-compose.pr-e-scale.yml` and
`scripts/qa/pr-e-scale-topology.mjs` (project `netpulse-pr-e-scale`, loopback
ports 25632/26679/24500, web on 127.0.0.1:23200). The baseline build is
`32f5c3a` (current `origin/main`); the candidate is the PR-E head at
`fb47e6e`. Both webs were rebuilt per revision with
`NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=http://127.0.0.1:24500 yarn
workspace @netpulse/web build` (111–112 s each) and served with host
`next start --hostname 127.0.0.1 --port 23200`. One API/PostgreSQL/Redis
stack (built from the head code, app code unchanged `b0d43d9`→`084ab58`,
`tsx apps/api` in production mode with 2 CPUs and 2 GiB caps) served every
round on one freshly seeded disposable volume. Chromium, Node 24.20.0 on an
M3-class 8-core/16 GiB Mac, and the Compose resource profiles matched PR D.
The harness keeps the three first-display trials with their original
definitions, records raw long-task start times, and measures the layout
application window through node translate maps, a wheel-reflection probe and
a passive worker probe. `--base` only skips the ELK chunk assertion.

Host background load varied heavily during the day (1-minute load average
2.2–11.4 across rounds, other workstation processes active), so rounds were
interleaved main/candidate and read with their load samples. Only
same-window pairs are compared.

### First data display, three new-context trials per round (ms)

| Round-window | Baseline main 32f5c3a | Candidate before fix | Candidate after fix fb47e6e |
| --- | --- | --- | --- |
| calm (load ~2–5) r1 | 1,522 / 1,728 / 1,570 | — | — |
| calm (load ~2–5) v5/v6 | 1,635 / 1,491 / 1,468, 1,591 / 1,665 / 1,561 | 1,588 / 1,544 / 1,497, 1,546 / 1,589 / 1,543 | 1,519 / 1,512 / 1,451 |
| calm (load ~2–4) v7/v8 | 1,514 / 1,437 / 1,277 | — | 1,615 / 1,304 / 1,293, 1,498 / 1,280 / 1,439 |
| loaded (load ~9–11) r1 | 1,522 / 1,728 / 1,570 calm start | 4,989 / 3,864 / 4,680 | — |
| loaded (load ~4.5–10) r1 apply | layout 13,254 (worker ≈7 s + application ≈5.4 s) | — | — |

Graph API 297–522 ms calm and 1,111–4,666 ms under load; browser fetch
475–732 ms calm. First display on both builds is indistinguishable within
noise (candidate deltas −133…+101 ms against the adjacent main round) and
stayed under the 2-second target in every calm window. The earlier
2,105 ms-class samples came from loaded windows on the same code: the same
build ranged 2,438–4,989 ms at load 9–11. Early chunks were 72 (largest
241 KiB, ELK 0) and `/api/topology/physical-links` was never requested on
the initial logical path on either side.

### Large auto layout: worker, application and input (3,000 nodes, 30,000 pairs)

The worker probe confirmed the lazy worker path in every candidate round:
one worker, the full 30,000 pairs posted, positions returned for 3,000
nodes with no worker error. Worker calculation took ~2.3 s in Node on this
host and 2.55–2.84 s in the browser (5.2 s-class under load), during which
frame probes read 11–34 ms and a Fit click completed in 37–62 ms. The
pre-fix application path landed the result with two full edge-routing
passes: a 2,114–2,350 ms main-thread block against the pre-layout viewport
(2,280 rendered edges, wheel reflection during the application 816–929 ms
versus 57–67 ms on the baseline) and a 799–943 ms pass after the deferred
fit, which also races and could settle at 1,804 or 112 rendered nodes
depending on timing. Main's in-thread layout applies inside one 253–286 ms
commit with no over-50 ms task, because its BFS fit leaves ~32–64 elements
rendered. The earlier claim that the application block was the same class
of cost as the BFS arrangement does not hold at this fixture: it is
candidate-path cost, driven by the ELK fit rendering 1,804 nodes and
18,860 edges.

`fb47e6e` narrows this by computing the fit camera from the arriving
positions (`getNodesBounds` + `getViewportForBounds`, minZoom 0.1, maxZoom
1, padding 0.1 to match `fitView`) and applying it with `setNodes` in one
commit, so edges route once. Two rounds measured click→first move
4,809/4,931 ms (from 5,000/5,226), the worst application block
1,302/1,500 ms (from 2,114/2,350), wheel reflection during application
752/859 ms (from 816/929), and a deterministic final viewport
(1,804 nodes / 18,860 edges rendered in both rounds). Residual cost beyond
the fix is the full-graph render at minZoom: two follow-up application
blocks of ~716–811 ms remain, and further reduction would need
viewport-gated edge labels or edge virtualization for hundreds of
rendered-edge SVG groups, which is a UX-scoped change beyond this PR.

Raw round JSONs and screenshots live outside Git during development; the
numbers above are the complete set of measured rounds. The earlier harness
iterations (r1-main 90/300 s detection timeouts, r2-main killed mid-round,
and the pre-identity-instrumentation r1-pr run) are instrumentation-fix
records, not performance samples; the loaded-window r1-pr round above is a
valid sample taken after the identity-based watcher was in place.

### Verdict summary

- First data display: no candidate regression against main on same-window
  comparisons; the 2 s target is met on both sides outside loaded windows.
- The worker keeps the calculation off the main thread (probes 11–34 ms)
  for every pair count measured, and the ELK result is applied from one
  commit since `fb47e6e`.
- The application freeze remains bounded at ~1.3–1.5 s worst case per
  auto-layout on 3,000 nodes (from ~2.3 s), with follow-up work noted for
  the minZoom edge/label rendering cost.
