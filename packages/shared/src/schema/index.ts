import { pgTable, uuid, varchar, text, timestamp, boolean, jsonb, pgEnum, integer, real, unique, uniqueIndex, index, check, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { SnmpV3Config } from "../types/snmp.js";
import { relations, sql } from "drizzle-orm";

// ─── Enums ───────────────────────────────────────────
export const deviceTypeEnum = pgEnum("device_type", [
  "router", "switch", "server", "firewall", "access_point", "load_balancer", "storage", "other"
]);

export const deviceStatusEnum = pgEnum("device_status", [
  "up", "down", "warning", "unknown", "maintenance"
]);

export const snmpVersionEnum = pgEnum("snmp_version", ["v1", "v2c", "v3"]);

export const severityEnum = pgEnum("severity", ["critical", "high", "medium", "low"]);

export const incidentStatusEnum = pgEnum("incident_status", [
  "problem", "acknowledged", "resolved"
]);

export const userRoleEnum = pgEnum("user_role", [
  "super_admin", "admin", "operator", "viewer"
]);

export const notificationChannelTypeEnum = pgEnum("notification_channel_type", [
  "email", "telegram", "discord", "slack", "sms", "kakao", "pagerduty", "webhook", "in_app"
]);

// ─── Users ───────────────────────────────────────────
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  passwordHash: text("password_hash"),
  authVersion: integer("auth_version").notNull().default(0),
  name: varchar("name", { length: 255 }).notNull(),
  role: userRoleEnum("role").notNull().default("viewer"),
  phone: varchar("phone", { length: 50 }),
  telegramChatId: varchar("telegram_chat_id", { length: 100 }),
  avatarUrl: text("avatar_url"),
  onCall: boolean("on_call").notNull().default(false),
  provider: varchar("provider", { length: 50 }).default("local"),
  providerId: varchar("provider_id", { length: 255 }),
  enabled: boolean("enabled").notNull().default(true),
  scope: varchar("scope", { length: 20 }).notNull().default("all"), // "all" | "restricted"
  allowedDeviceIds: jsonb("allowed_device_ids").$type<string[]>().default([]),
  allowedGroupIds: jsonb("allowed_group_ids").$type<string[]>().default([]),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Device Groups ───────────────────────────────────
export const deviceGroups = pgTable("device_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  parentId: uuid("parent_id"),
  tenantId: uuid("tenant_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Devices ─────────────────────────────────────────
export const devices = pgTable("devices", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  ip: varchar("ip", { length: 45 }).notNull(),
  type: deviceTypeEnum("type").notNull().default("other"),
  status: deviceStatusEnum("status").notNull().default("unknown"),
  snmpVersion: snmpVersionEnum("snmp_version"),
  snmpCommunity: varchar("snmp_community", { length: 255 }),
  snmpPort: integer("snmp_port").default(161),
  snmpV3Config: jsonb("snmp_v3_config").$type<SnmpV3Config>(),
  sshHost: varchar("ssh_host", { length: 255 }),
  sshPort: integer("ssh_port").default(22),
  sshUsername: varchar("ssh_username", { length: 255 }),
  sshKeyEncrypted: text("ssh_key_encrypted"),
  sshHostFingerprint: varchar("ssh_host_fingerprint", { length: 100 }),
  location: varchar("location", { length: 500 }),
  latitude: real("latitude"),
  longitude: real("longitude"),
  groupId: uuid("group_id").references(() => deviceGroups.id),
  tags: jsonb("tags").$type<string[]>().default([]),
  pollingInterval: integer("polling_interval").notNull().default(60),
  pollingEnabled: boolean("polling_enabled").notNull().default(true),
  sysObjectId: varchar("sys_object_id", { length: 255 }),
  sysName: varchar("sys_name", { length: 255 }),
  sysDescr: text("sys_descr"),
  vendor: varchar("vendor", { length: 255 }),
  model: varchar("model", { length: 255 }),
  osVersion: varchar("os_version", { length: 255 }),
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  tenantId: uuid("tenant_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Interfaces ──────────────────────────────────────
export const interfaces = pgTable("interfaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  ifIndex: integer("if_index").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  alias: varchar("alias", { length: 255 }),
  type: varchar("type", { length: 100 }),
  speed: real("speed"),
  status: varchar("status", { length: 50 }).default("unknown"),
  adminStatus: varchar("admin_status", { length: 50 }),
  macAddress: varchar("mac_address", { length: 17 }),
  inBps: real("in_bps").default(0),
  outBps: real("out_bps").default(0),
  inErrors: integer("in_errors").default(0),
  outErrors: integer("out_errors").default(0),
  lastUpdatedAt: timestamp("last_updated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [unique("interfaces_device_index_unique").on(table.deviceId, table.ifIndex)]);

// ─── Metrics (TimescaleDB hypertable) ────────────────
export const metrics = pgTable("metrics", {
  deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  metricName: varchar("metric_name", { length: 100 }).notNull(),
  value: real("value").notNull(),
  unit: varchar("unit", { length: 50 }),
  tags: jsonb("tags").$type<Record<string, string>>(),
  timestamp: timestamp("timestamp", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Alert Rules ─────────────────────────────────────
export const alertRules = pgTable("alert_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").references(() => deviceGroups.id),
  metricName: varchar("metric_name", { length: 100 }).notNull(),
  operator: varchar("operator", { length: 10 }).notNull(),
  threshold: real("threshold").notNull(),
  severity: severityEnum("severity").notNull().default("medium"),
  channels: jsonb("channels").$type<string[]>().default([]),
  flapThreshold: integer("flap_threshold").default(3),
  flapWindow: integer("flap_window").default(5),
  escalationMinutes: integer("escalation_minutes"),
  escalationChannels: jsonb("escalation_channels").$type<string[]>(),
  runbookUrl: text("runbook_url"),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Incidents ───────────────────────────────────────
export const incidents = pgTable("incidents", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id").notNull().references(() => devices.id),
  ruleId: uuid("rule_id").references(() => alertRules.id),
  severity: severityEnum("severity").notNull(),
  status: incidentStatusEnum("status").notNull().default("problem"),
  title: varchar("title", { length: 500 }).notNull(),
  description: text("description"),
  metricName: varchar("metric_name", { length: 100 }),
  metricValue: real("metric_value"),
  aiRca: text("ai_rca"),
  aiSummary: text("ai_summary"),
  assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
  acknowledgedBy: uuid("acknowledged_by").references(() => users.id, { onDelete: "set null" }),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex("incidents_active_rule_device_unique").on(table.deviceId, table.ruleId).where(sql`${table.status} <> 'resolved' AND ${table.ruleId} IS NOT NULL`)]);

// ─── Incident Events ─────────────────────────────────
export const incidentEvents = pgTable("incident_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  incidentId: uuid("incident_id").notNull().references(() => incidents.id, { onDelete: "cascade" }),
  type: varchar("type", { length: 50 }).notNull(),
  message: text("message").notNull(),
  metadata: jsonb("metadata"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Notification Channels ───────────────────────────
export const notificationChannels = pgTable("notification_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  type: notificationChannelTypeEnum("type").notNull(),
  config: jsonb("config").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Notifications ───────────────────────────────────
export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  incidentId: uuid("incident_id").references(() => incidents.id),
  channelId: uuid("channel_id").references(() => notificationChannels.id),
  channelType: notificationChannelTypeEnum("channel_type").notNull(),
  status: varchar("status", { length: 50 }).notNull().default("pending"),
  payload: jsonb("payload"),
  error: text("error"),
  dedupKey: varchar("dedup_key", { length: 255 }).unique(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Config Snapshots ────────────────────────────────
export const configSnapshots = pgTable("config_snapshots", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  configText: text("config_text").notNull(),
  hash: varchar("hash", { length: 64 }).notNull(),
  diff: text("diff"),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Reports ─────────────────────────────────────────
export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: varchar("type", { length: 50 }).notNull(),
  title: varchar("title", { length: 500 }).notNull(),
  period: varchar("period", { length: 50 }),
  content: jsonb("content"),
  aiSummary: text("ai_summary"),
  generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
  generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Audit Log ───────────────────────────────────────
export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  action: varchar("action", { length: 100 }).notNull(),
  resource: varchar("resource", { length: 100 }).notNull(),
  resourceId: varchar("resource_id", { length: 255 }),
  details: jsonb("details"),
  ipAddress: varchar("ip_address", { length: 45 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Maintenance Windows ─────────────────────────────
export const maintenanceWindows = pgTable("maintenance_windows", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  deviceIds: jsonb("device_ids").$type<string[]>().default([]),
  groupIds: jsonb("group_ids").$type<string[]>().default([]),
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  endAt: timestamp("end_at", { withTimezone: true }).notNull(),
  recurring: boolean("recurring").default(false),
  cronExpression: varchar("cron_expression", { length: 100 }),
  timezone: varchar("timezone", { length: 100 }).notNull().default("UTC"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── AI Providers ────────────────────────────────────
export const aiProviderTypeEnum = pgEnum("ai_provider_type", ["openai", "gemini", "claude", "custom"]);

export const aiProviders = pgTable("ai_providers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  type: aiProviderTypeEnum("type").notNull(),
  apiKey: text("api_key").notNull(),
  model: varchar("model", { length: 255 }),
  baseUrl: text("base_url"),
  enabled: boolean("enabled").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── System Settings ─────────────────────────────────
export const systemSettings = pgTable("system_settings", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── User Invitations ────────────────────────────────
export const userInvitations = pgTable("user_invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: varchar("email", { length: 255 }),
  token: varchar("token", { length: 255 }).notNull().unique(),
  role: userRoleEnum("role").notNull().default("viewer"),
  scope: varchar("scope", { length: 20 }).notNull().default("all"), // "all" | "restricted"
  allowedDeviceIds: jsonb("allowed_device_ids").$type<string[]>().default([]),
  allowedGroupIds: jsonb("allowed_group_ids").$type<string[]>().default([]),
  invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
  usedAt: timestamp("used_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── API Keys ────────────────────────────────────────
export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  keyHash: varchar("key_hash", { length: 255 }).notNull(),
  prefix: varchar("prefix", { length: 10 }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Dashboards ──────────────────────────────────────
export const dashboards = pgTable("dashboards", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  isDefault: boolean("is_default").notNull().default(false),
  isShared: boolean("is_shared").notNull().default(false),
  templateId: varchar("template_id", { length: 255 }),
  layoutConfig: jsonb("layout_config").$type<Record<string, unknown>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Dashboard Widgets ───────────────────────────────
export const dashboardWidgets = pgTable("dashboard_widgets", {
  id: uuid("id").primaryKey().defaultRandom(),
  dashboardId: uuid("dashboard_id").notNull().references(() => dashboards.id, { onDelete: "cascade" }),
  widgetType: text("widget_type").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().default({}),
  gridPosition: jsonb("grid_position").$type<Record<string, unknown>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Topology Positions ──────────────────────────────
export const topologyPositions = pgTable("topology_positions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull(),
  x: real("x").notNull(),
  y: real("y").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique("topology_positions_user_device_unique").on(table.userId, table.deviceId),
]);

export const migrationArchives = pgTable("migration_archives", {
  id: uuid("id").primaryKey().defaultRandom(),
  sourceTable: varchar("source_table", { length: 100 }).notNull(),
  sourceId: uuid("source_id").notNull(),
  reason: text("reason").notNull(),
  data: jsonb("data").notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Monitoring State ────────────────────────────────
export const alertEvaluations = pgTable("alert_evaluations", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  ruleId: uuid("rule_id").notNull().references(() => alertRules.id, { onDelete: "cascade" }),
  failureCount: integer("failure_count").notNull().default(0),
  firstFailureAt: timestamp("first_failure_at", { withTimezone: true }),
  lastEvaluatedAt: timestamp("last_evaluated_at", { withTimezone: true }).notNull(),
}, table => [unique("alert_evaluations_device_rule_unique").on(table.deviceId, table.ruleId)]);

export const topologyEdges = pgTable("topology_edges", {
  id: uuid("id").primaryKey().defaultRandom(),
  sourceDeviceId: uuid("source_device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  targetDeviceId: uuid("target_device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  sourcePort: varchar("source_port", { length: 255 }).notNull().default(""),
  targetPort: varchar("target_port", { length: 255 }),
  localPort: varchar("local_port", { length: 255 }),
  remotePort: varchar("remote_port", { length: 255 }),
  localPortInferred: boolean("local_port_inferred").notNull().default(false),
  discoveryMethod: varchar("discovery_method", { length: 20 }).notNull().default("manual"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [unique("topology_edges_connection_unique").on(table.sourceDeviceId, table.targetDeviceId, table.sourcePort)]);

// ─── Cable Suggestion Runs ───────────────────────────
export interface SuggestionRunIssue {
  edgeId: string;
  reason: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  sourceDeviceName: string | null;
  targetDeviceName: string | null;
  localPort: string | null;
  remotePort: string | null;
  inferred: boolean;
  portAId?: string;
  portBId?: string;
  conflictingCableId?: string;
  conflictingPeer?: string | null;
  conflictingPeerDeviceId?: string | null;
  conflictingVia?: string[];
  conflictingPeerRestricted?: boolean;
  unmatchedSide?: "local" | "remote" | "both";
  deviceHasNoPorts?: boolean;
}

export const cableSuggestionRuns = pgTable("cable_suggestion_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  trigger: varchar("trigger", { length: 10 }).notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  edges: integer("edges").notNull().default(0),
  created: integer("created").notNull().default(0),
  removed: integer("removed").notNull().default(0),
  conflicts: jsonb("conflicts").$type<SuggestionRunIssue[]>().notNull().default([]),
  unmatched: jsonb("unmatched").$type<SuggestionRunIssue[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [index("cable_suggestion_runs_created_idx").on(table.createdAt)]);

// ─── Racks & Cabling ─────────────────────────────────
export const racks = pgTable("racks", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 255 }).notNull(),
  site: varchar("site", { length: 255 }),
  room: varchar("room", { length: 255 }),
  totalUnits: integer("total_units").notNull().default(42),
  descendingUnits: boolean("descending_units").notNull().default(false),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("racks_site_room_name_unique").on(table.site, table.room, table.name).nullsNotDistinct(),
  check("racks_total_units_check", sql`${table.totalUnits} between 1 and 100`),
]);

export const rackUnits = pgTable("rack_units", {
  id: uuid("id").primaryKey().defaultRandom(),
  rackId: uuid("rack_id").notNull().references(() => racks.id, { onDelete: "cascade" }),
  deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
  kind: varchar("kind", { length: 20 }).notNull().default("device"), // "device" | "patch_panel" | "pdu" | "blank" | "other" | "reserved"
  label: varchar("label", { length: 255 }),
  startUnit: integer("start_unit").notNull(),
  heightUnits: integer("height_units").notNull().default(1),
  face: varchar("face", { length: 10 }).notNull().default("front"), // "front" | "rear" | "both"
  slot: varchar("slot", { length: 10 }).notNull().default("full"), // "full" | "left" | "right"
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("rack_units_rack_idx").on(table.rackId),
  uniqueIndex("rack_units_device_unique").on(table.deviceId).where(sql`${table.deviceId} is not null`),
  check("rack_units_start_check", sql`${table.startUnit} >= 1`),
  check("rack_units_height_check", sql`${table.heightUnits} >= 1`),
  check("rack_units_slot_check", sql`${table.slot} in ('full', 'left', 'right')`),
]);

export const devicePorts = pgTable("device_ports", {
  id: uuid("id").primaryKey().defaultRandom(),
  deviceId: uuid("device_id").references(() => devices.id, { onDelete: "cascade" }),
  rackUnitId: uuid("rack_unit_id").references(() => rackUnits.id, { onDelete: "cascade" }),
  interfaceId: uuid("interface_id").references(() => interfaces.id, { onDelete: "set null" }),
  pairedPortId: uuid("paired_port_id").references((): AnyPgColumn => devicePorts.id, { onDelete: "set null" }),
  name: varchar("name", { length: 255 }).notNull(),
  label: varchar("label", { length: 255 }),
  portType: varchar("port_type", { length: 30 }).notNull().default("rj45"),
  side: varchar("side", { length: 10 }), // patch panels only: "front" | "rear"
  speedMbps: integer("speed_mbps"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("device_ports_device_idx").on(table.deviceId),
  index("device_ports_rack_unit_idx").on(table.rackUnitId),
  uniqueIndex("device_ports_device_name_unique").on(table.deviceId, table.name).where(sql`${table.deviceId} is not null`),
  uniqueIndex("device_ports_rack_unit_name_unique").on(table.rackUnitId, table.name).where(sql`${table.rackUnitId} is not null`),
  check("device_ports_owner_check", sql`(${table.deviceId} is not null) <> (${table.rackUnitId} is not null)`),
]);

export const cables = pgTable("cables", {
  id: uuid("id").primaryKey().defaultRandom(),
  portAId: uuid("port_a_id").notNull().references(() => devicePorts.id, { onDelete: "cascade" }),
  portBId: uuid("port_b_id").notNull().references(() => devicePorts.id, { onDelete: "cascade" }),
  status: varchar("status", { length: 20 }).notNull().default("confirmed"), // "confirmed" | "suggested" | "rejected"
  source: varchar("source", { length: 20 }).notNull().default("manual"), // "manual" | "lldp"
  cableType: varchar("cable_type", { length: 30 }),
  lengthMeters: real("length_meters"),
  color: varchar("color", { length: 30 }),
  labelId: varchar("label_id", { length: 100 }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index("cables_port_a_idx").on(table.portAId),
  index("cables_port_b_idx").on(table.portBId),
  uniqueIndex("cables_confirmed_port_a_unique").on(table.portAId).where(sql`${table.status} = 'confirmed'`),
  uniqueIndex("cables_confirmed_port_b_unique").on(table.portBId).where(sql`${table.status} = 'confirmed'`),
  check("cables_distinct_ports_check", sql`${table.portAId} <> ${table.portBId}`),
]);

// ─── Relations ───────────────────────────────────────
export const racksRelations = relations(racks, ({ many }) => ({
  units: many(rackUnits),
}));

export const rackUnitsRelations = relations(rackUnits, ({ one, many }) => ({
  rack: one(racks, { fields: [rackUnits.rackId], references: [racks.id] }),
  device: one(devices, { fields: [rackUnits.deviceId], references: [devices.id] }),
  ports: many(devicePorts),
}));

export const devicePortsRelations = relations(devicePorts, ({ one }) => ({
  device: one(devices, { fields: [devicePorts.deviceId], references: [devices.id] }),
  rackUnit: one(rackUnits, { fields: [devicePorts.rackUnitId], references: [rackUnits.id] }),
  interface: one(interfaces, { fields: [devicePorts.interfaceId], references: [interfaces.id] }),
}));

export const devicesRelations = relations(devices, ({ one, many }) => ({
  group: one(deviceGroups, { fields: [devices.groupId], references: [deviceGroups.id] }),
  interfaces: many(interfaces),
  incidents: many(incidents),
  configSnapshots: many(configSnapshots),
}));

export const incidentsRelations = relations(incidents, ({ one, many }) => ({
  device: one(devices, { fields: [incidents.deviceId], references: [devices.id] }),
  rule: one(alertRules, { fields: [incidents.ruleId], references: [alertRules.id] }),
  assignee: one(users, { fields: [incidents.assignedTo], references: [users.id] }),
  events: many(incidentEvents),
  notifications: many(notifications),
}));

export const interfacesRelations = relations(interfaces, ({ one }) => ({
  device: one(devices, { fields: [interfaces.deviceId], references: [devices.id] }),
}));

export const incidentEventsRelations = relations(incidentEvents, ({ one }) => ({
  incident: one(incidents, { fields: [incidentEvents.incidentId], references: [incidents.id] }),
}));

export const notificationsRelations = relations(notifications, ({ one }) => ({
  incident: one(incidents, { fields: [notifications.incidentId], references: [incidents.id] }),
  channel: one(notificationChannels, { fields: [notifications.channelId], references: [notificationChannels.id] }),
}));

export const dashboardsRelations = relations(dashboards, ({ one, many }) => ({
  user: one(users, { fields: [dashboards.userId], references: [users.id] }),
  widgets: many(dashboardWidgets),
}));

export const dashboardWidgetsRelations = relations(dashboardWidgets, ({ one }) => ({
  dashboard: one(dashboards, { fields: [dashboardWidgets.dashboardId], references: [dashboards.id] }),
}));

export const topologyPositionsRelations = relations(topologyPositions, ({ one }) => ({
  user: one(users, { fields: [topologyPositions.userId], references: [users.id] }),
}));
