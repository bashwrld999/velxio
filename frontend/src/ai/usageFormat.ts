/** Display helpers for the token counter. */

function clean(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** `999`, `1.2k`, `12.3k`, `1.2M`. */
export function formatTokens(value: number): string {
  const n = clean(value);
  if (n < 1_000) return String(Math.round(n));
  if (n < 1_000_000) {
    const scaled = n / 1_000;
    const shown = scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
    return `${shown}k`;
  }
  const scaled = n / 1_000_000;
  const shown =
    scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10;
  return `${shown}M`;
}

/** `<$0.01` rather than `$0.00` for a sliver of a cent. */
export function formatUsd(value: number): string {
  const n = clean(value);
  if (n > 0 && n < 0.01) return '<$0.01';
  return `$${n.toFixed(2)}`;
}

/** Estimated list-price cost of a usage count; null when either price is unknown. */
export function estimateCost(
  usage: { prompt: number; completion: number },
  inputPrice: number | null,
  outputPrice: number | null,
): number | null {
  if (inputPrice === null || outputPrice === null) return null;
  return (clean(usage.prompt) / 1_000_000) * inputPrice +
    (clean(usage.completion) / 1_000_000) * outputPrice;
}

/** What fraction of the model's window the last request used, 0..1. */
export function contextFill(
  lastPrompt: number,
  context: number | null,
): number | null {
  if (context === null || context <= 0) return null;
  return Math.min(1, Math.max(0, clean(lastPrompt) / context));
}

/** A 0..1 fraction as a percentage; a real sliver reads `<1%`, not `0%`. */
export function formatPercent(fraction: number): string {
  const value = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  const percent = value * 100;
  if (percent > 0 && percent < 1) return '<1%';
  return `${Math.round(percent)}%`;
}
