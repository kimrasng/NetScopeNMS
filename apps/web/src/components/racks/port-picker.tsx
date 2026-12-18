"use client";

import { useMemo, useState } from "react";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import FormField from "@cloudscape-design/components/form-field";
import SpaceBetween from "@cloudscape-design/components/space-between";
import { useApi } from "@/hooks/use-api";
import { useI18n } from "@/lib/i18n";
import type { Device, DevicePortRow, PaginatedResponse } from "@/lib/types";

interface PanelOption { id: string; label: string | null; rackName: string; startUnit: number }

interface PortPickerProps {
  value: string | null;
  onChange: (portId: string | null) => void;
  excludePortId?: string;
  excludeDeviceId?: string;
  errorText?: string;
  label?: string;
}

export function PortPicker({ value, onChange, excludePortId, excludeDeviceId, errorText, label }: PortPickerProps) {
  const { t } = useI18n();
  const [target, setTarget] = useState<SelectProps.Option | null>(null);
  const devices = useApi<PaginatedResponse<Device>>("/api/devices", { limit: 200 });
  const panels = useApi<{ data: PanelOption[] }>("/api/racks/panels");
  const targetPath = target?.value
    ? target.value.startsWith("device:") ? `/api/cables/ports?deviceId=${target.value.slice(7)}` : `/api/cables/ports?rackUnitId=${target.value.slice(6)}`
    : null;
  const ports = useApi<{ data: DevicePortRow[] }>(targetPath);

  const targetOptions = useMemo<SelectProps.Options>(() => [
    { label: t("Devices"), options: (devices.data?.data ?? []).filter(device => device.id !== excludeDeviceId).map(device => ({ value: `device:${device.id}`, label: device.name, description: device.ip })) },
    { label: t("Patch panels"), options: (panels.data?.data ?? []).map(panel => ({ value: `panel:${panel.id}`, label: panel.label ?? t("Patch panel"), description: `${panel.rackName} · U${panel.startUnit}` })) },
  ].filter(group => group.options.length > 0), [devices.data, panels.data, excludeDeviceId, t]);

  const portOptions = useMemo<SelectProps.Option[]>(() => (ports.data?.data ?? [])
    .filter(port => port.id !== excludePortId && (!excludeDeviceId || port.deviceId !== excludeDeviceId))
    .map(port => ({
      value: port.id,
      label: port.side ? `${port.name} (${t(port.side === "front" ? "Front" : "Rear")})` : port.name,
      description: port.cable?.status === "confirmed" ? t("In use") : port.label ?? undefined,
      disabled: port.cable?.status === "confirmed",
    })), [ports.data, excludePortId, excludeDeviceId, t]);
  const selectedPort = portOptions.find(option => option.value === value) ?? null;

  return (
    <SpaceBetween size="s">
      <FormField label={label ? `${label} · ${t("Equipment")}` : t("Equipment")}>
        <Select
          selectedOption={target}
          options={targetOptions}
          statusType={devices.loading || panels.loading ? "loading" : "finished"}
          filteringType="auto"
          placeholder={t("Choose a device or patch panel")}
          onChange={({ detail }) => { setTarget(detail.selectedOption); onChange(null); }}
        />
      </FormField>
      <FormField label={label ? `${label} · ${t("Port")}` : t("Port")} errorText={errorText}>
        <Select
          selectedOption={selectedPort}
          options={portOptions}
          disabled={!target}
          statusType={ports.loading ? "loading" : "finished"}
          filteringType="auto"
          empty={t("No ports registered")}
          placeholder={t("Choose a port")}
          onChange={({ detail }) => onChange(detail.selectedOption.value ?? null)}
        />
      </FormField>
    </SpaceBetween>
  );
}
