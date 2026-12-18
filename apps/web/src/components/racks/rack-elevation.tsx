"use client";

import { colorBackgroundContainerContent, colorBackgroundControlDisabled, colorBackgroundLayoutMain, colorBorderControlDefault, colorBorderDividerDefault, colorBorderItemFocused, colorTextBodyDefault, colorTextBodySecondary, colorTextStatusInactive } from "@cloudscape-design/design-tokens";
import { useI18n } from "@/lib/i18n";
import { statusColors } from "@/components/network/status-colors";
import { freeUnits, rackRowIndex, unitLabelRange, unitsForFace, UNIT_HEIGHT_PX } from "@/lib/rack-layout";
import type { RackDetail, RackUnit } from "@/lib/types";
import styles from "./rack-elevation.module.css";

interface RackElevationProps {
  rack: RackDetail;
  face: "front" | "rear";
  selectedUnitId: string | null;
  canEdit: boolean;
  onSelectUnit: (unit: RackUnit) => void;
  onSelectFree: (startUnit: number) => void;
  freeLabel: (unit: number) => string;
  unitAriaLabel: (unit: RackUnit, range: string) => string;
}

function unitTitle(unit: RackUnit, t: (key: string) => string) {
  return unit.restricted ? t(unit.label ?? "") : unit.deviceName ?? unit.label ?? "";
}

export function RackElevation({ rack, face, selectedUnitId, canEdit, onSelectUnit, onSelectFree, freeLabel, unitAriaLabel }: RackElevationProps) {
  const { t } = useI18n();
  const visible = unitsForFace(rack.units, face);
  const free = freeUnits(rack.units, rack.totalUnits, face);
  const height = rack.totalUnits * UNIT_HEIGHT_PX;
  const unitNumbers = Array.from({ length: rack.totalUnits }, (_, index) => index + 1);

  return (
    <div className={styles.frame} style={{ color: colorTextBodyDefault }}>
      <div className={styles.gutter} style={{ height }} aria-hidden="true">
        {unitNumbers.map(unit => (
          <span key={unit} className={styles.gutterLabel} style={{ top: rackRowIndex(unit, 1, rack.totalUnits, rack.descendingUnits) * UNIT_HEIGHT_PX, height: UNIT_HEIGHT_PX, color: colorTextBodySecondary }}>{unit}</span>
        ))}
      </div>
      <div className={styles.body} style={{ height, borderColor: colorBorderControlDefault, background: colorBackgroundLayoutMain }}>
        {free.map(unit => {
          const style = { top: rackRowIndex(unit, 1, rack.totalUnits, rack.descendingUnits) * UNIT_HEIGHT_PX, height: UNIT_HEIGHT_PX, borderBottomColor: colorBorderDividerDefault, color: colorTextBodySecondary };
          return canEdit
            ? <button key={`free-${unit}`} type="button" className={styles.slot} style={style} aria-label={freeLabel(unit)} onClick={() => onSelectFree(unit)} />
            : <div key={`free-${unit}`} className={`${styles.slot} ${styles.slotStatic}`} style={style} />;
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
              style={{
                top: rackRowIndex(unit.startUnit, unit.heightUnits, rack.totalUnits, rack.descendingUnits) * UNIT_HEIGHT_PX,
                height: unit.heightUnits * UNIT_HEIGHT_PX,
                background: passive ? colorBackgroundControlDisabled : colorBackgroundContainerContent,
                color: colorTextBodyDefault,
                borderColor: selected ? colorBorderItemFocused : colorBorderControlDefault,
                borderLeftColor: selected ? colorBorderItemFocused : passive ? colorBorderControlDefault : accent,
                outline: selected ? `2px solid ${colorBorderItemFocused}` : "none",
                opacity: unit.face === "both" || unit.kind !== "blank" ? 1 : 0.7,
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
