/**
 * Zero-dependency shared primitives reused by both browser (Vite) and Node.js
 * server runtimes to prevent formula-escaping and statistical formula drift.
 */

// Neutralizes spreadsheet formula injection including leading whitespace,
// control characters, and full-width formula trigger characters.
const CSV_FORMULA_TRIGGER_RE = /^[\s\u0000-\u001F\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20\uFF5C|]/;

export function neutralizeCsvCell(value: unknown): string {
  const raw = value === undefined || value === null ? '' : String(value);
  const safe = CSV_FORMULA_TRIGGER_RE.test(raw) || /^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Extracts strictly finite numeric values from mixed inputs and counts ignored
 * entries so missing/blank cells are never coerced to 0.
 */
export function extractValidNumbers(values: unknown[]): {
  valid: number[];
  ignoredCount: number;
} {
  const valid: number[] = [];
  let ignoredCount = 0;
  for (let i = 0; i < values.length; i += 1) {
    const raw = values[i];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      valid.push(raw);
    } else if (typeof raw === 'string' && raw.trim() !== '') {
      const coerced = Number(raw);
      if (Number.isFinite(coerced)) {
        valid.push(coerced);
      } else {
        ignoredCount += 1;
      }
    } else {
      ignoredCount += 1;
    }
  }
  return { valid, ignoredCount };
}

/**
 * R-7 linear interpolation quantile (matches NumPy, Pandas, R default, Excel PERCENTILE.INC).
 */
export function computePercentileR7(sorted: number[], p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const clampedP = Math.max(0, Math.min(1, p));
  const pos = clampedP * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const weight = pos - lo;
  return sorted[lo] + weight * (sorted[hi] - sorted[lo]);
}
