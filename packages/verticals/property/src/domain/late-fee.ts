/** The configured flat late fee, never above the configured share of the rent. 0 means none. */
export function lateFeeAmount(rentMinor: number, flatMinor: number, maxBp: number): number {
  const cap = Number((BigInt(rentMinor) * BigInt(maxBp)) / 10_000n);
  return Math.max(0, Math.min(flatMinor, cap));
}
