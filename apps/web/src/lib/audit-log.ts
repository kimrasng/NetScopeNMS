type Translate = (key: string) => string;

// ─── Labels (English text doubles as the translation key) ───────────────────

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "incident.acknowledge": "Acknowledge incident",
  "incident.resolve": "Resolve incident",
  "device.create": "Create device",
  "device.update": "Update device",
  "device.delete": "Delete device",
  "port.create": "Create port",
  "port.delete": "Delete port",
  "port.sync_interfaces": "Sync interface ports",
  "cable.create": "Create cable",
  "cable.update": "Update cable",
  "cable.delete": "Delete cable",
  "cable.approve": "Approve cable suggestion",
  "cable.reject": "Reject cable suggestion",
  "cable.suggest": "Generate cable suggestions",
  "rack.create": "Create rack",
  "rack.update": "Update rack",
  "rack.delete": "Delete rack",
  "rack.unit.create": "Place rack unit",
  "rack.unit.update": "Update rack unit",
  "rack.unit.delete": "Remove rack unit",
  "rack.patch_panel.ports": "Generate patch panel ports",
  "rack.import": "Import CSV",
  "rack.duplicate": "Duplicate rack",
  "maintenance-window.create": "Create maintenance window",
  "maintenance-window.update": "Update maintenance window",
  "maintenance-window.delete": "Delete maintenance window",
  "setup.site-update": "Update site settings",
  "setup.invite-create": "Create invitation",
  "setup.user-delete": "Delete user",
  "invitation.accept": "Accept invitation",
  "config-snapshot.create": "Create config snapshot",
  "config-snapshot.capture": "Capture config snapshot",
  "config-snapshot.delete": "Delete config snapshot",
  "alert-rule.create": "Create alert rule",
  "alert-rule.update": "Update alert rule",
  "alert-rule.delete": "Delete alert rule",
  "profile.update": "Update profile",
  "password.update": "Change password",
};

// Automatic "method:path" actions whose meaning is not a plain create/update/delete.
export const AUDIT_ROUTE_LABELS: Record<string, string> = {
  "post:/api/auth/login": "Log in",
  "post:/api/setup/init": "Complete initial setup",
  "put:/api/setup/users/:id": "Update user",
  "post:/api/notifications/test/:channelId": "Send test notification",
  "post:/api/notifications/channels": "Create notification channel",
  "put:/api/notifications/channels/:id": "Update notification channel",
  "delete:/api/notifications/channels/:id": "Delete notification channel",
  "post:/api/reports/generate": "Generate report",
  "put:/api/topology/positions": "Save topology layout",
  "post:/api/topology/edges": "Create topology link",
  "delete:/api/topology/edges/:id": "Delete topology link",
  "post:/api/dashboards/:id/duplicate": "Duplicate dashboard",
  "post:/api/discovery/run": "Run network discovery",
  "post:/api/ai/query": "Run AI query",
  "post:/api/ai/chat": "Send AI chat message",
  "post:/api/ai/rca/:incidentId": "Run AI root cause analysis",
  "post:/api/ai/providers": "Create AI provider",
  "put:/api/ai/providers/:id": "Update AI provider",
  "delete:/api/ai/providers/:id": "Delete AI provider",
  "post:/api/ai/providers/:id/test": "Test AI provider",
  "post:/api/incidents/:id/ai-analysis": "Run AI incident analysis",
  "post:/api/incidents/:id/comments": "Add incident comment",
  "post:/api/rack-import/preview": "Preview CSV import",
  "post:/api/rack-import/commit": "Import CSV",
};

export const AUDIT_RESOURCE_LABELS: Record<string, string> = {
  incident: "Incident",
  device: "Device",
  device_port: "Device port",
  cable: "Cable",
  rack: "Rack",
  rack_unit: "Rack unit",
  rack_import: "CSV import",
  "maintenance-window": "Maintenance window",
  "site-settings": "Site settings",
  invitation: "Invitation",
  user: "User",
  "config-snapshot": "Config snapshot",
  "alert-rule": "Alert rule",
  "ai-provider": "AI provider",
  "api-key": "API key",
  dashboard: "Dashboard",
  topology: "Topology",
  discovery: "Network discovery",
  "device-group": "Device group",
  notification: "Notification",
  report: "Report",
  auth: "Authentication",
  ai: "AI",
};

// Path segments (and legacy resource names) that point at the labels above.
const RESOURCE_ALIASES: Record<string, string> = {
  incidents: "incident",
  devices: "device",
  ports: "device_port",
  cables: "cable",
  racks: "rack",
  "rack-import": "rack_import",
  "maintenance-windows": "maintenance-window",
  "config-snapshots": "config-snapshot",
  "alert-rules": "alert-rule",
  "api-keys": "api-key",
  dashboards: "dashboard",
  "device-groups": "device-group",
  notifications: "notification",
  reports: "report",
  setup: "user",
};

const METHOD_VERBS: Record<string, string> = {
  post: "Create {resource}",
  put: "Update {resource}",
  patch: "Update {resource}",
  delete: "Delete {resource}",
};

// ─── Helpers ────────────────────────────────────────────────────────────────

const canonicalResource = (resource: string) => RESOURCE_ALIASES[resource] ?? resource;

function lowerFirst(text: string) {
  return /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;
}

function normalizeRoute(action: string) {
  const match = /^([a-z]+):(\/.*)$/.exec(action);
  if (!match) return null;
  const path = match[2].length > 1 ? match[2].replace(/\/+$/, "") : match[2];
  return { method: match[1], path };
}

export function auditResourceLabel(resource: string, t: Translate): string {
  const label = AUDIT_RESOURCE_LABELS[canonicalResource(resource)];
  return label ? t(label) : resource;
}

export function auditActionLabel(action: string, t: Translate): string {
  const explicit = AUDIT_ACTION_LABELS[action];
  if (explicit) return t(explicit);

  const route = normalizeRoute(action);
  if (!route) return action;
  const key = `${route.method}:${route.path}`;
  const known = AUDIT_ROUTE_LABELS[key];
  if (known) return t(known);

  const [api, resource, ...rest] = route.path.split("/").filter(Boolean);
  const verb = METHOD_VERBS[route.method];
  const label = api === "api" && resource ? AUDIT_RESOURCE_LABELS[canonicalResource(resource)] : undefined;
  if (verb && label && rest.every(part => part.startsWith(":"))) {
    const noun = t(label);
    return t(verb).replace("{resource}", noun === label ? lowerFirst(noun) : noun);
  }
  return `${route.method.toUpperCase()} ${route.path}`;
}
