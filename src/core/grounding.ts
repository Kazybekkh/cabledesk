const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.051;
}

function parseNumberWords(phrase: string): number | null {
  const tokens = phrase.toLowerCase().replace(/-/g, " ").split(/\s+/).filter((token) => token && token !== "and");
  if (tokens.length === 0) return null;
  let total = 0;
  let current = 0;
  let saw = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (token === "point" && saw) {
      const next = tokens[i + 1] ?? "";
      const digit = ONES[next];
      if (digit == null || digit > 9) return null;
      current += digit / 10;
      i += 1;
      continue;
    }
    if (ONES[token] != null) {
      current += ONES[token] ?? 0;
      saw = true;
      continue;
    }
    if (TENS[token] != null) {
      current += TENS[token] ?? 0;
      saw = true;
      continue;
    }
    if (token === "hundred") {
      current = (current || 1) * 100;
      saw = true;
      continue;
    }
    if (token === "thousand") {
      total += (current || 1) * 1000;
      current = 0;
      saw = true;
      continue;
    }
    return null;
  }
  return saw ? total + current : null;
}

function collectSpokenNumbers(text: string): number[] {
  const values: number[] = [];
  const pattern = /\b(?:(?:sixteen|seventeen|eighteen|nineteen|thirteen|fourteen|fifteen|seventy|eighty|ninety|hundred|thousand|twenty|thirty|forty|fifty|sixty|eleven|twelve|three|seven|eight|four|five|nine|zero|one|two|six|ten|and|point)[\s-]*){1,8}\b/gi;
  for (const match of text.matchAll(pattern)) {
    const parsed = parseNumberWords(match[0] ?? "");
    if (parsed != null) values.push(parsed);
  }
  return values;
}

function collectDigitNumbers(text: string): number[] {
  return [...text.matchAll(/\d+(?:\.\d+)?/g)].map((match) => Number(match[0])).filter((value) => Number.isFinite(value));
}

export function sourceNumbers(text: string): number[] {
  return [...collectDigitNumbers(text), ...collectSpokenNumbers(text)];
}

export function groundedLengthM(text: string, lengthM: number): boolean {
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(?:m|metres?|meters?)\b/gi)) {
    if (nearlyEqual(Number(match[1]), lengthM)) return true;
  }
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(?:km|kilometres?|kilometers?)\b/gi)) {
    if (nearlyEqual(Number(match[1]) * 1000, lengthM)) return true;
  }
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(?:ft|feet|foot)\b/gi)) {
    if (nearlyEqual(Number(match[1]) * 0.3048, lengthM)) return true;
  }
  const spoken = [...text.matchAll(/\b((?:sixteen|seventeen|eighteen|nineteen|thirteen|fourteen|fifteen|seventy|eighty|ninety|hundred|thousand|twenty|thirty|forty|fifty|sixty|eleven|twelve|three|seven|eight|four|five|nine|zero|one|two|six|ten|and|point|[\s-])+)\s*(m|metres?|meters?|km|kilometres?|kilometers?|ft|feet|foot)\b/gi)];
  for (const match of spoken) {
    const value = parseNumberWords(match[1] ?? "");
    const unit = (match[2] ?? "").toLowerCase();
    if (value == null) continue;
    const metres = unit.startsWith("k") ? value * 1000 : /^(ft|feet|foot)/.test(unit) ? value * 0.3048 : value;
    if (nearlyEqual(metres, lengthM)) return true;
  }
  return false;
}

export function groundedCores(text: string, cores: number): boolean {
  if (sourceNumbers(text).some((value) => nearlyEqual(value, cores)) && /core|x|×/i.test(text)) return true;
  const pair = text.match(/\b(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
  return pair != null && Number(pair[1]) === cores;
}

export function groundedSize(text: string, sizeMm2: number): boolean {
  if (sourceNumbers(text).some((value) => nearlyEqual(value, sizeMm2))) return true;
  const pair = text.match(/\b(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)/i);
  return pair != null && nearlyEqual(Number(pair[2]), sizeMm2);
}

export function groundedPlain(text: string, value: number): boolean {
  return sourceNumbers(text).some((candidate) => nearlyEqual(candidate, value));
}
