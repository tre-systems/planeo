// Constant-time string comparison for bearer write tokens. Compares UTF-8
// bytes across the maximum length and folds length mismatch into the bit
// accumulator so neither content nor length leaks via short-circuiting.
const encoder = new TextEncoder();

export const tokensEqual = (
  provided: string | undefined,
  expected: string,
): boolean => {
  if (provided === undefined) return false;
  const a = encoder.encode(provided);
  const b = encoder.encode(expected);
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
};
