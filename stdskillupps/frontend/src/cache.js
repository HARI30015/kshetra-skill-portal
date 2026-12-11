// Small localStorage cache for slow, stable per-user data (profile,
// dashboard cards). Owner's rule: keep the profile/data for a while even
// when not in use, so returning to the site shows it instantly while a
// background refresh brings it up to date.
//
// Safety: every entry is keyed by the owning user's id, so one account's
// cached data can never render for another. Logout clears all of it.

const PREFIX = 'stdskillupps_cache_';

// Profile is kept for a week; dashboard card data for half a day. Both
// are refreshed in the background on every visit regardless — the TTL
// only decides how old a copy may be and still paint instantly.
export const PROFILE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DASHBOARD_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

export function readCache(userId, name, ttlMs) {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(`${PREFIX}${name}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.userId !== userId || parsed.data == null) return null;
    if (ttlMs && Date.now() - (parsed.savedAt || 0) > ttlMs) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeCache(userId, name, data) {
  if (!userId || data == null) return;
  try {
    localStorage.setItem(
      `${PREFIX}${name}`,
      JSON.stringify({ userId, data, savedAt: Date.now() })
    );
  } catch {
    // storage unavailable/full — caching is best-effort
  }
}

export function clearAllCache() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(PREFIX) || k === 'stdskillupps_profile_cache')) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
  } catch {
    // ignore
  }
}
