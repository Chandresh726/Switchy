export const STABLE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;
export const RUNTIME_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.([1-9]\d*))?$/u;

export function compareVersions(left: string, right: string): number {
  const a = RUNTIME_VERSION_PATTERN.exec(left);
  const b = RUNTIME_VERSION_PATTERN.exec(right);
  if (!a || !b) throw new Error("Invalid Switchy runtime version");

  for (let index = 1; index <= 3; index++) {
    const difference = BigInt(a[index]!) - BigInt(b[index]!);
    if (difference < 0) return -1;
    if (difference > 0) return 1;
  }

  if (a[4] === b[4]) return 0;
  if (a[4] === undefined || b[4] === undefined) return a[4] === undefined ? 1 : -1;
  return BigInt(a[4]) > BigInt(b[4]) ? 1 : -1;
}
