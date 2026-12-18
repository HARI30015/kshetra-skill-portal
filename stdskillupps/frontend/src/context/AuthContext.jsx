import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import { getMyProfile, createProfile, deleteMyIncompleteProfile, getHealth } from '../api';
import { readCache, writeCache, clearAllCache, PROFILE_CACHE_TTL_MS } from '../cache';

const AuthContext = createContext(null);

// Last-known profile cache (owner's rule, 2026-10-23): the dashboard
// must show the profile instantly instead of waiting on a cold server.
// Keyed by user id, so one user's cache never renders for another, and
// kept for a week so returning after days still paints instantly; the
// background fetch refreshes it on every visit.
function readCachedProfile(userId) {
  const cached = readCache(userId, 'profile', PROFILE_CACHE_TTL_MS);
  if (cached) return cached;
  // One-time migration from the pre-2026-12 cache key/shape.
  try {
    const raw = localStorage.getItem('stdskillupps_profile_cache');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.userId === userId && parsed.profile ? parsed.profile : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(userId, profile) {
  writeCache(userId, 'profile', profile);
}

function clearCachedProfile() {
  // Clears the profile and every dashboard-data cache entry too.
  clearAllCache();
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(false);

  const profileRef = useRef(null);
  const userIdRef = useRef(null);
  const applyProfile = useCallback((p) => {
    profileRef.current = p;
    setProfile(p);
  }, []);

  // Remove half-done profile data after a broken sign-in. The backend
  // only deletes a profile that was never onboarded and has no
  // user-entered fields, so completed profiles are always safe.
  // Best-effort: if the backend is unreachable there is nothing to clean.
  const cleanupIncomplete = useCallback(async () => {
    try {
      await deleteMyIncompleteProfile();
    } catch {
      // ignore — cleanup is best-effort
    }
  }, []);

  // getSession() and onAuthStateChange(INITIAL_SESSION) both fire on
  // load; without this guard the profile was fetched twice in parallel.
  const fetchInFlightRef = useRef(null);
  const fetchProfile = useCallback(async () => {
    if (fetchInFlightRef.current) return fetchInFlightRef.current;
    const run = (async () => {
    setProfileLoading(true);
    try {
      // The backend (free tier) sleeps when idle and can take 30-60s to
      // wake. Retry network / 5xx failures a few times so a cold start
      // doesn't surface as "Couldn't load your profile" — the first
      // attempt wakes the server, a later one succeeds.
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      let fetched = null;
      let err = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          fetched = await getMyProfile();
          err = null;
          break;
        } catch (e) {
          err = e;
          const status = e?.response?.status;
          // 404 = no profile row yet (handled below). 401/403 = an auth
          // problem retrying can't fix. Anything else (network error,
          // 502/503/504 while the server wakes) is worth another try.
          // While the server wakes it fails FAST (502s), so keep
          // retrying for a good while — 6 attempts, 8s apart — instead
          // of giving up before the server is even up.
          if (status === 404 || status === 401 || status === 403) break;
          if (attempt < 5) await sleep(8000);
        }
      }
      if (fetched) {
        applyProfile(fetched);
        writeCachedProfile(userIdRef.current, fetched);
        return fetched;
      }
      if (err?.response?.status === 404) {
        // New user with no profile row yet — create one from their signup
        // metadata so protected routes don't hang on "Loading your profile…".
        try {
          const {
            data: { user },
          } = await supabase.auth.getUser();
          const meta = user?.user_metadata || {};
          const p = await createProfile({
            full_name: meta.full_name || user?.email?.split('@')[0] || 'Student',
            role: 'student',
          });
          applyProfile(p);
          writeCachedProfile(userIdRef.current, p);
          return p;
        } catch (createErr) {
          // eslint-disable-next-line no-console
          console.error('Failed to create profile:', createErr?.message);
        }
      } else {
        // eslint-disable-next-line no-console
        console.error('Failed to fetch profile:', err?.message);
      }
      // Load failed (e.g. the server is still waking up): leave the
      // session untouched — ProtectedRoute keeps waiting/retrying.
      // Never sign the user out or delete data from here: a slow or
      // briefly unreachable server must not destroy a valid sign-in.
      // (Signing out here is what surfaced "Auth session missing"
      // during sign-in.) Half-done data cleanup happens on logout.
      // If a profile is already on screen (e.g. the cached one), keep
      // showing it - a slow server must not blank a dashboard that
      // already rendered. Only clear when there is nothing to show.
      if (!profileRef.current) {
        setProfile(null);
      }
      return profileRef.current;
    } finally {
      setProfileLoading(false);
    }
    })();
    fetchInFlightRef.current = run;
    try {
      return await run;
    } finally {
      if (fetchInFlightRef.current === run) fetchInFlightRef.current = null;
    }
  }, [cleanupIncomplete, applyProfile]);

  // Ensure a profile row exists for a freshly-signed-up user, then load it.
  const ensureProfile = useCallback(
    async (fallbackName) => {
      const existing = await fetchProfile();
      if (existing) return existing;
      try {
        const p = await createProfile({ full_name: fallbackName, role: 'student' });
        applyProfile(p);
        writeCachedProfile(userIdRef.current, p);
        return p;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error('Failed to create profile:', err?.message);
        return null;
      }
    },
    [fetchProfile]
  );

  const refreshProfile = useCallback(async () => fetchProfile(), [fetchProfile]);

  const logout = useCallback(async () => {
    // Signing out mid-setup abandons a half-done profile — delete it so
    // the next sign-in starts new. Completed profiles are kept (the
    // backend guard decides), so this is safe for finished accounts.
    await cleanupIncomplete();
    await supabase.auth.signOut();
    clearCachedProfile();
    userIdRef.current = null;
    applyProfile(null);
    setSession(null);
  }, [cleanupIncomplete, applyProfile]);

  useEffect(() => {
    let mounted = true;
    // Wake the backend the moment the app opens. It sleeps when idle
    // and needs 30-60s to start; firing this now means it's awake by
    // the time the user sends a sign-up code, sets a password, and the
    // app creates/loads their profile — instead of every one of those
    // steps waiting on a cold server. Fire-and-forget.
    getHealth().catch(() => {});
    supabase.auth.getSession().then(({ data: { session: s } }) => {
      if (!mounted) return;
      // Instant paint (2026-12-11): the stored session + cached profile
      // render immediately instead of waiting on a server round-trip
      // first. Validation still happens, in the background below.
      setSession(s);
      if (s) {
        userIdRef.current = s.user?.id || null;
        const cached = readCachedProfile(userIdRef.current);
        if (cached && !profileRef.current) applyProfile(cached);
        fetchProfile();
        // Zombie-session guard (owner report, 2026-10-23: "after
        // creating pass the dashboard not working"): getSession()
        // trusts whatever is stored locally, so a session left over
        // from an account that no longer exists passes as "signed in"
        // while every profile call fails. Validate against the server
        // once in the background; if the server rejects the user
        // itself, clear everything and start clean. Transient network
        // failures do NOT clear the session.
        const validatingUserId = userIdRef.current;
        supabase.auth
          .getUser()
          .then(async ({ data: { user }, error }) => {
            const rejected =
              !user ||
              (error && (error.status === 401 || error.status === 403 || /not found/i.test(error.message || '')));
            if (!rejected || !mounted) return;
            // Only clear if this is still the active session.
            if (userIdRef.current !== validatingUserId) return;
            await supabase.auth.signOut();
            clearCachedProfile();
            if (!mounted) return;
            userIdRef.current = null;
            applyProfile(null);
            setSession(null);
          })
          .catch(() => {
            // validation unreachable - keep the session and proceed
          });
      }
      // The session is known - end the session loader now instead of
      // waiting on the profile fetch (which can take a minute on a
      // cold server). The profile resolves separately.
      setLoading(false);
    }).catch(() => {
      // getSession() rejected: never leave "Checking your session…"
      // stuck forever (audit fix 2026-12-18).
      if (mounted) setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, s) => {
      if (!mounted) return;
      setSession(s);
      if (s) {
        userIdRef.current = s.user?.id || null;
        const cached = readCachedProfile(userIdRef.current);
        if (cached && !profileRef.current) applyProfile(cached);
        // Supabase docs: never await other Supabase calls inside the
        // auth-state callback — it can deadlock the client's internal
        // lock. Defer the profile fetch to the next tick (audit fix).
        setTimeout(() => {
          if (mounted) fetchProfile();
        }, 0);
      } else {
        userIdRef.current = null;
        clearCachedProfile();
        applyProfile(null);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [fetchProfile, applyProfile]);

  const value = useMemo(
    () => ({
      session,
      profile,
      role: profile?.role || null,
      loading,
      profileLoading,
      isAuthenticated: !!session,
      needsOnboarding:
        !!session && !!profile && profile.role === 'student' && !profile.onboarded,
      fetchProfile,
      ensureProfile,
      refreshProfile,
      logout,
    }),
    [session, profile, loading, profileLoading, fetchProfile, ensureProfile, refreshProfile, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
