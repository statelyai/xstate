const UNITS: Record<string, number> = {
  h: 36e5,
  m: 6e4,
  s: 1e3,
  ms: 1
};
const ISO_MULTS = [6048e5, 864e5, 36e5, 6e4, 1e3];

/**
 * Milliseconds for a decimal `value` of a unit that lasts `unit` milliseconds.
 * The digits are scaled as an exact integer and read back as a number once, so
 * that the conversion rounds only at the end: `1.001` seconds is 1001 ms and
 * not 1000.9999999999999, and equivalent spellings such as `PT0.263H` and
 * `PT0.2630000000000000H` agree.
 */
function toMilliseconds(value: string, unit: number): number {
  const [whole, fraction = ''] = value.split('.');
  let end = fraction.length;
  while (end > 0 && fraction[end - 1] === '0') {
    end--;
  }
  const digits = fraction.slice(0, end);
  if (!digits) {
    return Number(whole) * unit;
  }
  return Number(`${BigInt(whole + digits) * BigInt(unit)}e-${digits.length}`);
}

function parseShorthandDuration(duration: string): number | undefined {
  const re = /([0-9]+(?:\.[0-9]+)?|\.[0-9]+)(ms|h|m|s)/y;
  let prev = Infinity;
  let ms = 0;
  while (re.lastIndex < duration.length) {
    const m = re.exec(duration);
    if (!m) return;
    const mult = UNITS[m[2]];
    if (
      !mult ||
      mult >= prev ||
      (m[1].includes('.') && re.lastIndex < duration.length)
    ) {
      return;
    }
    ms += toMilliseconds(m[1], mult);
    prev = mult;
  }
  return prev < Infinity && Number.isFinite(ms) ? ms : undefined;
}

export function parseDurationToMilliseconds(
  duration: string,
  allowShorthand = true
): number | undefined {
  const s = duration.trim();
  const msMatch = /^(\d+)ms$/i.exec(s);
  if (msMatch) {
    const ms = parseInt(msMatch[1], 10);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const secMatch = /^(\d*)(\.?)(\d*)s$/i.exec(s);
  if (secMatch && (secMatch[1] || secMatch[3])) {
    const ms =
      (secMatch[1] ? parseInt(secMatch[1], 10) : 0) * 1e3 +
      (secMatch[2] && secMatch[3]
        ? parseInt(secMatch[3].padEnd(3, '0').slice(0, 3), 10)
        : 0);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const iso =
    /^P(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/i.exec(
      s
    );
  if (!iso) {
    return allowShorthand ? parseShorthandDuration(duration) : undefined;
  }
  let total = 0;
  let any = false;
  for (let i = 0; i < 5; i++) {
    if (iso[i + 1]) {
      any = true;
      total += toMilliseconds(iso[i + 1].replace(',', '.'), ISO_MULTS[i]);
    }
  }
  return any ? total : undefined;
}

/**
 * Converts a delay (milliseconds, shorthand or an ISO 8601 duration) to
 * milliseconds. Exported for `@xstate/scxml`; not part of the stable API.
 *
 * @experimental
 */
export function parseDelayToMilliseconds(
  delay: string | number | undefined,
  allowShorthand = true
): number | undefined {
  return typeof delay === 'string'
    ? parseDurationToMilliseconds(delay, allowShorthand)
    : delay;
}
