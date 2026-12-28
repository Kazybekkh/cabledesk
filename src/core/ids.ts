export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function stableKey(parts: unknown[]): string {
  return JSON.stringify(parts);
}
