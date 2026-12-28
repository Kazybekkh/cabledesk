import type { Conductor, Insulation, IntakeResult, Installation, LengthUnit, Phases, RfqLine } from "./types";
import { applyLengthConversion } from "./units";

function num(match: RegExpMatchArray | null, index = 1): number | null {
  if (!match?.[index]) return null;
  const value = Number(match[index]);
  return Number.isFinite(value) ? value : null;
}

function detectConductor(text: string): Conductor | null {
  if (/\balumin(?:ium|um)\b/i.test(text)) return "aluminium";
  if (/\bcopper\b/i.test(text)) return "copper";
  return null;
}

function detectInsulation(text: string): Insulation | null {
  if (/\blszh\b|\blow smoke\b/i.test(text)) return "LSZH";
  if (/\bxlpe\b/i.test(text)) return "XLPE";
  if (/\bpvc\b/i.test(text)) return "PVC";
  return null;
}

function detectInstallation(text: string): Installation | null {
  if (/\btray\b/i.test(text)) return "tray";
  if (/\bduct\b|\bin conduit\b/i.test(text)) return "duct";
  if (/\bclipped\b/i.test(text)) return "clipped";
  return null;
}

/**
 * Deterministic extractor used by the test provider and as a last-resort
 * fallback when a model cannot produce schema-valid intake JSON.
 */
export function splitRfqLines(text: string): string[] {
  const marked = text.split(/(?:^|\n)\s*(?:line\s*\d+\s*[:.)-]|item\s*\d+\s*[:.)-])/i).map((part) => part.trim()).filter(Boolean);
  if (marked.length > 1) return marked.slice(0, 8);
  const bullets = text.split(/\n+/).map((part) => part.trim()).filter((part) => /\d+\s*cores?\b/i.test(part) && /(\d+(?:\.\d+)?)\s*(?:m|metres|meters)\b/i.test(part));
  if (bullets.length > 1) return bullets.slice(0, 8);
  return [text];
}

function extractOneLine(text: string): RfqLine {
  const cores = num(text.match(/(\d+)\s*cores?\b/i));
  const size = num(text.match(/(\d+(?:\.\d+)?)\s*(?:mm2|mm²|sq\.?\s*mm)/i));
  const km = num(text.match(/(\d+(?:\.\d+)?)\s*(?:km|kilometres|kilometers)\b/i));
  const feet = num(text.match(/(\d+(?:\.\d+)?)\s*(?:ft|feet|foot)\b/i));
  const metres = num(text.match(/(\d+(?:\.\d+)?)\s*(?:m|metres|meters)\b/i));
  const statedLength = km ?? feet ?? metres;
  const lengthUnit: LengthUnit | null = km != null ? "km" : feet != null ? "ft" : metres != null ? "m" : null;
  const voltage = num(text.match(/(\d+(?:\.\d+)?)\s*v(?:olts?)?\b/i));
  const loadA = num(text.match(/(\d+(?:\.\d+)?)\s*a(?:mps?)?\b/i));
  const loadKw = num(text.match(/(\d+(?:\.\d+)?)\s*kw\b/i));
  const pf = num(text.match(/power factor\s*(\d+(?:\.\d+)?)/i));
  const ambient = num(text.match(/ambient\s*(\d+(?:\.\d+)?)/i));
  const drop = num(text.match(/(?:volt(?:age)? drop|drop)[^\d%]{0,24}(\d+(?:\.\d+)?)\s*(?:percent|%)/i));
  const phases: Phases | null = /three[\s-]*phase|3[\s-]*phase|3ph/i.test(text)
    ? 3
    : /single[\s-]*phase|1[\s-]*phase|1ph/i.test(text)
      ? 1
      : null;
  const armoured = /\bunarmou?red\b/i.test(text) ? false : /\barmou?red\b|\bswa\b/i.test(text) ? true : null;
  return applyLengthConversion({
    description: text.slice(0, 180),
    cores,
    crossSectionMm2: size,
    statedLength,
    lengthUnit,
    lengthM: null,
    voltageV: voltage,
    phases,
    loadKw,
    loadA,
    powerFactor: pf,
    conductor: detectConductor(text),
    insulation: detectInsulation(text),
    armoured,
    installation: detectInstallation(text),
    ambientC: ambient,
    maxVoltDropPct: drop,
  });
}

export function extractIntakeDeterministic(text: string): IntakeResult {
  const segments = splitRfqLines(text).filter((segment, index, all) => {
    if (all.length === 1) return true;
    return /\d+\s*cores?\b/i.test(segment) || /(\d+(?:\.\d+)?)\s*(?:m|metres|meters)\b/i.test(segment);
  });
  const shared = extractOneLine(text);
  const lines = (segments.length ? segments : [text]).map((segment) => {
    const line = extractOneLine(segment);
    return {
      ...line,
      voltageV: line.voltageV ?? shared.voltageV,
      phases: line.phases ?? shared.phases,
      conductor: line.conductor ?? shared.conductor,
      insulation: line.insulation ?? shared.insulation,
      installation: line.installation ?? shared.installation,
      ambientC: line.ambientC ?? shared.ambientC,
      maxVoltDropPct: line.maxVoltDropPct ?? shared.maxVoltDropPct,
    };
  });
  const contact = text.match(/this is ([A-Z][a-z]+ [A-Z][a-z]+) at /)?.[1]?.trim()
    ?? text.match(/\b([A-Z][a-z]+ [A-Z][a-z]+) at [A-Z]/)?.[1]?.trim()
    ?? null;
  const customer = text.match(/customer:\s*([^.]+)/i)?.[1]?.trim()
    ?? text.match(/this is [A-Z][a-z]+ [A-Z][a-z]+ at ([^.]+)/)?.[1]?.trim()
    ?? text.match(/[A-Z][a-z]+ [A-Z][a-z]+ at ([^.]+?)(?: here|\.|$)/)?.[1]?.trim()
    ?? text.match(/buyer is ([^.]+)/i)?.[1]?.trim()
    ?? null;
  const projectRef = text.match(/\b(?:ref|project)\s+([A-Z]{1,5}-?\d+[A-Z0-9-]*)/i)?.[1] ?? null;

  const ambiguities: string[] = [];
  lines.forEach((line, index) => {
    if (line.lengthM == null) ambiguities.push(`Line ${index + 1} is missing length.`);
    if (line.cores == null) ambiguities.push(`Line ${index + 1} is missing core count.`);
    if (line.loadA == null && line.loadKw == null) ambiguities.push(`Line ${index + 1} is missing load.`);
  });

  return {
    customerName: customer,
    contactName: contact,
    projectRef,
    lines,
    notes: null,
    ambiguities,
    injectionSuspected: false,
  };
}
