"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useState, useRef } from "react";
import { getNodesBounds, getViewportForBounds, ReactFlow, Background, Controls, useNodesState, type Node, type ReactFlowInstance } from "@xyflow/react";
import SegmentedControl from "@cloudscape-design/components/segmented-control";
import Box from "@cloudscape-design/components/box";
import Header from "@cloudscape-design/components/header";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import { colorBackgroundContainerContent, colorBackgroundLayoutMain, colorBorderDividerDefault, colorChartsPaletteCategorical2, colorTextBodyDefault, fontFamilyBase } from "@cloudscape-design/design-tokens";
import { DeviceStatusLabel } from "@/components/common/device-status";
import { statusColors } from "./status-colors";
import { useI18n } from "@/lib/i18n";
import Button from "@cloudscape-design/components/button";
import Select from "@cloudscape-design/components/select";
import FormField from "@cloudscape-design/components/form-field";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Alert from "@cloudscape-design/components/alert";
import Table from "@cloudscape-design/components/table";
import Pagination from "@cloudscape-design/components/pagination";
import Spinner from "@cloudscape-design/components/spinner";
import { useCollection } from "@cloudscape-design/collection-hooks";
import Link from "@cloudscape-design/components/link";
import { useApi } from "@/hooks/use-api";
import { useAuth } from "@/lib/auth";
import { useTheme } from "@/lib/theme";
import { canOperate } from "@/lib/permissions";
import { buildFlowEdges, indexPlacements, layerLinkPairs, placementLine, placementTooltip, type TopologyLayer } from "@/lib/topology-physical";
import { rackGroupLayout } from "@/lib/topology-rack-group";
import { TopologyLegend } from "./topology-legend";
import { apiPut, apiPost, apiDelete } from "@/lib/api";
import type { Device, DeviceGroup, PaginatedResponse, PhysicalLink, TopologyPlacement, TopologyPosition } from "@/lib/types";
import styles from "./viewers.module.css";
interface Edge { id: string; sourceDeviceId: string; targetDeviceId: string; sourcePort: string; discoveryMethod: string }
interface Graph { nodes: Device[]; edges: Edge[]; positions: TopologyPosition[]; placements?: TopologyPlacement[] }
const physicalEdgeStyles = { physical: { stroke: colorChartsPaletteCategorical2, strokeWidth: 2, strokeDasharray: "6 4" }, physicalLabel: { fill: colorTextBodyDefault } };
// Above this node count the auto layout runs in a lazily loaded ELK web worker
// so dragging or zooming stays responsive while the arrangement is computed.
// Below it the long-standing in-thread layered arrangement is applied directly.
const ELK_MIN_NODES = 200;
export function TopologyViewer() {
  const { t } = useI18n();
  const { data: groups } = useApi<PaginatedResponse<DeviceGroup>>("/api/device-groups", { limit: 200 });
  const [groupId, setGroupId] = useState("");
  const [focusId, setFocusId] = useState("");
  const [messageType, setMessageType] = useState<"success" | "error">("success");
  const { data, error, refetch } = useApi<Graph>("/api/topology/graph", { includePhysical: "false" });
  const { user } = useAuth();
  const { resolvedTheme } = useTheme();
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const dirty = useRef(false);
  const flow = useRef<Pick<ReactFlowInstance, "fitView" | "setViewport"> | null>(null);
  const fitAfterLayout = useRef(false);
  const canvas = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true);
  const [layer, setLayer] = useState<TopologyLayer>("logical");
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [rackSummary, setRackSummary] = useState("");
  const layoutRun = useRef(0);
  useEffect(() => () => { mounted.current = false; }, []);
  const { data: physical, error: physicalError } = useApi<{ data: PhysicalLink[] }>(layer === "logical" ? null : "/api/topology/physical-links");
  const placementByDevice = useMemo(() => indexPlacements(data?.placements), [data?.placements]);
  const deviceNames = useMemo(() => new Map(data?.nodes.map(device => [device.id, device.name])), [data?.nodes]);
  const visibleIds = useMemo(() => new Set((data?.nodes ?? []).filter(device => !groupId || device.groupId === groupId).map(device => device.id)), [data?.nodes, groupId]);
  const nodeLabel = useCallback((device: Device) => {
    const placement = placementByDevice.get(device.id);
    const text = `${device.name} · ${t(`status.${device.status}`)}\n${device.ip}${placement ? `\n${placementLine(placement)}` : ""}`;
    return <span title={placement ? placementTooltip(placement) : undefined}>{text}</span>;
  }, [placementByDevice, t]);
  const [source, setSource] = useState(""); const [target, setTarget] = useState("");
  const [message, setMessage] = useState(""); const [busy, setBusy] = useState(false);
  const autoLayout = useCallback(() => {
    if (!data) return;
    const levels = new Map<string, number>();
    const positions = new Map<string, { x: number; y: number }>();
    let offset = 0;
    const adjacency = new Map(data.nodes.map(device => [device.id, [] as string[]]));
    for (const [from, to] of layerLinkPairs(layer, data.edges, physical?.data ?? [])) { adjacency.get(from)?.push(to); adjacency.get(to)?.push(from); }
    for (const device of data.nodes) {
      if (levels.has(device.id) || !adjacency.get(device.id)?.length) continue;
      levels.set(device.id, 0); const queue = [device.id];
      for (let i = 0; i < queue.length; i++) for (const next of adjacency.get(queue[i]) ?? []) if (!levels.has(next)) { levels.set(next, (levels.get(queue[i]) ?? 0) + 1); queue.push(next); }
      const counts = new Map<number, number>();
      for (const id of queue) { const level = levels.get(id) ?? 0; const row = counts.get(level) ?? 0; counts.set(level, row + 1); positions.set(id, { x: level * 280, y: offset + row * 110 }); }
      offset += Math.max(...counts.values()) * 110 + 80;
    }
    setNodes(previous => {
      const previousById = new Map(previous.map(node => [node.id, node]));
      let isolated = 0;
      return data.nodes.map(device => { let position = positions.get(device.id); if (!position) { position = { x: (isolated % 4) * 280, y: offset + Math.floor(isolated / 4) * 110 }; isolated++; } return { ...previousById.get(device.id), id: device.id, position, data: { label: nodeLabel(device) }, className: styles.node, style: { borderColor: statusColors[device.status], background: colorBackgroundContainerContent, color: colorTextBodyDefault, fontFamily: fontFamilyBase } }; });
    });
    fitAfterLayout.current = true;
    dirty.current = true;
  }, [data, layer, nodeLabel, physical, setNodes]);
  const applyLayoutPositions = useCallback((graph: Graph, positions: Map<string, { x: number; y: number }>, fitFromPositions = false) => {
    setNodes(previous => {
      const previousById = new Map(previous.map(node => [node.id, node]));
      return graph.nodes.map(device => {
        const existing = previousById.get(device.id);
        const position = positions.get(device.id) ?? existing?.position ?? { x: 0, y: 0 };
        return { ...existing, id: device.id, position, data: { label: nodeLabel(device) }, className: styles.node, style: { borderColor: statusColors[device.status], background: colorBackgroundContainerContent, color: colorTextBodyDefault, fontFamily: fontFamilyBase } };
      });
    });
    // Large layouts move every node, so route the edges once against the final
    // viewport instead of routing them twice (before and around the deferred
    // fit). When a group filter is active the deferred fit keeps fitting only
    // the visible devices, matching the established behavior.
    const rect = fitFromPositions && positions.size > 0 && visibleIds.size === graph.nodes.length ? canvas.current?.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0 && flow.current) {
      const sample = document.querySelector(`.${styles.node}`) as HTMLElement | null;
      const nodeRect = sample?.getBoundingClientRect();
      const bounds = getNodesBounds([...positions].map(([id, position]) => ({ id, position, data: {}, width: nodeRect?.width ?? 200, height: nodeRect?.height ?? 60 })));
      const viewport = getViewportForBounds(bounds, rect.width, rect.height, 0.1, 1, 0.1);
      void flow.current.setViewport({ x: viewport.x, y: viewport.y, zoom: viewport.zoom });
      fitAfterLayout.current = false;
    } else { fitAfterLayout.current = true; }
    dirty.current = true;
  }, [nodeLabel, setNodes, visibleIds]);
  const rackLayout = useCallback(() => {
    if (!data) return;
    const layout = rackGroupLayout(data.nodes, data.placements);
    applyLayoutPositions(data, layout.positions, false);
    const unplaced = layout.unplacedGroup?.deviceCount ?? 0;
    setRackSummary(`${layout.groups.length} ${t("Racks")}${unplaced > 0 ? ` · ${unplaced} ${t("Unplaced devices")}` : ""}`);
  }, [applyLayoutPositions, data, t]);
  const runAutoLayout = useCallback(() => {
    if (!data) return;
    if (data.nodes.length <= ELK_MIN_NODES) { autoLayout(); return; }
    const runId = ++layoutRun.current;
    setLayoutBusy(true);
    void (async () => {
      try {
        const { elkLayout } = await import("./elk-layout");
        const pairs: Array<[string, string]> = [];
        for (const [from, to] of layerLinkPairs(layer, data.edges, physical?.data ?? [])) pairs.push([from, to]);
        const result = await elkLayout({ ids: data.nodes.map(node => node.id), pairs });
        // Ignore stale results (unmount, filter change or a newer layout request).
        if (mounted.current && runId === layoutRun.current) { applyLayoutPositions(data, result.positions, visibleIds.size === data.nodes.length); setRackSummary(""); }
      } catch {
        if (runId === layoutRun.current) autoLayout(); // simple layered arrangement as fallback
      } finally {
        if (runId === layoutRun.current) setLayoutBusy(false);
      }
    })();
  }, [applyLayoutPositions, autoLayout, data, layer, physical, setRackSummary, visibleIds]);
  useEffect(() => { if (fitAfterLayout.current) { fitAfterLayout.current = false; const frame = requestAnimationFrame(() => { void flow.current?.fitView({ minZoom: 0.1, maxZoom: 1 }); }); return () => cancelAnimationFrame(frame); } }, [nodes]);
  useEffect(() => {
    if (!data) return;
    const savedByDevice = new Map(data.positions.map(position => [position.deviceId, position]));
    setNodes(previous => {
      const previousById = new Map(previous.map(node => [node.id, node]));
      return data.nodes.map((device, index) => {
        const existing = previousById.get(device.id); const saved = savedByDevice.get(device.id);
        return { ...existing, id: device.id, position: dirty.current && existing ? existing.position : saved ? { x: saved.x, y: saved.y } : { x: (index % 4) * 260, y: Math.floor(index / 4) * 110 }, data: { label: nodeLabel(device) }, className: styles.node, style: { borderColor: statusColors[device.status], background: colorBackgroundContainerContent, color: colorTextBodyDefault, fontFamily: fontFamilyBase } };
      });
    });
  }, [data, nodeLabel, setNodes]);
  const perform = async (operation: () => Promise<unknown>, success: string) => { setBusy(true); setMessage(""); try { await operation(); setMessageType("success"); setMessage(t(success)); await refetch(); } catch (err) { setMessageType("error"); setMessage(err instanceof Error ? err.message : "Operation failed"); } finally { setBusy(false); } };
  const options = useMemo(() => data?.nodes.map(device => ({ label: `${device.name} (${device.ip})`, value: device.id })) ?? [], [data?.nodes]);
  const groupOptions = [{ value: "", label: t("All groups") }, ...(groups?.data ?? []).map(group => ({ value: group.id, label: group.name }))];
  const flowNodes = useMemo(() => nodes.map(node => visibleIds.has(node.id) ? node : { ...node, hidden: true }), [nodes, visibleIds]);
  const flowEdges = useMemo(() => buildFlowEdges({
    layer, logical: data?.edges ?? [], physical: physical?.data ?? [], visibleIds,
    deviceName: id => deviceNames.get(id), logicalLabel: edge => edge.sourcePort || (edge.discoveryMethod === "manual" ? t("Manual") : edge.discoveryMethod.toUpperCase()),
    viaWord: t("via"), styles: physicalEdgeStyles,
  }), [layer, data?.edges, physical, visibleIds, deviceNames, t]);
  const deferredEdges = useDeferredValue(flowEdges);
  const connections = useMemo(() => (data?.edges ?? []).filter(edge => visibleIds.has(edge.sourceDeviceId) && visibleIds.has(edge.targetDeviceId)), [data?.edges, visibleIds]);
  const { items, collectionProps, paginationProps, actions } = useCollection(connections, { pagination: { pageSize: 50 } });
  return <SpaceBetween size="m">
    {error && <Alert type="error">{error}</Alert>}{message && <Alert type={messageType} dismissible onDismiss={() => setMessage("")}>{message}</Alert>}
    <SpaceBetween direction="horizontal" size="m">
      <FormField label={t("Focus device")}><Select filteringType="auto" options={options} selectedOption={options.find(option => option.value === focusId) ?? null} placeholder={t("Find a device by name or IP")} onChange={({ detail }) => { const id = detail.selectedOption.value ?? ""; setFocusId(id); if (groupId) actions.setCurrentPage(1); setGroupId(""); requestAnimationFrame(() => { void flow.current?.fitView({ nodes: [{ id }], minZoom: 0.6, maxZoom: 1.1, padding: 0.5 }); }); }} /></FormField>
      <FormField label={t("Device groups")}><Select options={groupOptions} selectedOption={groupOptions.find(option => option.value === groupId) ?? groupOptions[0]} onChange={({ detail }) => { setGroupId(detail.selectedOption.value ?? ""); actions.setCurrentPage(1); setFocusId(""); requestAnimationFrame(() => { void flow.current?.fitView({ minZoom: 0.25, maxZoom: 1 }); }); }} /></FormField>
    </SpaceBetween>
    <SpaceBetween direction="horizontal" size="s"><Button onClick={() => { setFocusId(""); void flow.current?.fitView({ minZoom: 0.1, maxZoom: 1 }); }}>{t("Fit all devices")}</Button><Button disabled={layer !== "logical" && !physical} loading={layoutBusy} onClick={runAutoLayout}>{t("Auto layout")}</Button><Button disabled={!nodes.length} onClick={rackLayout}>{t("Group by rack")}</Button>{canOperate(user) && <Button loading={busy} disabled={!nodes.length} onClick={() => perform(async () => { await apiPut("/api/topology/positions", nodes.map(node => ({ deviceId: node.id, ...node.position }))); dirty.current = false; }, "Layout saved")}>{t("Save layout")}</Button>}<Box>{visibleIds.size} / {data?.nodes.length ?? 0} {t("devices")}</Box>{rackSummary && <Box>{rackSummary}</Box>}</SpaceBetween>
    <SpaceBetween direction="horizontal" size="m"><FormField label={t("Link layer")}><SegmentedControl selectedId={layer} onChange={({ detail }) => setLayer(detail.selectedId as TopologyLayer)} options={[{ id: "logical", text: t("Logical links") }, { id: "physical", text: t("Physical cabling") }, { id: "both", text: t("Both") }]} /></FormField></SpaceBetween>
    <TopologyLegend layer={layer} physicalColor={colorChartsPaletteCategorical2} />
    {layer !== "logical" && (physicalError ? <Alert type="error">{physicalError}</Alert> : !physical ? <Spinner /> : physical.data.length === 0 && <Alert type="info">{t("No physical links yet. Add cables or generate LLDP suggestions to see them here.")} <Link href="/cables">{t("Open cables")}</Link></Alert>)}
    <SpaceBetween direction="horizontal" size="m">{(["up", "down", "warning", "unknown", "maintenance"] as const).map(status => <DeviceStatusLabel key={status} status={status} />)}</SpaceBetween>
    <div ref={canvas} className={styles.canvas}><ReactFlow<Node> style={{ background: colorBackgroundLayoutMain }} colorMode={resolvedTheme} minZoom={0.1} fitViewOptions={{ minZoom: 0.1, maxZoom: 1 }} ariaLabelConfig={{ "controls.ariaLabel": t("Graph controls"), "controls.zoomIn.ariaLabel": t("Zoom in"), "controls.zoomOut.ariaLabel": t("Zoom out"), "controls.fitView.ariaLabel": t("Fit all devices"), "controls.interactive.ariaLabel": t("Toggle graph interaction") }} onInit={instance => { flow.current = instance; }} nodes={flowNodes} onNodeDoubleClick={(_event, node) => { window.location.assign(`/devices/${node.id}`); }} edges={deferredEdges} onNodesChange={onNodesChange} onNodeDragStart={() => { dirty.current = true; }} nodesConnectable={false} onlyRenderVisibleElements fitView><Background bgColor={colorBackgroundLayoutMain} color={colorBorderDividerDefault} /><Controls /></ReactFlow></div>
    {canOperate(user) && <ExpandableSection headerText={t("Manage connections")}><SpaceBetween direction="horizontal" size="s">
      <FormField label={t("Source device")}><Select filteringType="auto" options={options} selectedOption={options.find(option => option.value === source) ?? null} onChange={({ detail }) => setSource(detail.selectedOption.value ?? "")} /></FormField>
      <FormField label={t("Target device")}><Select filteringType="auto" options={options} selectedOption={options.find(option => option.value === target) ?? null} onChange={({ detail }) => setTarget(detail.selectedOption.value ?? "")} /></FormField>
      <Button disabled={!source || !target || source === target} loading={busy} onClick={() => perform(() => apiPost("/api/topology/edges", { sourceDeviceId: source, targetDeviceId: target }), "Connection saved")}>{t("Add connection")}</Button>
    </SpaceBetween></ExpandableSection>}
    <Table {...collectionProps} trackBy="id" header={<Header counter={`(${connections.length})`}>{t("Network connections")}</Header>} items={items} pagination={<Pagination {...paginationProps} />} columnDefinitions={[
      { id: "source", header: t("Source"), cell: edge => <Link href={`/devices/${edge.sourceDeviceId}`}>{deviceNames.get(edge.sourceDeviceId)}</Link> },
      { id: "target", header: t("Target"), cell: edge => <Link href={`/devices/${edge.targetDeviceId}`}>{deviceNames.get(edge.targetDeviceId)}</Link> },
      { id: "method", header: t("Method / port"), cell: edge => `${edge.discoveryMethod === "manual" ? t("Manual") : edge.discoveryMethod.toUpperCase()} ${edge.sourcePort}` },
      ...(canOperate(user) ? [{ id: "action", header: t("Actions"), cell: (edge: Edge) => <Button variant="inline-link" onClick={() => perform(() => apiDelete(`/api/topology/edges/${edge.id}`), "Connection removed")}>{t("Remove")}</Button> }] : []),
    ]} empty={t(canOperate(user) ? "No connections. Run discovery or add a connection." : "No connections are available within your device scope.")} />
  </SpaceBetween>;
}
