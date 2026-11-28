export interface ResolvedRate {
  /** Dollars per hour, including the org loaded multiplier. */
  hourlyRate: number;
  /** True when the person has no band and was priced at the median band rate. */
  estimated: boolean;
}

export function medianRate(bandRates: number[]): number {
  if (bandRates.length === 0) return 0;
  const sorted = [...bandRates].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The one pricing rule: band rate when assigned, median of all band rates when not
 * (flagged estimated so a new hire never silently costs zero), times the loaded multiplier.
 */
export function rateFor(bandRate: number | null, allBandRates: number[], loadedMultiplier: number): ResolvedRate {
  const base = bandRate ?? medianRate(allBandRates);
  return { hourlyRate: roundCents(base * loadedMultiplier), estimated: bandRate === null };
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}
