const shorthandUnits = new Map([
  ['h', 3600000],
  ['m', 60000],
  ['s', 1000],
  ['ms', 1]
]);

function parseShorthandDuration(duration: string): number | undefined {
  const segment = /([0-9]+(?:\.[0-9]+)?|\.[0-9]+)(ms|h|m|s)/y;
  let previousUnit = Infinity;
  let milliseconds = 0;

  while (segment.lastIndex < duration.length) {
    const match = segment.exec(duration);
    if (!match) {
      return undefined;
    }

    const [, amount, unit] = match;
    const multiplier = shorthandUnits.get(unit);
    if (
      multiplier === undefined ||
      multiplier >= previousUnit ||
      (amount.includes('.') && segment.lastIndex < duration.length)
    ) {
      return undefined;
    }

    milliseconds += Number(amount) * multiplier;
    previousUnit = multiplier;
  }

  return previousUnit !== Infinity && Number.isFinite(milliseconds)
    ? milliseconds
    : undefined;
}

export function parseDurationToMilliseconds(
  duration: string,
  allowShorthand = true
): number | undefined {
  const normalizedDuration = duration.trim();

  const millisecondsMatch = normalizedDuration.match(/^(\d+)ms$/i);
  if (millisecondsMatch) {
    const milliseconds = parseInt(millisecondsMatch[1], 10);
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }

  const secondsMatch = normalizedDuration.match(/^(\d*)(\.?)(\d*)s$/i);
  if (secondsMatch && (secondsMatch[1] || secondsMatch[3])) {
    const wholePart = secondsMatch[1] ? parseInt(secondsMatch[1], 10) : 0;
    const hasDecimal = !!secondsMatch[2];
    const fracPart = secondsMatch[3]
      ? parseInt(secondsMatch[3].padEnd(3, '0').slice(0, 3), 10)
      : 0;

    const milliseconds = wholePart * 1000 + (hasDecimal ? fracPart : 0);
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }

  const iso8601DurationMatch = normalizedDuration.match(
    /^P(?:(?<weeks>\d+(?:[.,]\d+)?)W)?(?:(?<days>\d+(?:[.,]\d+)?)D)?(?:T(?:(?<hours>\d+(?:[.,]\d+)?)H)?(?:(?<minutes>\d+(?:[.,]\d+)?)M)?(?:(?<seconds>\d+(?:[.,]\d+)?)S)?)?$/i
  );

  if (!iso8601DurationMatch?.groups) {
    return allowShorthand ? parseShorthandDuration(duration) : undefined;
  }

  const { weeks, days, hours, minutes, seconds } = iso8601DurationMatch.groups;
  if (!weeks && !days && !hours && !minutes && !seconds) {
    return undefined;
  }

  const toNumber = (value: string | undefined) =>
    value ? Number(value.replace(',', '.')) : 0;

  return (
    toNumber(weeks) * 7 * 24 * 60 * 60 * 1000 +
    toNumber(days) * 24 * 60 * 60 * 1000 +
    toNumber(hours) * 60 * 60 * 1000 +
    toNumber(minutes) * 60 * 1000 +
    toNumber(seconds) * 1000
  );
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
  if (delay === undefined) {
    return undefined;
  }

  if (typeof delay === 'number') {
    return delay;
  }

  return parseDurationToMilliseconds(delay, allowShorthand);
}
