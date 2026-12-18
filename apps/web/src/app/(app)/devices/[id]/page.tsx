"use client";
import { formatDateTime } from "@/lib/date-format";

import { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Tabs from "@cloudscape-design/components/tabs";
import Container from "@cloudscape-design/components/container";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Badge from "@cloudscape-design/components/badge";
import Spinner from "@cloudscape-design/components/spinner";
import Alert from "@cloudscape-design/components/alert";
import Modal from "@cloudscape-design/components/modal";
import Select from "@cloudscape-design/components/select";
import { useCollection } from "@cloudscape-design/collection-hooks";
import { TimeSeriesChart, metricUnit } from "@/components/common/time-series-chart";
import { DeviceCablingTab, DeviceRackLocation } from "@/components/racks/device-cabling-tab";
import { useAuth } from "@/lib/auth";
import { canOperate } from "@/lib/permissions";
import { useApi } from "@/hooks/use-api";
import { useNotifications } from "@/hooks/use-notifications";
import { useI18n } from "@/lib/i18n";
import { apiDelete, apiGet } from "@/lib/api";
import { translateApiMessage } from "@/lib/api-error-message";
import type { Device, DeviceInterface, DeviceStatus, MetricPoint } from "@/lib/types";

const STATUS_MAP: Record<DeviceStatus, { type: "success" | "error" | "warning" | "stopped" | "in-progress"; key: string }> = {
  up: { type: "success", key: "status.up" },
  down: { type: "error", key: "status.down" },
  warning: { type: "warning", key: "status.warning" },
  unknown: { type: "stopped", key: "status.unknown" },
  maintenance: { type: "in-progress", key: "status.maintenance" },
};

function KeyValue({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <Box variant="awsui-key-label">{label}</Box>
      <div>{children}</div>
    </div>
  );
}

function formatSpeed(speed: number | null | undefined): string {
  if (!speed) return "—";
  if (speed >= 1_000_000_000) return `${(speed / 1_000_000_000).toFixed(1)} Gbps`;
  if (speed >= 1_000_000) return `${(speed / 1_000_000).toFixed(1)} Mbps`;
  if (speed >= 1_000) return `${(speed / 1_000).toFixed(1)} Kbps`;
  return `${speed} bps`;
}

function formatBps(bps: number): string {
  if (bps >= 1_000_000_000) return `${(bps / 1_000_000_000).toFixed(2)} Gbps`;
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  if (bps >= 1_000) return `${(bps / 1_000).toFixed(2)} Kbps`;
  return `${bps} bps`;
}

function OverviewTab({ device }: { device: Device }) {
  const { t } = useI18n();
  const status = STATUS_MAP[device.status];
  return (
    <Container header={<Header variant="h2">{t("device.overview")}</Header>}>
      <ColumnLayout columns={3} variant="text-grid">
        <KeyValue label={t("common.name")}>{device.name}</KeyValue>
        <KeyValue label={t("device.ip")}>{device.ip}</KeyValue>
        <KeyValue label={t("common.type")}>
          {t(`deviceType.${device.type}`)}
        </KeyValue>
        <KeyValue label={t("common.status")}>
          <StatusIndicator type={status.type}>{t(status.key)}</StatusIndicator>
        </KeyValue>
        <KeyValue label={t("device.snmpVersion")}>{device.snmpVersion ?? "—"}</KeyValue>
        <KeyValue label={t("device.snmpCommunity")}>{device.snmpCommunityConfigured ? t("Configured") : t("Not configured")}</KeyValue>
        <KeyValue label={t("device.snmpPort")}>{device.snmpPort ?? "—"}</KeyValue>
        <KeyValue label={t("device.location")}>{device.location ?? "—"}</KeyValue>
        <KeyValue label={t("Rack location")}><DeviceRackLocation deviceId={device.id} /></KeyValue>
        <KeyValue label={t("device.vendor")}>{device.vendor ?? "—"}</KeyValue>
        <KeyValue label={t("device.model")}>{device.model ?? "—"}</KeyValue>
        <KeyValue label={t("device.os")}>{device.osVersion ?? "—"}</KeyValue>
        <KeyValue label={t("device.pollingInterval")}>{device.pollingInterval}{t("s")}</KeyValue>
        <KeyValue label={t("device.pollingEnabled")}>{device.pollingEnabled ? t("common.enabled") : t("common.disabled")}</KeyValue>
        <KeyValue label={t("device.lastPolled")}>
          {device.lastPolledAt ? formatDateTime(new Date(device.lastPolledAt)) : t("Never")}
        </KeyValue>
        <KeyValue label={t("device.tags")}>
          {device.tags.length > 0 ? (
            <SpaceBetween direction="horizontal" size="xxs">
              {device.tags.map((tag) => (
                <Badge key={tag}>{tag}</Badge>
              ))}
            </SpaceBetween>
          ) : (
            "—"
          )}
        </KeyValue>
        <KeyValue label={t("device.latitude")}>{device.latitude ?? "—"}</KeyValue>
        <KeyValue label={t("device.longitude")}>{device.longitude ?? "—"}</KeyValue>
      </ColumnLayout>
    </Container>
  );
}

function InterfacesTab({ deviceId }: { deviceId: string }) {
  const { t } = useI18n();
  const { data, loading, error } = useApi<DeviceInterface[]>(`/api/devices/${deviceId}/interfaces`);
  const interfaces = data ?? [];

  const { items, collectionProps } = useCollection(interfaces, {
    sorting: {
      defaultState: { sortingColumn: { sortingField: "name" }, isDescending: false },
    },
  });

  if (error) return <Alert type="error">{t("Failed to load interfaces:")}{error}</Alert>;

  return (
    <Table
      {...collectionProps}
      loading={loading}
      loadingText={t("Loading interfaces...")}
      items={items}
      columnDefinitions={[
        {
          id: "name",
          header: t("device.ifName"),
          cell: (item) => item.name,
          sortingField: "name",
          width: 200,
        },
        {
          id: "status",
          header: t("device.ifStatus"),
          cell: (item) => {
            const type = item.status === "up" ? "success" : item.status === "down" ? "error" : "stopped";
            return <StatusIndicator type={type}>{item.status}</StatusIndicator>;
          },
          sortingField: "status",
          width: 120,
        },
        {
          id: "speed",
          header: t("device.speed"),
          cell: (item) => formatSpeed(item.speed),
          sortingField: "speed",
          width: 130,
        },
        {
          id: "inBps",
          header: t("device.inBps"),
          cell: (item) => formatBps(item.inBps),
          sortingField: "inBps",
          width: 150,
        },
        {
          id: "outBps",
          header: t("device.outBps"),
          cell: (item) => formatBps(item.outBps),
          sortingField: "outBps",
          width: 150,
        },
        {
          id: "errors",
          header: t("Errors"),
          cell: (item) => `In: ${item.inErrors} / Out: ${item.outErrors}`,
          width: 150,
        },
      ]}
      empty={
        <Box textAlign="center" color="inherit">
          <b>{t("No interfaces")}</b>
          <Box variant="p" color="inherit">
            {t("No interfaces discovered for this device.")}</Box>
        </Box>
      }
    />
  );
}

const TIME_RANGE_OPTIONS = [
  { label: "1 Hour", value: "1h" },
  { label: "6 Hours", value: "6h" },
  { label: "24 Hours", value: "24h" },
  { label: "7 Days", value: "7d" },
];

const METRIC_OPTIONS = [
  { label: "CPU", value: "cpu" },
  { label: "Memory", value: "memory" },
  { label: "Bandwidth In", value: "bandwidth_in" },
  { label: "Bandwidth Out", value: "bandwidth_out" },
  { label: "Latency", value: "latency" },
  { label: "Ping", value: "ping" },
];

function getFromDate(range: string): string {
  const now = new Date();
  switch (range) {
    case "1h": return new Date(now.getTime() - 3600_000).toISOString();
    case "6h": return new Date(now.getTime() - 6 * 3600_000).toISOString();
    case "24h": return new Date(now.getTime() - 24 * 3600_000).toISOString();
    case "7d": return new Date(now.getTime() - 7 * 24 * 3600_000).toISOString();
    default: return new Date(now.getTime() - 3600_000).toISOString();
  }
}

function MetricsTab({ deviceId }: { deviceId: string }) {
  const { t } = useI18n();
  const [metric, setMetric] = useState("cpu");
  const [timeRange, setTimeRange] = useState("1h");
  const [metricsData, setMetricsData] = useState<MetricPoint[]>([]);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);

  const fetchMetrics = useCallback(async () => {
    setMetricsLoading(true);
    setMetricsError(null);
    try {
      const from = getFromDate(timeRange);
      const to = new Date().toISOString();
      const bucket = timeRange === "7d" ? "1 hour" : timeRange === "24h" ? "5 minutes" : "1 minute";
      const res = await apiGet<{ data: MetricPoint[] }>("/api/metrics", { deviceId, metric, from, to, bucket });
      setMetricsData(res.data ?? []);
    } catch (err) {
      setMetricsError(err instanceof Error ? err.message : "Failed to load metrics");
    } finally {
      setMetricsLoading(false);
    }
  }, [deviceId, metric, timeRange]);

  useEffect(() => {
    fetchMetrics();
  }, [fetchMetrics]);

  return (
    <Container
      header={
        <Header
          variant="h2"
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Select
                selectedOption={{ value: metric, label: t(`metric.${metric}`) }}
                onChange={({ detail }) => setMetric(detail.selectedOption.value!)}
                options={METRIC_OPTIONS.map(option => ({ ...option, label: t(`metric.${option.value}`) }))}
              />
              <Select
                selectedOption={{ value: timeRange, label: t(`metrics.${timeRange}`) }}
                onChange={({ detail }) => setTimeRange(detail.selectedOption.value!)}
                options={TIME_RANGE_OPTIONS.map(option => ({ ...option, label: t(`metrics.${option.value}`) }))}
              />
            </SpaceBetween>
          }
        >
          {t("device.metrics")}
        </Header>
      }
    >
      {metricsLoading && (
        <Box textAlign="center" padding={{ vertical: "xl" }}>
          <Spinner size="large" />
        </Box>
      )}
      {metricsError && <Alert type="error">{metricsError}</Alert>}
      {!metricsLoading && !metricsError && metricsData.length === 0 && (
        <Box textAlign="center" padding={{ vertical: "xl" }} color="text-status-inactive">
          {t("No metrics data available for the selected range.")}</Box>
      )}
      {!metricsLoading && !metricsError && metricsData.length > 0 && <TimeSeriesChart title={`${t("device.metrics")} · ${t(`metric.${metric}`)}`} unit={metricUnit(metric)} height={320} series={[{ title: t("metrics.avg"), points: metricsData.map(point => ({ time: point.time, value: point.avg_value })) }, { title: t("metrics.max"), points: metricsData.map(point => ({ time: point.time, value: point.max_value })) }, { title: t("metrics.min"), points: metricsData.map(point => ({ time: point.time, value: point.min_value })) }]} />}

    </Container>
  );
}

const DEVICE_TAB_IDS = ["overview", "interfaces", "cabling", "metrics"];

export default function DeviceDetailPage() {
  const { user } = useAuth();
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { addNotification } = useNotifications();
  const { data: device, loading, error } = useApi<Device>(`/api/devices/${id}`);
  const [activeTabId, setActiveTabId] = useState("overview");
  const [deleteVisible, setDeleteVisible] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (DEVICE_TAB_IDS.includes(hash)) setActiveTabId(hash);
  }, []);

  function handleTabChange(tabId: string) {
    setActiveTabId(tabId);
    window.history.replaceState(window.history.state, "", `#${tabId}`);
  }

  async function handleDelete() {
    setDeleting(true);
    try {
      await apiDelete(`/api/devices/${id}`);
      addNotification({ type: "success", content: t("Device deleted successfully.") });
      router.push("/devices");
    } catch (err: unknown) {
      addNotification({
        type: "error",
        content: err instanceof Error ? translateApiMessage(err.message, t) : t("Failed to delete device."),
      });
      setDeleting(false);
      setDeleteVisible(false);
    }
  }

  if (loading && !device) {
    return (
      <ContentLayout header={<Header variant="h1">{t("Loading...")}</Header>}>
        <Box textAlign="center" padding={{ vertical: "xxxl" }}>
          <Spinner size="large" />
        </Box>
      </ContentLayout>
    );
  }

  if (error || !device) {
    return (
      <ContentLayout header={<Header variant="h1">{t("Device")}</Header>}>
        <Alert type="error">{error ? translateApiMessage(error, t) : t("Device not found.")}</Alert>
      </ContentLayout>
    );
  }

  return (
    <>
      <ContentLayout
        header={
          <Header
            variant="h1"
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button disabled={!canOperate(user)} onClick={() => router.push(`/devices/${id}/edit`)}>{t("common.edit")}</Button>
                <Button disabled={user?.role !== "super_admin" && user?.role !== "admin"} onClick={() => setDeleteVisible(true)}>{t("common.delete")}</Button>
              </SpaceBetween>
            }
          >
            {device.name}
          </Header>
        }
      >
        <SpaceBetween size="l">
          <Tabs
            activeTabId={activeTabId}
            onChange={({ detail }) => handleTabChange(detail.activeTabId)}
            tabs={[
              {
                label: t("device.overview"),
                id: "overview",
                content: <OverviewTab device={device} />,
              },
              {
                label: t("device.interfaces"),
                id: "interfaces",
                content: <InterfacesTab deviceId={id} />,
              },
              {
                label: t("Ports & cabling"),
                id: "cabling",
                content: <DeviceCablingTab deviceId={id} />,
              },
              {
                label: t("device.metrics"),
                id: "metrics",
                content: <MetricsTab deviceId={id} />,
              },
            ]}
          />
        </SpaceBetween>
      </ContentLayout>

      <Modal
        visible={deleteVisible}
        onDismiss={() => setDeleteVisible(false)}
        header={t("Delete device")}
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setDeleteVisible(false)}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" loading={deleting} onClick={handleDelete}>
                {t("common.delete")}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        {t("Are you sure you want to delete")}<b>{device.name}</b>{t("? This action cannot be undone.")}</Modal>
    </>
  );
}
