# PR-F `feat/rack-advanced` QA — 2026-12-20

## Scope

Verification for the rack slot layout (full/left/right), the `reserved` placement kind,
keyboard-only 1U placement moves, the CSV `slot` column, rack duplication and the migration
`0009_rack_slot_layout`. Every check below ran on synthetic data against the dedicated
Compose project `netpulse-prf` (host ports 15432/16379/14000/13000) built from this branch.
Nothing outside the approved isolation paths was touched: the main checkout stayed
read-only on `test/cabling-verification` with its 25 uncommitted files and demo volumes intact.

| Suite | Passed | Failed | Evidence |
| --- | ---: | ---: | --- |
| Vitest workspace wide (42 files) | 522 | 0 | slot conflict matrix, reserved schema, CSV slot column, upgrade slot-awareness, rack-layout coverage |
| Build and lint (10 turborepo tasks) | 10 | 0 | `yarn build`, `yarn lint` |
| API integration (CI script, includes 28 new PR-F checks) | 123 | 0 | `api-results.json` |
| Legacy DB (pre-0009) migration scenario | 9 | 0 | `prf-upgrade-results.json` |
| Browser E2E `rack-advanced.spec.ts` (new) | 5 | 0 | elevation halves, half-slot placement, keyboard 1U move, duplication, list entry point |
| Browser E2E `qa-lab.spec.ts` (existing) | 22 | 0 | all routes smoke including device detail |
| Browser E2E `regression.spec.ts` (existing) | 6 | 0 | reports, notifications, metrics, AI, viewer restrictions |
| Cabling QA lab (existing, SNMP + LLDP + panel trace) | 40 | 0 | `cabling-results.json` |
| Browser E2E `cable-usability.spec.ts` (existing, PR-E demo fixtures absent) | 7 | 0 | skipped by its own precondition |

## What the PR-F checks established

- **Slot matrix through the API**: `full` clashes with both halves, `left`+`right` coexist on
  the same U and face, the same half twice is rejected, `both` faces are independent per
  side, multi-U full spans cover every half in their range, and a too-tall placement is a
  400 with the rack height in the message.
- **Concurrent safety**: two simultaneous placements target the same free half — exactly one
  201 and one 409; the rack lock (`SELECT … FOR UPDATE`) serializes the losers.
- **CSV**: an omitted `slot` column imports as `full` (old files keep working), explicit
  halves import, and a conflicting half is caught in `preview` while `commit` stays
  all-or-nothing.
- **Duplication**: 10 units copied, panel ports re-paired to the copy (4 ports, 4 internal
  `pairedPortId` pairs), managed seats became two anonymous `reserved` units while a manual
  reservation kept its label, zero cables reference the copied panel ports, the original
  cable survived untouched, a second duplicate with the same name returns 409, and
  `rack.duplicate` appears in the audit with `cables: 0`.
- **Legacy upgrade**: databases migrated through 0008 (no `slot` column) run
  `db:check-upgrade` successfully before and after applying 0009; legacy rows come back as
  `full`, genuine overlaps stay reported, and left/right coexistence is no longer a false
  overlap.
- **Browser**: elevation draws half-width units and free half slots with accessible labels
  ("Left half", "Reserved space"), placement from a free half keeps the chosen slot, the
  selected placement moves one U with the arrow keys with focus preserved, a colliding move
  announces "Unit 1 is already occupied", the move buttons repeat the same flow, and the
  duplication dialog from the rack list/detail creates a copy without device identities,
  device names or cable records.

## Environment notes

- CI (runs 50620217209 = `934858b6ce79dc973602cc8e51c40ca4e2d76b0f`, 50621239283 = `cff61eb4e40ae64fe4d28cadaf05b2ca3299951c` and 50622242216 = `b242553f512e749f6c20aaa56818a56415f02133`, the PR's final head): 5/5 jobs pass — install, build/lint, all Vitest suites, the API integration job (this integration file, monitoring, SSH, features, Playwright including `rack-advanced.spec.ts`, upgrade database suite) and the informational cabling QA lab. One earlier CI run (50618508465, head `a496a122ecfd0da8b75633a3c1d8ff3298869e16`) had two failed jobs — the cabling QA-lab job (FAIL 'Latest suggestion run matches the re-run counts': an automatic suggestion run interleaved the cabling scenario) and the API/monitoring/migration regression job (one `test:features` check failed, 8 passed/1 failed); the QA lab now waits out 429 windows (the 200/min API limit itself is unchanged) and the lab's discovery no longer triggers automatic suggestion generation, which made the reruns pass 5/5.
- Locally the same scripts ran inside the `netpulse-prf` Compose project on identical data; AI/webhook checks passed only after the QA mock service was reachable from inside the API container (in CI both share one host).
- The cabling lab scenario reused the existing compose devices; no real credentials, keys or production databases were involved.
