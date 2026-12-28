export type LengthUnit = "m" | "km" | "ft";

export function normalizeLengthUnit(value: unknown): LengthUnit | null {
  if (typeof value !== "string") return null;
  const unit = value.trim().toLowerCase();
  if (unit === "m" || unit === "metre" || unit === "metres" || unit === "meter" || unit === "meters") return "m";
  if (unit === "km" || unit === "kilometre" || unit === "kilometres" || unit === "kilometer" || unit === "kilometers") return "km";
  if (unit === "ft" || unit === "foot" || unit === "feet") return "ft";
  return null;
}

export function lengthToMetres(statedLength: number, unit: LengthUnit): number {
  if (unit === "km") return Math.round(statedLength * 1000 * 1000) / 1000;
  if (unit === "ft") return Math.round(statedLength * 0.3048 * 1000) / 1000;
  return statedLength;
}

export function applyLengthConversion<T extends { statedLength: number | null; lengthUnit: LengthUnit | null; lengthM: number | null }>(line: T): T {
  if (line.statedLength != null && line.lengthUnit != null) {
    return { ...line, lengthM: lengthToMetres(line.statedLength, line.lengthUnit) };
  }
  return line;
}
