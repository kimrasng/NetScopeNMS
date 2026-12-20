// ─── Shared Frontend Types ────────────────────────────

// ─── Auth ─────────────────────────────────────────────
export interface User {
  id: string;
  email: string;
  name: string;
  role: "super_admin" | "admin" | "operator" | "viewer";
  scope: string;
  allowedDeviceIds?: string[];
  allowedGroupIds?: string[];
  phone?: string | null;
  avatarUrl?: string | null;
  onCall: boolean;
  enabled: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
}

export interface LoginResponse {
  user: Pick<User, "id" | "email" | "name" | "role">;
  token: string;
}

// ─── Pagination ───────────────────────────────────────
export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: Pagination;
}

// ─── Devices ──────────────────────────────────────────
export type DeviceType = "router" | "switch" | "server" | "firewall" | "access_point" | "load_balancer" | "storage" | "other";
export type DeviceStatus = "up" | "down" | "warning" | "unknown" | "maintenance";

export interface Device {
  id: string;
  name: string;
  ip: string;
  type: DeviceType;
  status: DeviceStatus;
  snmpVersion?: string | null;
  snmpCommunity?: string | null;
  snmpCommunityConfigured?: boolean;
  snmpV3Config?: { username: string; securityLevel: string; authProtocol?: string; privProtocol?: string; authKeyConfigured?: boolean; privKeyConfigured?: boolean } | null;
  sshHost?: string | null;
  sshPort?: number | null;
  sshUsername?: string | null;
  sshHostFingerprint?: string | null;
  snmpPort?: number | null;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  groupId?: string | null;
  tags: string[];
  pollingInterval: number;
  pollingEnabled: boolean;
  vendor?: string | null;
  model?: string | null;
  osVersion?: string | null;
  lastPolledAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceInterface {
  id: string;
  deviceId: string;
  ifIndex: number;
  name: string;
  alias?: string | null;
  type?: string | null;
  speed?: number | null;
  status: string;
  adminStatus?: string | null;
  macAddress?: string | null;
  inBps: number;
  outBps: number;
  inErrors: number;
  outErrors: number;
  lastUpdatedAt?: string | null;
}

// ─── Device Groups ────────────────────────────────────
export interface DeviceGroup {
  id: string;
  name: string;
  description?: string | null;
  parentId?: string | null;
}

// ─── Incidents ────────────────────────────────────────
export type Severity = "critical" | "high" | "medium" | "low";
export type IncidentStatus = "problem" | "acknowledged" | "resolved";

export interface Incident {
  acknowledgedByName?: string | null;
  id: string;
  deviceId: string;
  ruleId?: string | null;
  severity: Severity;
  status: IncidentStatus;
  title: string;
  description?: string | null;
  metricName?: string | null;
  metricValue?: number | null;
  aiRca?: string | null;
  aiSummary?: string | null;
  assignedTo?: string | null;
  acknowledgedBy?: string | null;
  acknowledgedAt?: string | null;
  resolvedAt?: string | null;
  startedAt: string;
  updatedAt: string;
  deviceName?: string;
  deviceIp?: string;
}

export interface IncidentEvent {
  createdByName?: string | null;
  id: string;
  incidentId: string;
  type: string;
  message: string;
  metadata?: Record<string, unknown> | null;
  createdBy?: string | null;
  createdAt: string;
}

// ─── Alert Rules ──────────────────────────────────────
export interface AlertRule {
  id: string;
  name: string;
  description?: string | null;
  deviceId?: string | null;
  groupId?: string | null;
  metricName: string;
  operator: string;
  threshold: number;
  severity: Severity;
  channels: string[];
  flapThreshold: number;
  flapWindow: number;
  escalationMinutes?: number | null;
  escalationChannels?: string[] | null;
  runbookUrl?: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

// ─── Metrics ──────────────────────────────────────────
export interface MetricPoint {
  time: string;
  avg_value: number;
  max_value: number;
  min_value: number;
}

export interface AnomalyPoint {
  value: number;
  timestamp: string;
  mean: number;
  stddev: number;
  is_anomaly: boolean;
}

// ─── Dashboard ────────────────────────────────────────
export interface DashboardSummary {
  devices: {
    up_count: number;
    down_count: number;
    warning_count: number;
    unknown_count: number;
    maintenance_count: number;
    total: number;
  };
  incidents: {
    problem_count: number;
    acknowledged_count: number;
    resolved_today: number;
    active_count: number;
  };
}

export interface ThroughputPoint {
  bucket: string;
  total_in: number;
  total_out: number;
}

export interface TopDevice {
  device_id: string;
  name: string;
  ip: string;
  type: DeviceType;
  status: DeviceStatus;
  metric_name: string;
  value: number;
  timestamp: string;
}

// ─── Notification Channels ────────────────────────────
export type NotificationChannelType = "email" | "telegram" | "discord" | "slack" | "sms" | "kakao" | "pagerduty" | "webhook" | "in_app";

export interface NotificationChannel {
  id: string;
  name: string;
  type: NotificationChannelType;
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: string;
  incidentId?: string | null;
  channelId?: string | null;
  channelType: NotificationChannelType;
  status: string;
  payload?: Record<string, unknown> | null;
  error?: string | null;
  sentAt?: string | null;
  createdAt: string;
}

// ─── Reports ──────────────────────────────────────────
export type ReportType = "availability" | "performance" | "alert_summary" | "ai_narrative";

export interface Report {
  generatedByName?: string | null;
  id: string;
  type: ReportType;
  title: string;
  period?: string | null;
  content?: Record<string, unknown> | null;
  aiSummary?: string | null;
  generatedBy?: string | null;
  generatedAt: string;
}

// ─── AI ───────────────────────────────────────────────
export type AIProviderType = "openai" | "gemini" | "claude" | "custom";

export interface AIProvider {
  id: string;
  name: string;
  type: AIProviderType;
  model?: string | null;
  baseUrl?: string | null;
  baseUrlHasSecrets?: boolean;
  baseUrlHasCredentials?: boolean;
  hasBaseUrl?: boolean;
  enabled: boolean;
  isDefault: boolean;
  createdAt: string;
}

// ─── Maintenance Windows ──────────────────────────────
export interface MaintenanceWindow {
  isActive?: boolean;
  id: string;
  name: string;
  description?: string | null;
  deviceIds: string[];
  groupIds: string[];
  startAt: string;
  endAt: string;
  recurring: boolean;
  cronExpression?: string | null;
  timezone: string;
  createdBy?: string | null;
  createdAt: string;
}

// ─── Config Snapshots ─────────────────────────────────
export interface ConfigSnapshot {
  id: string;
  deviceId: string;
  configText: string;
  hash: string;
  diff?: string | null;
  capturedAt: string;
}

// ─── Audit Logs ───────────────────────────────────────
export interface AuditLog {
  userName?: string | null;
  id: string;
  userId?: string | null;
  action: string;
  resource: string;
  resourceId?: string | null;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
  createdAt: string;
}

// ─── API Keys ─────────────────────────────────────────
export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt?: string | null;
  expiresAt?: string | null;
  createdAt: string;
}

// ─── Dashboards (Custom) ──────────────────────────────
export interface Dashboard {
  id: string;
  userId: string;
  name: string;
  description?: string | null;
  isDefault: boolean;
  isShared: boolean;
  templateId?: string | null;
  layoutConfig: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardWidget {
  id: string;
  dashboardId: string;
  widgetType: string;
  config: Record<string, unknown>;
  gridPosition: Record<string, unknown>;
  createdAt: string;
}

// ─── Invitations ──────────────────────────────────────
export interface Invitation {
  id: string;
  email?: string | null;
  token: string;
  role: string;
  scope: string;
  allowedDeviceIds: string[];
  allowedGroupIds: string[];
  invitedBy?: string | null;
  usedAt?: string | null;
  expiresAt: string;
  createdAt: string;
}

// ─── Topology ─────────────────────────────────────────
export interface TopologyPosition {
  id: string;
  userId: string;
  deviceId: string;
  x: number;
  y: number;
  updatedAt: string;
}

export interface TopologyPlacement {
  deviceId: string;
  rackId: string;
  rackName: string;
  site: string | null;
  room: string | null;
  startUnit: number;
  heightUnits: number;
  face: "front" | "rear" | "both";
}

export interface PhysicalLink {
  id: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  sourcePort: string;
  targetPort: string;
  viaPanels: string[];
  cableCount: number;
}

// ─── Racks & Cabling ──────────────────────────────────
export type RackFace = "front" | "rear" | "both";
export type RackSlot = "full" | "left" | "right";
export type RackUnitKind = "device" | "patch_panel" | "pdu" | "blank" | "other" | "reserved";
export type CableStatus = "confirmed" | "suggested" | "rejected";

export interface Rack {
  id: string;
  name: string;
  site?: string | null;
  room?: string | null;
  totalUnits: number;
  descendingUnits: boolean;
  notes?: string | null;
  usedUnits?: number;
  deviceCount?: number;
}

export interface RackUnit {
  id: string;
  rackId: string;
  deviceId: string | null;
  kind: RackUnitKind;
  label: string | null;
  startUnit: number;
  heightUnits: number;
  face: RackFace;
  slot: RackSlot;
  notes: string | null;
  deviceName: string | null;
  deviceIp: string | null;
  deviceType: DeviceType | null;
  deviceStatus: DeviceStatus | null;
  portCount: number;
  restricted: boolean;
}

export interface RackDetail extends Rack {
  units: RackUnit[];
}

export interface DevicePlacement {
  unitId: string;
  rackId: string;
  rackName: string;
  site: string | null;
  room: string | null;
  startUnit: number;
  heightUnits: number;
  face: RackFace;
  slot?: RackSlot;
  totalUnits: number;
}

export interface PortDetail {
  id: string;
  name: string;
  label: string | null;
  portType: string;
  side: string | null;
  pairedPortId: string | null;
  deviceId: string | null;
  deviceName: string | null;
  deviceStatus: DeviceStatus | null;
  rackUnitId: string | null;
  unitKind: RackUnitKind | null;
  unitLabel: string | null;
  startUnit: number | null;
  heightUnits: number | null;
  rackId: string | null;
  rackName: string | null;
}

export interface Cable {
  id: string;
  portAId: string;
  portBId: string;
  status: CableStatus;
  source: "manual" | "lldp" | "lldp_inferred";
  cableType: string | null;
  lengthMeters: number | null;
  color: string | null;
  labelId: string | null;
  notes: string | null;
  portA?: PortDetail | null;
  portB?: PortDetail | null;
}

export interface DevicePortRow {
  id: string;
  deviceId: string | null;
  rackUnitId: string | null;
  name: string;
  label: string | null;
  portType: string;
  side: string | null;
  speedMbps: number | null;
  cable: Cable | null;
  peer: PortDetail | null;
  peerRestricted: boolean;
}

export interface CableTraceHop {
  portId: string;
  cableId: string | null;
  via: "start" | "cable" | "patch_panel";
  port: PortDetail | null;
  restricted: boolean;
}

export interface CableTrace {
  complete: boolean;
  endPortId: string;
  hops: CableTraceHop[];
}

export type SuggestionIssueReason = "port_in_use" | "port_not_found" | "same_port" | "inferred_port_unresolved" | "local_port_unknown" | "confirmed_path_port_mismatch";

export interface SuggestionRunIssue {
  edgeId: string;
  reason: SuggestionIssueReason;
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

export interface SuggestionRun {
  id: string;
  trigger: "manual" | "auto";
  userId: string | null;
  edges: number | null;
  created: number | null;
  removed: number | null;
  conflictCount: number;
  unmatchedCount: number;
  createdAt: string;
}

export interface SuggestionRunDetail extends SuggestionRun {
  conflicts: SuggestionRunIssue[];
  unmatched: SuggestionRunIssue[];
}

export interface SuggestionResult {
  runId: string | null;
  edges: number;
  created: number;
  removed: number;
  conflicts: SuggestionRunIssue[];
  unmatched: SuggestionRunIssue[];
}
