import { describe, expect, it } from 'vitest';
import {
  contextFill,
  estimateCost,
  formatPercent,
  formatTokens,
  formatUsd,
} from '../ai/usageFormat';

describe('formatTokens', () => {
  it('formats small, thousands, and millions', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1200)).toBe('1.2k');
    expect(formatTokens(12345)).toBe('12.3k');
    expect(formatTokens(1_200_000)).toBe('1.2M');
  });

  it('never renders a fraction of a token', () => {
    expect(formatTokens(0.4)).toBe('0');
    expect(formatTokens(Number.NaN)).toBe('0');
    expect(formatTokens(-5)).toBe('0');
  });
});

describe('formatUsd', () => {
  it('shows less than a cent instead of zero', () => {
    expect(formatUsd(0.004)).toBe('<$0.01');
    expect(formatUsd(0.12)).toBe('$0.12');
    expect(formatUsd(1)).toBe('$1.00');
  });
});

describe('estimateCost', () => {
  it('needs both prices to price a conversation', () => {
    expect(estimateCost({ prompt: 1000, completion: 1000 }, null, 0.6)).toBeNull();
    expect(estimateCost({ prompt: 1000, completion: 1000 }, 0.15, null)).toBeNull();
  });

  it('prices tokens per million', () => {
    expect(
      estimateCost({ prompt: 1_000_000, completion: 1_000_000 }, 0.15, 0.6),
    ).toBeCloseTo(0.75);
    expect(estimateCost({ prompt: 500_000, completion: 0 }, 2, 4)).toBeCloseTo(1);
  });
});

describe('contextFill', () => {
  it('computes the share of the window used by the last request', () => {
    expect(contextFill(800_000, 1_000_000)).toBe(0.8);
    expect(contextFill(0, 1000)).toBe(0);
    expect(contextFill(100, null)).toBeNull();
    expect(contextFill(100, 0)).toBeNull();
  });
});

describe('formatPercent', () => {
  it('does not round a real sliver of usage down to zero', () => {
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(0.004)).toBe('<1%');
    expect(formatPercent(0.8)).toBe('80%');
  });
});
