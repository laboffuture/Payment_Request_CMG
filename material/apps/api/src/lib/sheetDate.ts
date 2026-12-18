/*
 * Dates in the Excel and CSV downloads read day-month-year (18-12-2026), not the
 * year-month-day the data is kept in. A value that is exactly a date ("2026-12-18") or a
 * date and time ("2026-12-18T10:23:07.633Z") is turned round as it is written; anything
 * else is left alone. A time stamped with a zone (Z or +hh:mm) is shown in India time.
 */

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const IST_MINUTES = 330;

interface Parts {
  y: number;
  m: number;
  d: number;
  /** minutes past midnight; null for a date with no time */
  minutes: number | null;
}

function partsOf(value: unknown): Parts | null {
  if (typeof value !== 'string') return null;
  const m = ISO.exec(value.trim());
  if (!m) return null;
  let [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  if (m[4] === undefined) return { y, m: mo, d, minutes: null };
  let minutes = Number(m[4]) * 60 + Number(m[5]);
  if (m[6]) {
    const at = Date.parse(value.trim());
    if (Number.isNaN(at)) return null;
    const ist = new Date(at + IST_MINUTES * 60000);
    [y, mo, d] = [ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate()];
    minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  }
  return { y, m: mo, d, minutes };
}

const two = (n: number) => String(n).padStart(2, '0');

/** "18-12-2026" or "18-12-2026 15:53"; null when the value is not an ISO date. */
export function sheetDateText(value: unknown): string | null {
  const p = partsOf(value);
  if (!p) return null;
  const day = `${two(p.d)}-${two(p.m)}-${p.y}`;
  return p.minutes === null ? day : `${day} ${two(Math.floor(p.minutes / 60))}:${two(p.minutes % 60)}`;
}

/** The value as an Excel date number, and whether it carries a time; null when not a date. */
export function sheetDateSerial(value: unknown): { serial: number; time: boolean } | null {
  const p = partsOf(value);
  if (!p) return null;
  const days = Date.UTC(p.y, p.m - 1, p.d) / 864e5 + 25569;
  return p.minutes === null
    ? { serial: days, time: false }
    : { serial: days + p.minutes / 1440, time: true };
}
