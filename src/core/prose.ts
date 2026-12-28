export interface AllowedFigure {
  value: number;
  units: string[];
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.051 || Math.abs(a - b) / Math.max(Math.abs(b), 1) <= 0.002;
}

function unitKey(unit: string): string {
  const raw = unit.toLowerCase().replace("£", "gbp");
  if (/^(mm2|mm²|sq\.?\s*mm)$/.test(raw)) return "mm2";
  if (/^(m|metre|metres|meter|meters)$/.test(raw)) return "m";
  if (/^(gbp|pound|pounds)$/.test(raw)) return "gbp";
  if (/^(gbp\/m|gbp per m|gbp per metre)$/.test(raw)) return "gbp/m";
  if (/^(a|amp|amps|ampere|amperes)$/.test(raw)) return "a";
  if (/^(v|volt|volts)$/.test(raw)) return "v";
  if (/^(%|percent)$/.test(raw)) return "%";
  if (/^(day|days)$/.test(raw)) return "days";
  if (/^(kw)$/.test(raw)) return "kw";
  return raw;
}

export function proseProblems(text: string, allowed: AllowedFigure[]): string[] {
  const problems: string[] = [];
  if (/\bsquare\s+met(?:er|re)s?\b/i.test(text)) {
    problems.push("Cable size must use mm2, not square metres.");
  }
  const pattern = /(\d+(?:\.\d+)?)\s*(mm2|mm²|sq\.?\s*mm|gbp\/m|gbp per metre|gbp per m|gbp|£|%|percent|days?|amps?|amperes?|volts?|metres?|meters?|kw|a|v|m)\b/gi;
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[1]);
    const unit = unitKey(match[2] ?? "");
    const ok = allowed.some((figure) => nearlyEqual(figure.value, value) && figure.units.includes(unit));
    if (!ok) problems.push(`${match[0]} does not match an audited figure.`);
  }
  return problems;
}

export function commercialTemplate(input: {
  lines: Array<{ lengthM: number; sizeMm2: number; sku: string }>;
  totalGbp: number;
  leadTimeDays: number;
}): string {
  const items = input.lines.map((line) => `${line.lengthM} m of ${line.sizeMm2} mm2 ${line.sku}`).join("; ");
  return `Harbour & Vale Cable Works is pleased to quote ${items}. The total is ${input.totalGbp.toFixed(2)} GBP. Lead time is ${input.leadTimeDays} days.`;
}

export function engineeringTemplate(input: {
  conductor: string;
  sizeMm2: number;
  unitPriceGbp: number;
  ampacityA: number;
  voltDropPct: number;
}): string {
  return `Selected ${input.conductor} ${input.sizeMm2} mm2. Unit price ${input.unitPriceGbp.toFixed(2)} GBP/m. Ampacity ${input.ampacityA} A. Voltage drop ${input.voltDropPct}%.`;
}
