import type { Conductor, Insulation } from "./types";

/** Fictional manufacturer used only for this prototype. */
export const MANUFACTURER = {
  name: "Harbour & Vale Cable Works",
  location: "Demo works, fictional",
  currency: "GBP" as const,
  highValueGbp: 5000,
  marginRate: 0.18,
  conversionPerMetreGbp: 0.42,
};

export interface CatalogItem {
  sku: string;
  family: string;
  conductor: Conductor;
  insulation: Insulation;
  armoured: boolean;
  cores: number;
  crossSectionMm2: number;
  /** Synthetic list price, GBP per metre, excluding VAT. */
  pricePerMetreGbp: number;
  copperKgPerMetre: number;
  extrusionMetresPerDay: number;
  stockMetres: number;
}

const FAMILIES: Array<{
  prefix: string;
  family: string;
  conductor: Conductor;
  insulation: Insulation;
  armoured: boolean;
  priceFactor: number;
}> = [
  { prefix: "HV-CU-PVC", family: "Copper PVC YY", conductor: "copper", insulation: "PVC", armoured: false, priceFactor: 1 },
  { prefix: "HV-CU-XLPE", family: "Copper XLPE SWA", conductor: "copper", insulation: "XLPE", armoured: true, priceFactor: 1.28 },
  { prefix: "HV-CU-LSZH", family: "Copper LSZH", conductor: "copper", insulation: "LSZH", armoured: false, priceFactor: 1.16 },
  { prefix: "HV-AL-XLPE", family: "Aluminium XLPE", conductor: "aluminium", insulation: "XLPE", armoured: false, priceFactor: 0.72 },
];

const SIZES = [1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120, 150, 185, 240];
const CORES = [2, 3, 4, 5];

function copperKg(crossSectionMm2: number, cores: number, conductor: Conductor): number {
  const density = conductor === "copper" ? 0.00896 : 0.0027;
  return Number((crossSectionMm2 * cores * density).toFixed(4));
}

function price(crossSectionMm2: number, cores: number, factor: number): number {
  const base = 0.35 + crossSectionMm2 * 0.085 * cores;
  return Number((base * factor).toFixed(2));
}

export const CATALOG: CatalogItem[] = FAMILIES.flatMap((family) =>
  SIZES.flatMap((size) =>
    CORES.filter((cores) => !(family.conductor === "aluminium" && size < 16)).map((cores) => ({
      sku: `${family.prefix}-${cores}C-${String(size).replace(".", "P")}`,
      family: family.family,
      conductor: family.conductor,
      insulation: family.insulation,
      armoured: family.armoured,
      cores,
      crossSectionMm2: size,
      pricePerMetreGbp: price(size, cores, family.priceFactor),
      copperKgPerMetre: copperKg(size, cores, family.conductor),
      extrusionMetresPerDay: size >= 95 ? 1800 : size >= 25 ? 4200 : 8000,
      stockMetres: size <= 16 && cores <= 4 ? 2500 : 400,
    })),
  ),
);

export function findCatalogItem(input: {
  conductor: Conductor;
  insulation: Insulation;
  armoured: boolean;
  cores: number;
  crossSectionMm2: number;
}): CatalogItem | undefined {
  return CATALOG.find(
    (item) =>
      item.conductor === input.conductor &&
      item.insulation === input.insulation &&
      item.armoured === input.armoured &&
      item.cores === input.cores &&
      Math.abs(item.crossSectionMm2 - input.crossSectionMm2) < 1e-9,
  );
}

export function catalogBySku(sku: string): CatalogItem | undefined {
  return CATALOG.find((item) => item.sku === sku);
}
