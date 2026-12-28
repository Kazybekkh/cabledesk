/**
 * Simplified demonstration tables for CableDesk.
 *
 * These figures are teaching approximations for a hackathon prototype.
 * They are not a substitute for IEC, BS, or manufacturer certified tables,
 * and they must not be used for real installation design.
 *
 * Sources approximated:
 * - Conductor sizes and resistance practice: IEC 60228
 * - Current-carrying capacity method: IEC 60364-5-52 and BS 7671 Appendix 4
 * - Voltage drop practice: BS 7671 Appendix 4 (resistive approximation)
 * - XLPE and PVC temperature ratings: IEC 60502-1
 */

export const STANDARDS_NOTE =
  "Engineering tables in CableDesk are simplified demo approximations of IEC 60228, IEC 60364-5-52, BS 7671 Appendix 4, and IEC 60502-1. They are not certified design data.";

export const STANDARD_SIZES_MM2 = [
  1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240,
] as const;

/** Copper DC resistance at 20 C, ohm/km, IEC 60228 class 2 approximate maxima rounded for the demo. */
export const COPPER_RESISTANCE_OHM_PER_KM: Record<number, number> = {
  1.5: 12.1,
  2.5: 7.41,
  4: 4.61,
  6: 3.08,
  10: 1.83,
  16: 1.15,
  25: 0.727,
  35: 0.524,
  50: 0.387,
  70: 0.268,
  95: 0.193,
  120: 0.153,
  150: 0.124,
  185: 0.0991,
  240: 0.0754,
};

/** Aluminium resistance demo approximation, about 1.64 times copper. */
export const ALUMINIUM_FACTOR = 1.64;

/**
 * Demo ampacity, amperes, copper XLPE 90 C, three loaded cores, clipped direct.
 * Approximates the shape of IEC 60364-5-52 / BS 7671 tables. Not a copy of those tables.
 */
export const AMPACITY_CU_XLPE_CLIPPED: Record<number, number> = {
  1.5: 22,
  2.5: 30,
  4: 40,
  6: 51,
  10: 70,
  16: 94,
  25: 119,
  35: 148,
  50: 180,
  70: 232,
  95: 282,
  120: 328,
  150: 379,
  185: 434,
  240: 514,
};

export const PVC_FACTOR = 0.84;
export const LSZH_FACTOR = 0.9;
export const ALUMINIUM_AMPACITY_FACTOR = 0.78;
export const TRAY_FACTOR = 0.95;
export const DUCT_FACTOR = 0.8;
export const ARMOUR_FACTOR = 0.97;

export function ambientFactor(insulation: "PVC" | "XLPE" | "LSZH", ambientC: number): number {
  const base = insulation === "PVC" ? 30 : 30;
  const rating = insulation === "PVC" ? 70 : 90;
  if (ambientC <= base) return 1;
  if (ambientC >= rating) return 0.1;
  const factor = Math.sqrt((rating - ambientC) / (rating - base));
  return Math.max(0.1, Math.min(1, factor));
}

export function nextStandardSize(minMm2: number): number | null {
  for (const size of STANDARD_SIZES_MM2) {
    if (size + 1e-9 >= minMm2) return size;
  }
  return null;
}

export function isStandardSize(size: number): boolean {
  return STANDARD_SIZES_MM2.some((item) => Math.abs(item - size) < 1e-9);
}
