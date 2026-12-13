/**
 * Turn a pre-flight verification result into the reason a compile must
 * stop. `null` means the circuit is clean (or there was nothing to solve),
 * which is the only case that reaches the compiler.
 */

import type { VerificationResult } from '../../simulation/verify/circuitVerifier';

export function electricalCompileError(
  result: VerificationResult | null,
): string | null {
  if (!result || result.errors.length === 0) return null;
  const count = result.errors.length;
  const findings = result.errors
    .slice(0, 4)
    .map((error) => error.message)
    .join(' ');
  return `Compile refused: ${count} electrical error${
    count === 1 ? '' : 's'
  }. ${findings} Call verify_circuit for the full report.`;
}
