const day = 86_400_000;
export const lifetime = {
  thumb: 90 * day,
  basic: 90 * day,
  info: day,
  sets: day,
  // This only suppresses a second weekly run. The week must also match.
  complete: 7 * day,
};

export type Stored = { key: string; expires: number; policy?: number };

export function deadline(kind: keyof typeof lifetime, now = Date.now()) {
  return { policy: 2, expires: now + lifetime[kind] };
}

// Existing records only had an expiry, not the date fetched. Recover that
// date from their original lifetime. Do not revive data expired at upgrade.
export function expiresAt(entry: Stored, upgraded: number) {
  if (entry.policy !== undefined || entry.expires <= upgraded)
    return entry.expires;
  try {
    const [, kind, , id] = JSON.parse(entry.key);
    if (kind === "thumb" || kind === "basic")
      return entry.expires - 7 * day + lifetime.thumb;
    if (kind === "sets" || kind === "info")
      return entry.expires - 600_000 + lifetime.info;
    if (kind === "weekly" && id !== "complete")
      return entry.expires - 7 * day + lifetime.sets;
  } catch {
    // Invalid keys do not qualify for an extension.
  }
  return entry.expires;
}
