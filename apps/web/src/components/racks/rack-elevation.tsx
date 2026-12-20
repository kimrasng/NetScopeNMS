"use client";

import { colorBackgroundContainerContent, colorBackgroundControlDisabled, colorBackgroundLayoutMain, colorBorderControlDefault, colorBorderDividerDefault, colorBorderItemFocused, colorTextBodyDefault, colorTextBodySecondary, colorTextStatusInactive } from "@cloudscape-design/design-tokens";
import { useI18n } from "@/lib/i18n";
import { statusColors } from "@/components/network/status-colors";
import { faceCoverage, rackRowIndex, unitLabelRange, unitsForFace, UNIT_HEIGHT_PX } from "@/lib/rack-layout";
import type { RackDetail, RackSlot, RackUnit } from "@/lib/types";
import styles from "./rack-elevation.module.css";

interface RackElevationProps {
  rack: RackDetail;
  face: "front" | "rear";
  selectedUnitId: string | null;
  canEdit: boolean;
  onSelectUnit: (unit: RackUnit) => void;
  onSelectFree: (startUnit: number, slot: RackSlot) => void;
  freeLabel: (unit: number, slot: RackSlot) => string;
  unitAriaLabel: (unit: RackUnit, range: string) => string;
  onUnitKeyDown?: (unit: RackUnit, key: string) => void;
}

type FreeSlot = RackSlot;

function unitTitle(unit: RackUnit, t: (key: string) => string) {
  if (unit.restricted) return t(unit.label ?? "");
  const label = unit.deviceName ?? unit.label;
  if (label) return label;
  return unit.kind === "reserved" ? t("rackUnit.reserved") : "";
}

const positionFor = (slot: RackSlot): { left: string; width: string } =>
  slot === "left" ? { left: "0%", width: "50%" } : slot === "right" ? { left: "50%", width: "50%" } : { left: "0%", width: "100%" };

export function RackElevation({ rack, face, selectedUnitId, canEdit, onSelectUnit, onSelectFree, freeLabel, unitAriaLabel, onUnitKeyDown }: RackElevationProps) {
  const { t } = useI18n();
  const visible = unitsForFace(rack.units, face);
  const coverage = faceCoverage(rack.units, face, rack.totalUnits);
  const height = rack.totalUnits * UNIT_HEIGHT_PX;
  const unitNumbers = Array.from({ length: rack.totalUnits }, (_, index) => index + 1);
  const freeSlotStyle = (unit: number, slot: FreeSlot) => ({
    top: rackRowIndex(unit, 1, rack.totalUnits, rack.descendingUnits) * UNIT_HEIGHT_PX,
    height: UNIT_HEIGHT_PX,
    borderBottomColor: colorBorderDividerDefault,
    color: colorTextBodySecondary,
    ...positionFor(slot === "full" ? "full" : slot),
  });

  return (
    <div className={styles.frame} style={{ color: colorTextBodyDefault }}>
      <div className={styles.gutter} style={{ height }} aria-hidden="true">
        {unitNumbers.map(unit => (
          <span key={unit} className={styles.gutterLabel} style={{ top: rackRowIndex(unit, 1, rack.totalUnits, rack.descendingUnits) * UNIT_HEIGHT_PX, height: UNIT_HEIGHT_PX, color: colorTextBodySecondary }}>{unit}</span>
        ))}
      </div>
      <div className={styles.body} style={{ height, borderColor: colorBorderControlDefault, background: colorBackgroundLayoutMain }}>
        {unitNumbers.map(unit => {
          const covered = coverage.get(unit) ?? { left: false, right: false };
          const freeSlots: FreeSlot[] = !covered.left && !covered.right ? ["full"] : covered.left && !covered.right ? ["right"] : !covered.left && covered.right ? ["left"] : [];
          if (!canEdit) {
            return freeSlots.map(slot => <div key={`free-${unit}-${slot}`} className={`${styles.slot} ${styles.slotStatic}`} style={freeSlotStyle(unit, slot)} />);
          }
          return freeSlots.map(slot => (
            <button key={`free-${unit}-${slot}`} type="button" className={styles.slot} style={freeSlotStyle(unit, slot)} aria-label={freeLabel(unit, slot)} onClick={() => onSelectFree(unit, slot)} />
          ));
        })}
        {visible.map(unit => {
          const selected = unit.id === selectedUnitId;
          const passive = unit.kind !== "device";
          const accent = unit.deviceStatus ? statusColors[unit.deviceStatus] : colorTextStatusInactive;
          const range = unitLabelRange(unit.startUnit, unit.heightUnits);
          return (
            <button
              key={unit.id}
              type="button"
              className={styles.unit}
              aria-pressed={selected}
              aria-label={unitAriaLabel(unit, range)}
              onClick={() => onSelectUnit(unit)}
              onKeyDown={onUnitKeyDown ? event => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                onUnitKeyDown(unit, event.key);
              } : undefined}
              style={{
                top: rackRowIndex(unit.startUnit, unit.heightUnits, rack.totalUnits, rack.descendingUnits) * UNIT_HEIGHT_PX,
                height: unit.heightUnits * UNIT_HEIGHT_PX,
                background: passive ? colorBackgroundControlDisabled : colorBackgroundContainerContent,
                color: colorTextBodyDefault,
                borderColor: selected ? colorBorderItemFocused : colorBorderControlDefault,
                borderLeftColor: selected ? colorBorderItemFocused : passive ? colorBorderControlDefault : accent,
                outline: selected ? `2px solid ${colorBorderItemFocused}` : "none",
                opacity: unit.face === "both" || unit.kind !== "blank" ? 1 : 0.7,
                ...positionFor(unit.slot),
              }}
            >
              <span className={styles.unitText}><strong>{unitTitle(unit, t)}</strong></span>
              {unit.deviceIp && <span className={styles.unitText} style={{ color: colorTextBodySecondary }}>{unit.deviceIp}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
