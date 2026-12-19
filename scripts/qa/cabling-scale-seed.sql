-- Executed transactionally by cabling-scale.mjs against the disposable database.
CREATE TEMP TABLE scale_racks ON COMMIT DROP AS
SELECT n, gen_random_uuid() AS id, 'Scale Rack ' || lpad(n::text, 3, '0') AS name
FROM generate_series(1, 200) n;
INSERT INTO racks (id, name, site, room)
SELECT id, name, 'Scale Site ' || ((n - 1) / 100 + 1), 'Scale Room ' || ((n - 1) / 25 + 1) FROM scale_racks;

CREATE TEMP TABLE scale_devices ON COMMIT DROP AS
SELECT n, gen_random_uuid() AS id, 'Scale Device ' || lpad(n::text, 4, '0') AS name
FROM generate_series(1, 3000) n;
INSERT INTO devices (id, name, ip, type, status, polling_enabled)
SELECT id, name, '198.' || (18 + n / 65536) || '.' || (n / 256 % 256) || '.' || (n % 256),
  (CASE WHEN n % 5 = 0 THEN 'server' ELSE 'switch' END)::device_type, 'up', false FROM scale_devices;

INSERT INTO rack_units (rack_id, device_id, kind, start_unit, height_units, face)
SELECT r.id, d.id, 'device', (d.n - 1) % 15 * 2 + 1, 1 + (d.n % 3 = 0)::int, 'front'
FROM scale_devices d JOIN scale_racks r ON r.n = (d.n - 1) / 15 + 1;

CREATE TEMP TABLE scale_panels ON COMMIT DROP AS
SELECT n, gen_random_uuid() AS id, id AS rack_id, 'Scale Panel ' || lpad(n::text, 3, '0') AS label FROM scale_racks;
INSERT INTO rack_units (id, rack_id, kind, label, start_unit, face)
SELECT id, rack_id, 'patch_panel', label, 38, 'both' FROM scale_panels;
INSERT INTO rack_units (rack_id, kind, label, start_unit, face)
SELECT id, 'pdu', 'Scale Rear PDU', 1, 'rear' FROM scale_racks WHERE n % 2 = 0;

CREATE TEMP TABLE scale_device_ports ON COMMIT DROP AS
SELECT (p - 1) * 3000 + d.n AS n, gen_random_uuid() AS id, d.id AS device_id,
  'Ethernet' || p AS name FROM scale_devices d CROSS JOIN generate_series(1, 30) p;
ALTER TABLE scale_device_ports ADD PRIMARY KEY (n);
INSERT INTO device_ports (id, device_id, name) SELECT id, device_id, name FROM scale_device_ports;

CREATE TEMP TABLE scale_pairs ON COMMIT DROP AS
SELECT (p - 1) * 200 + panel.n AS n, panel.id AS rack_unit_id, p,
  gen_random_uuid() AS front_id, gen_random_uuid() AS rear_id
FROM scale_panels panel CROSS JOIN generate_series(1, 25) p;
INSERT INTO device_ports (id, rack_unit_id, name, side, paired_port_id)
SELECT front_id, rack_unit_id, p || 'F', 'front', rear_id FROM scale_pairs
UNION ALL
SELECT rear_id, rack_unit_id, p || 'R', 'rear', front_id FROM scale_pairs;

-- Partition the first 70,000 device ports into paths without endpoint reuse.
CREATE TEMP TABLE scale_paths ON COMMIT DROP AS
SELECT n, n * 2 - 1 AS a, n * 2 AS b FROM generate_series(1, 45000) n;
-- Swap B endpoints between the first and last path in each full block of 100.
-- Together with rack boundaries in the striped device ports, this gives local and cross-rack paths.
UPDATE scale_paths SET b = CASE WHEN n % 100 = 1 THEN b + 198 ELSE b - 198 END
WHERE n % 100 IN (0, 1);

INSERT INTO cables (port_a_id, port_b_id, cable_type, label_id, created_at)
SELECT a.id, p.front_id, 'Cat6', 'Scale Panel Front ' || v.n, now() - v.n * interval '1 second'
FROM scale_paths v JOIN scale_pairs p USING (n) JOIN scale_device_ports a ON a.n = v.a
UNION ALL
SELECT p.rear_id, b.id, 'Cat6', 'Scale Panel Rear ' || v.n, now() - v.n * interval '1 second'
FROM scale_paths v JOIN scale_pairs p USING (n) JOIN scale_device_ports b ON b.n = v.b
UNION ALL
SELECT a.id, b.id, 'Cat6', 'Scale Direct ' || v.n,
  now() - (v.n - 5001) * interval '1 second'
FROM scale_paths v JOIN scale_device_ports a ON a.n = v.a JOIN scale_device_ports b ON b.n = v.b
WHERE v.n BETWEEN 5001 AND 35000;

-- 5,000 panel paths, 16,000 direct matches, 3,000 conflicts, 3,000 missing ports, 3,000 suggestions.
INSERT INTO topology_edges (source_device_id, target_device_id, source_port, local_port, remote_port, discovery_method, local_port_inferred)
SELECT a.device_id, b.device_id, a.name, a.name,
  CASE WHEN v.n BETWEEN 21001 AND 24000 THEN 'Unregistered' ELSE b.name END,
  'lldp', v.n % 5 = 0
FROM scale_paths v JOIN scale_device_ports a ON a.n = v.a
JOIN scale_device_ports b ON b.n = v.b + CASE WHEN v.n BETWEEN 24001 AND 27000 THEN 3000 ELSE 0 END
WHERE v.n BETWEEN 1 AND 27000 OR v.n BETWEEN 35001 AND 38000;
UPDATE topology_edges SET local_port = NULL, local_port_inferred = false WHERE remote_port = 'Unregistered';

INSERT INTO cable_suggestion_runs (trigger, edges, created, created_at)
SELECT CASE WHEN n <= 100 THEN 'manual' ELSE 'auto' END, 30000, 0,
  now() - (n + 1) * interval '1 minute' FROM generate_series(1, 200) n;
