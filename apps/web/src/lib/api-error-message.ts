export type Translate = (key: string) => string;

export const API_EXACT_MESSAGES = [
  "Full scope required",
  "Restricted access needs at least one device or group",
  "Rack not found",
  "Rack unit not found",
  "Port not found",
  "Cable not found",
  "Cable is not a suggestion",
  "A port is already connected by another cable",
  "A rack with this name already exists in the same site and room",
  "Device is already placed in a rack",
  "Patch panel already has ports",
  "Ports can only be generated for patch panel units",
  "Rack could not be resolved",
  "The import contains errors. Run Preview again to review them.",
  "The CSV is empty",
  "The CSV has no data rows",
  "rack is required",
  "rack, site and room must be at most 255 characters",
  "start_unit must be a whole number of at least 1",
  "height_units must be a whole number between 1 and 100",
  "total_units must be a whole number between 1 and 100",
  "label must be at most 255 characters",
  "ports is only allowed for patch_panel rows",
  "ports must be a whole number between 1 and 96",
  "device is required for device rows",
  "device is only allowed for device rows",
  "label is required for non-device rows",
  "a_device is required",
  "a_port is required",
  "b_device is required",
  "b_port is required",
  "Port names must be at most 255 characters",
  "A patch panel endpoint needs a label after panel:",
  "cable_type and color must be at most 30 characters",
  "label_id must be at most 100 characters",
  "length_m must be a number greater than 0 and at most 10000",
  "A cable needs two different ports",
  "An identical cable already exists",
  "Promotes a suggested cable",
] as const;

export const API_MESSAGE_TEMPLATES = [
  "Unit {unit} is already occupied by line {line}",
  "Units {range} are already occupied by line {line}",
  "Unit {unit} is already occupied",
  "Units {range} are already occupied",
  "Placement exceeds the rack height of {height}U",
  "Cannot shrink below {height}U while units are placed there",
  "Device is already placed by line {line}",
  "Device \"{token}\" was not found or is not accessible",
  "Several devices match name \"{value}\"",
  "Several devices match IP address \"{value}\"",
  "Several racks match \"{label}\"",
  "Patch panel \"{label}\" was not found",
  "Several patch panels are labeled \"{label}\"",
  "Port \"{port}\" does not exist on patch panel \"{label}\"",
  "End {side}: port is already connected by line {line}",
  "End {side}: port is already connected by another cable",
  "End {side}: {message}",
  "kind must be one of {values}",
  "face must be one of {values}",
  "Missing required column: {columns}",
  "Missing required columns: {columns}",
  "Too many rows (maximum {max})",
  "Unterminated quoted field starting on line {line}",
  "Rate limit exceeded, retry in {n} second",
  "Rate limit exceeded, retry in {n} seconds",
  "Rate limit exceeded, retry in {n} minute",
  "Rate limit exceeded, retry in {n} minutes",
] as const;

const NESTED = new Set(["message"]);

const compiled = API_MESSAGE_TEMPLATES.map(template => {
  const names: string[] = [];
  const source = template.split(/(\{\w+\})/).map(part => {
    const match = /^\{(\w+)\}$/.exec(part);
    if (!match) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    names.push(match[1]);
    return "(.+?)";
  }).join("");
  return { template, names, pattern: new RegExp(`^${source}$`) };
});

export function translateApiMessage(message: string, t: Translate): string {
  const exact = t(message);
  if (exact !== message) return exact;
  for (const { template, names, pattern } of compiled) {
    const match = pattern.exec(message);
    if (!match) continue;
    const values = new Map(names.map((name, index) => [name, NESTED.has(name) ? translateApiMessage(match[index + 1], t) : match[index + 1]]));
    return t(template).replace(/\{(\w+)\}/g, (placeholder, name: string) => values.get(name) ?? placeholder);
  }
  return message;
}
