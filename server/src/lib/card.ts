export function normalizeCardNo(input: string): string {
  const normalized = input
    .trim()
    .replace(/[\s:\-]/g, "")
    .toUpperCase();

  if (!normalized) {
    throw new Error("card number is required");
  }

  return normalized;
}

export function isValidCardNo(input: string): boolean {
  try {
    return normalizeCardNo(input).length >= 4;
  } catch {
    return false;
  }
}
