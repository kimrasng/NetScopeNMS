import "../env.js";
import postgres from "postgres";
import { analyzeUpgrade, formatReport, type RackRow, type UnitRow } from "./upgrade-analysis.js";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://netpulse:netpulse@localhost:5432/netpulse";
const json = process.argv.includes("--json");

interface RackQueryRow { id: string; name: string; site: string | null; room: string | null; total_units: number; created_at: Date }
interface UnitQueryRow { id: string; rack_id: string; device_id: string | null; device_name: string | null; label: string | null; start_unit: number; height_units: number; face: string; slot: string | null }

const client = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
let exitCode: number;
try {
  const report = await client.begin("read only", async tx => {
    const tables = await tx<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name IN ('racks', 'rack_units', 'cable_suggestion_runs')`;
    const present = new Set(tables.map(row => row.table_name));
    let racks: RackRow[] = [];
    let units: UnitRow[] = [];
    if (present.has("racks")) {
      const rows = await tx<RackQueryRow[]>`SELECT id, name, site, room, total_units, created_at FROM racks ORDER BY created_at, id`;
      racks = rows.map(row => ({ id: row.id, name: row.name, site: row.site, room: row.room, totalUnits: row.total_units, createdAt: row.created_at }));
    }
    if (present.has("racks") && present.has("rack_units")) {
      // Databases migrated before the slot column report no rows there; those units acted as full-width.
      const [slotColumn] = await tx<{ present: number }[]>`
        SELECT 1 AS present FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'rack_units' AND column_name = 'slot'`;
      const rows = slotColumn
        ? await tx<UnitQueryRow[]>`
          SELECT u.id, u.rack_id, u.device_id, d.name AS device_name, u.label, u.start_unit, u.height_units, u.face, u.slot
          FROM rack_units u LEFT JOIN devices d ON d.id = u.device_id
          ORDER BY u.rack_id, u.start_unit, u.id`
        : await tx<UnitQueryRow[]>`
          SELECT u.id, u.rack_id, u.device_id, d.name AS device_name, u.label, u.start_unit, u.height_units, u.face, null::varchar AS slot
          FROM rack_units u LEFT JOIN devices d ON d.id = u.device_id
          ORDER BY u.rack_id, u.start_unit, u.id`;
      units = rows.map(row => ({ id: row.id, rackId: row.rack_id, deviceId: row.device_id, deviceName: row.device_name, label: row.label, startUnit: row.start_unit, heightUnits: row.height_units, face: row.face, slot: row.slot }));
    }
    return analyzeUpgrade({ racks, units, migration0008Applied: present.has("cable_suggestion_runs") });
  });
  console.info(json ? JSON.stringify(report, null, 2) : formatReport(report));
  exitCode = report.exitCode;
} catch (error) {
  console.error(`Upgrade check failed: ${error instanceof Error ? error.message : String(error)}`);
  exitCode = 3;
} finally {
  await client.end();
}
process.exit(exitCode);
