import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link, useNavigate } from 'react-router-dom';
import PageWrapper from '../components/PageWrapper';
import GlassCard from '../components/GlassCard';
import AnimatedInput from '../components/AnimatedInput';
import Avatar from '../components/Avatar';
import DashboardTabs from '../components/DashboardTabs';
import LiquidButton from '../components/LiquidButton';
import { supabase } from '../supabaseClient';
import {
  MilestoneRing,
  AchievementsCard,
  YearRoadmap,
  computeStreak,
} from '../components/DashboardExtras';
import { useAuth } from '../context/AuthContext';
import { readCache, writeCache, DASHBOARD_CACHE_TTL_MS } from '../cache';
import { LEETCODE_URL } from '../constants';
import CompanyPicker from '../components/CompanyPicker';
import { companyByShort, companySlug } from '../companiesData';
import {
  syncStats,
  getStats,
  generateRecommendation,
  getRecommendation,
  updateProfile,
  getMyLoginHistory,
  getMyPlatforms,
} from '../api';

/* ------------------------------------------------------------------ */
/* Static data                                                         */
/* ------------------------------------------------------------------ */

// Where the plan's problems come from, and where to build AI projects.
// CodeChef / GitHub / GeeksforGeeks — same configuration as the
// LeetCode profile: link username (real-or-fake checked), open the
// profile, live stats. Owner request 2026-12-22.
const PLATFORM_ROWS = [
  { kind: 'gh', field: 'github_username', label: 'GitHub',
    url: (u) => `https://github.com/${encodeURIComponent(u)}`,
    loginUrl: 'https://github.com/login', placeholder: 'your-github-username',
    statsText: (st) => (st?.public_repos != null ? `${st.public_repos} repos · ${st.followers ?? 0} followers` : null) },
  { kind: 'cc', field: 'codechef_username', label: 'CodeChef',
    url: (u) => `https://www.codechef.com/users/${encodeURIComponent(u)}`,
    loginUrl: 'https://www.codechef.com/login', placeholder: 'your-codechef-username',
    statsText: (st) => (st?.rating ? `Rating ${st.rating}${st.stars ? ` · ${st.stars}★` : ''}` : null) },
  { kind: 'gfg', field: 'gfg_username', label: 'GeeksforGeeks',
    url: (u) => `https://www.geeksforgeeks.org/user/${encodeURIComponent(u)}/`,
    loginUrl: 'https://www.geeksforgeeks.org/', placeholder: 'your-gfg-username',
    statsText: (st) => (st?.problems_solved != null ? `${st.problems_solved} problems solved` : null) },
];

const PRACTICE_PLATFORMS = [
  { name: 'LeetCode', url: 'https://leetcode.com/' },
  { name: 'CodeChef', url: 'https://www.codechef.com/' },
  { name: 'Codeforces', url: 'https://codeforces.com/' },
  { name: 'HackerRank', url: 'https://www.hackerrank.com/' },
  { name: 'HackerEarth', url: 'https://www.hackerearth.com/' },
  { name: 'InterviewBit', url: 'https://www.interviewbit.com/' },
  { name: 'GeeksforGeeks', url: 'https://www.geeksforgeeks.org/' },
  { name: "Striver's A2Z", url: 'https://takeuforward.org/strivers-a2z-dsa-course/strivers-a2z-dsa-course-sheet-2/' },
  { name: 'NeetCode', url: 'https://neetcode.io/roadmap' },
];

const AI_PROJECT_LINKS = [
  { name: 'Hugging Face', url: 'https://huggingface.co/' },
  { name: 'Google AI Studio', url: 'https://aistudio.google.com/' },
  { name: 'LangChain', url: 'https://www.langchain.com/' },
  { name: 'Kaggle', url: 'https://www.kaggle.com/' },
];

const FIELD_RESOURCES = {
  SWE: ['C++', 'Java', 'Python'],
  'Data Science': ['Python', 'SQL', 'R'],
  Frontend: ['JavaScript', 'TypeScript', 'CSS'],
  Backend: ['Java', 'Python', 'Go'],
  DevOps: ['Bash', 'Python', 'Go'],
  Mobile: ['Kotlin', 'Swift', 'Dart'],
};

const RESOURCE_LINKS = {
  'C++': 'https://en.cppreference.com/',
  Java: 'https://docs.oracle.com/en/java/',
  Python: 'https://docs.python.org/3/',
  SQL: 'https://www.w3schools.com/sql/',
  R: 'https://www.r-project.org/',
  JavaScript: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript',
  TypeScript: 'https://www.typescriptlang.org/docs/',
  CSS: 'https://developer.mozilla.org/en-US/docs/Web/CSS',
  Go: 'https://go.dev/doc/',
  Bash: 'https://www.gnu.org/software/bash/manual/',
  Kotlin: 'https://kotlinlang.org/docs/home.html',
  Swift: 'https://www.swift.org/documentation/',
  Dart: 'https://dart.dev/guides',
};

const YEAR_GUIDE = {
  1: {
    title: 'Year 1 · Explore and build habits',
    text: 'Learn programming basics, try one language, and start solving easy problems a few times a week.',
  },
  2: {
    title: 'Year 2 · Foundations and language choice',
    text: 'Lock in data-structure basics and choose the main language you will interview in.',
  },
  3: {
    title: 'Year 3 · Faster training',
    text: 'Raise your pace: daily practice, medium problems, projects and core CS subjects.',
  },
  4: {
    title: 'Year 4 · Intensive placement sprint',
    text: 'Sprint mode: timed mocks, hard patterns, resume polish and company-wise preparation.',
  },
};

// INTERIM (for now): the LeetCode Add action directs to LeetCode's login
// page first; the username panel still opens so the profile can be saved.
const LEETCODE_LOGIN_URL = 'https://leetcode.com/accounts/login/';

// Progress milestones (display only). LeetCode: solved-count targets.
const LC_STEPS = [1, 10, 25, 50, 100, 150, 200, 300, 500, 750, 1000];

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isNotFound = (e) => e?.response?.status === 404;
const isTransient = (e) =>
  !e?.response || [408, 429, 500, 502, 503, 504].includes(e.response.status);

const errMsg = (e, fallback) => {
  const d = e?.response?.data?.detail;
  if (typeof d === 'string' && d) return d;
  if (!e?.response) return 'Couldn’t reach the server. It may still be waking up.';
  return fallback;
};

// Turns the backend's raw LeetCode warning into something readable.
const friendlyLeetCodeWarning = (w) => {
  const t = String(w || '');
  if (/not found/i.test(t)) return 'LeetCode user not found. Check the username and try again.';
  return 'Couldn’t reach LeetCode right now. Tap Sync to try again.';
};

// Distinct calendar days (browser local time) with a login record in the last
// 7 days, from the same history shape computeStreak() accepts (an array of
// timestamps, or { logins: [...] }). Real data only — 0 when there is none.
const countLoginDaysLastWeek = (data) => {
  const list = Array.isArray(data) ? data : Array.isArray(data?.logins) ? data.logins : [];
  const days = new Set();
  list.forEach((v) => {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) days.add(`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
  });
  if (days.size === 0) return 0;
  let n = 0;
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  for (let i = 0; i < 7; i += 1) {
    if (days.has(`${cursor.getFullYear()}-${cursor.getMonth()}-${cursor.getDate()}`)) n += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return n;
};

// Retries transient failures (server waking up) for up to ~100s in total.
async function withRetry(fn, alive, onRetry) {
  const started = Date.now();
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!alive() || isNotFound(e) || !isTransient(e) || Date.now() - started > 100000) throw e;
      onRetry();
      await sleep(Math.min(3000 * (i + 1), 12000));
      if (!alive()) throw e;
    }
  }
}

// Loads one remote resource with its own status, so no card blocks another.
// With a cacheName, the last known copy (kept up to 12h, keyed by profile
// id) paints instantly on return visits while the fetch refreshes it in
// the background — a slow/waking server never blanks a card that already
// has data to show.
function useResource(key, fetcher, enabled, cacheName, cacheUserId) {
  const cachedRef = useRef(undefined);
  if (cachedRef.current === undefined) {
    cachedRef.current =
      cacheName && cacheUserId
        ? readCache(cacheUserId, cacheName, DASHBOARD_CACHE_TTL_MS)
        : null;
  }
  const [state, setState] = useState(() =>
    cachedRef.current
      ? { status: 'ready', data: cachedRef.current, error: '', waking: false }
      : { status: 'loading', data: null, error: '', waking: false }
  );
  const run = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const cacheRef = useRef({ cacheName, cacheUserId });
  cacheRef.current = { cacheName, cacheUserId };

  const load = useCallback(async () => {
    const id = ++run.current;
    const alive = () => id === run.current;
    // Keep cached data on screen during the background refresh.
    setState((s) =>
      s.data ? { ...s, error: '', waking: false } : { ...s, status: 'loading', error: '', waking: false }
    );
    try {
      const data = await withRetry(
        () => fetcherRef.current(),
        alive,
        () => alive() && setState((s) => (s.data ? s : { ...s, waking: true }))
      );
      if (cacheRef.current.cacheName && cacheRef.current.cacheUserId) {
        writeCache(cacheRef.current.cacheUserId, cacheRef.current.cacheName, data);
      }
      if (alive()) setState({ status: 'ready', data, error: '', waking: false });
    } catch (e) {
      if (!alive()) return;
      if (isNotFound(e)) setState({ status: 'empty', data: null, error: '', waking: false });
      else
        setState((s) =>
          s.data
            ? s // refresh failed; keep showing the cached copy
            : {
                status: 'error',
                data: null,
                error: errMsg(e, 'Something went wrong while loading this.'),
                waking: false,
              }
        );
    }
  }, []);

  // Profile may arrive after first render; pick up the cache then.
  useEffect(() => {
    if (!cacheName || !cacheUserId || cachedRef.current) return;
    const cached = readCache(cacheUserId, cacheName, DASHBOARD_CACHE_TTL_MS);
    if (cached) {
      cachedRef.current = cached;
      setState((s) =>
        s.data ? s : { status: 'ready', data: cached, error: '', waking: false }
      );
    }
  }, [cacheName, cacheUserId]);

  useEffect(() => {
    if (enabled) load();
    return () => {
      run.current++;
    };
  }, [enabled, key, load]);

  const setData = useCallback((data) => {
    run.current++;
    if (data && cacheRef.current.cacheName && cacheRef.current.cacheUserId) {
      writeCache(cacheRef.current.cacheUserId, cacheRef.current.cacheName, data);
    }
    setState({ status: data ? 'ready' : 'empty', data: data || null, error: '', waking: false });
  }, []);

  return { ...state, reload: load, setData };
}

/* ------------------------------------------------------------------ */
/* Small UI pieces                                                     */
/* ------------------------------------------------------------------ */

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="inline-block animate-spin rounded-full border-2 border-white/20 border-t-white"
      style={{ width: 20, height: 20 }}
    />
  );
}

function TapButton({ children, onClick, loading, variant = 'primary', type = 'button', className = '' }) {
  // Dashboard buttons render the premium LiquidButton (merged 2026-11-21).
  // The old white-pill primary style is gone by design — monochrome glass
  // with the variant as a hover glow, per the new button system.
  return (
    <LiquidButton
      type={type}
      onClick={onClick}
      loading={loading}
      variant={variant}
      size="sm"
      className={className}
    >
      {children}
    </LiquidButton>
  );
}

function CardLoading({ label, waking }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 5000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="flex flex-col items-center gap-3 text-center mt-8 py-6">
      <Spinner />
      <p className="text-sm text-zinc-300">{label}</p>
      {(slow || waking) && (
        <p className="max-w-xs text-xs text-zinc-400">
          Our free server naps when idle and can take up to a minute to wake. You can keep using the rest of the page.
        </p>
      )}
    </div>
  );
}

function CardError({ message, onRetry, busy }) {
  return (
    <div className="rounded-2xl border border-white/30 bg-white/10 p-4 text-center mt-6">
      <p className="text-sm text-zinc-200">{message}</p>
      <TapButton variant="secondary" onClick={onRetry} loading={busy} className="mt-3">
        ↻ Retry
      </TapButton>
    </div>
  );
}

function AnimatedCounter({ value }) {
  const duration = 0.9;
  const [display, setDisplay] = useState(0);
  useEffect(() => {
    let raf;
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min((now - start) / (duration * 1000), 1);
      setDisplay(Math.round((1 - Math.pow(1 - p, 3)) * (value || 0)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <span>{display.toLocaleString()}</span>;
}

function EditPanel({ onSubmit, onCancel, saving, children }) {
  return (
    <motion.form
      data-edit-panel
      onSubmit={onSubmit}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      className="mt-4 space-y-3 rounded-2xl border border-white/15 bg-white/5 p-4"
    >
      {children}
      <div className="grid grid-cols-2 gap-4 pt-2">
        <TapButton variant="secondary" onClick={onCancel} className="w-full">
          Cancel
        </TapButton>
        <TapButton type="submit" loading={saving} className="w-full">
          {saving ? 'Saving…' : 'Save'}
        </TapButton>
      </div>
    </motion.form>
  );
}

function ProfileWait({ onRetry, onLogout, loggingOut }) {
  const [slow, setSlow] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, []);
  const retry = async () => {
    setBusy(true);
    await onRetry();
    setBusy(false);
  };
  return (
    <PageWrapper className="bloom-page">
      <main className="w-full px-4 pb-16 pt-28">
        <h1 className="bloom-display text-3xl sm:text-4xl">
          Welcome back — getting your dashboard ready…
        </h1>
        <div className="mt-8 grid gap-6 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <GlassCard key={i} delay={0.05 * i}>
              <div className="animate-pulse space-y-3">
                <div className="h-5 w-1/2 rounded bg-white/15" />
                <div className="h-4 w-full rounded bg-white/10" />
                <div className="h-4 w-3/4 rounded bg-white/10" />
              </div>
            </GlassCard>
          ))}
        </div>
        <GlassCard delay={0.1} className="mt-6">
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <Spinner />
            <p className="text-sm text-zinc-300">Loading your profile…</p>
            {slow && (
              <>
                <p className="max-w-sm text-xs text-zinc-400">
                  This is taking longer than usual — our free server may be waking up. Try again, or log out and back in.
                </p>
                <div className="flex gap-3">
                  <TapButton onClick={retry} loading={busy}>
                    ↻ Retry
                  </TapButton>
                  <TapButton variant="secondary" onClick={onLogout} loading={loggingOut}>
                    Log out
                  </TapButton>
                </div>
              </>
            )}
          </div>
        </GlassCard>
      </main>
    </PageWrapper>
  );
}

/* ------------------------------------------------------------------ */
/* Plan-markdown renderer (no new dependency)                          */
/* The adaptive planner stores plan_text as light Markdown, but the    */
/* dashboard used to print it raw, so "#", "**" and "-" showed         */
/* literally. These helpers render only the markers the planner        */
/* actually emits (see backend/services/recommender.py): "# " / "## "  */
/* / "### " headings, "**bold**", "_italic_" and "- " list lines.     */
/* The raw scheduleText and the weekMatches parsing are untouched.     */
/* ------------------------------------------------------------------ */

function renderInline(text, keyPrefix) {
  const parts = String(text).split(/(\*\*[^*\n]+\*\*|_[^_\n]+_)/g);
  return parts.map((part, i) => {
    const key = `${keyPrefix}-${i}`;
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.length > 2 && part.startsWith('_') && part.endsWith('_')) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    return <span key={key}>{part}</span>;
  });
}

function renderSchedulePara(p, pi) {
  const lines = String(p).split('\n').map((l) => l.trim()).filter(Boolean);
  const blocks = [];
  let list = null;
  const flushList = () => {
    if (list) {
      blocks.push(list);
      list = null;
    }
  };
  lines.forEach((line) => {
    if (line.startsWith('### ')) {
      flushList();
      blocks.push({ kind: 'h3', text: line.slice(4) });
    } else if (line.startsWith('## ')) {
      flushList();
      blocks.push({ kind: 'h2', text: line.slice(3) });
    } else if (line.startsWith('# ')) {
      flushList();
      blocks.push({ kind: 'h1', text: line.slice(2) });
    } else if (line.startsWith('- ')) {
      if (!list) list = { kind: 'ul', items: [] };
      list.items.push(line.slice(2));
    } else {
      flushList();
      blocks.push({ kind: 'p', text: line });
    }
  });
  flushList();
  return (
    <div className="space-y-1.5">
      {blocks.map((b, bi) => {
        if (b.kind === 'h1') {
          return (
            <h2 key={bi} className="pt-1 text-lg font-bold">
              {renderInline(b.text, `p${pi}h1-${bi}`)}
            </h2>
          );
        }
        if (b.kind === 'h2') {
          return (
            <h3 key={bi} className="pt-1 text-base font-bold">
              {renderInline(b.text, `p${pi}h2-${bi}`)}
            </h3>
          );
        }
        if (b.kind === 'h3') {
          return (
            <h4 key={bi} className="pt-0.5 text-sm font-bold">
              {renderInline(b.text, `p${pi}h3-${bi}`)}
            </h4>
          );
        }
        if (b.kind === 'ul') {
          return (
            <ul key={bi} className="list-disc space-y-1 pl-5">
              {b.items.map((it, ii) => (
                <li key={ii}>{renderInline(it, `p${pi}u${bi}-${ii}`)}</li>
              ))}
            </ul>
          );
        }
        return <p key={bi}>{renderInline(b.text, `p${pi}p-${bi}`)}</p>;
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                           */
/* ------------------------------------------------------------------ */

export default function Dashboard() {
  const auth = useAuth();
  const navigate = useNavigate();
  const { profile, refreshProfile } = auth;
  const pid = profile?.id;
  const username = profile?.leetcode_username || '';

  const [toastMsg, setToastMsg] = useState('');
  const toastTimer = useRef(null);
  const toast = useCallback((msg, ms = 3500) => {
    setToastMsg(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), ms);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const refreshRef = useRef(refreshProfile);
  refreshRef.current = refreshProfile;
  const safeRefresh = useCallback(async () => {
    try {
      await refreshRef.current?.();
    } catch {
      /* keep showing the cached profile */
    }
  }, []);

  // Independent, progressive loads.
  const stats = useResource(pid, () => getStats(pid), !!pid, 'stats', pid);
  const plan = useResource(pid, () => getRecommendation(pid), !!pid, 'plan', pid);
  // Sign-in history for the streak. If the endpoint is missing or fails, the
  // streak simply stays hidden (never faked).
  const history = useResource('login-history', () => getMyLoginHistory(), !!pid, 'history', pid);
  const platformsRes = useResource('platforms', () => getMyPlatforms(), !!pid, 'platforms', pid);
  const platforms = platformsRes.data || {};
  const { setData: setStatsData } = stats;
  const { setData: setPlanData } = plan;

  const [syncBusy, setSyncBusy] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [planBusy, setPlanBusy] = useState(false);
  const [planError, setPlanError] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [editing, setEditing] = useState(null); // 'profile' | 'lc' | null
  const [profileOpen, setProfileOpen] = useState(false); // hidden side tab
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailForm, setEmailForm] = useState({ email: '', code: '' });
  const [emailStep, setEmailStep] = useState('email');
  const [emailBusy, setEmailBusy] = useState(false);
  const avatarInputRef = useRef(null);
  const autoSyncKey = useRef('');
  const autoPlanKey = useRef('');
  const statsDataRef = useRef(null);
  statsDataRef.current = stats.data;

  const doSync = useCallback(
    async (opts = {}) => {
      if (!pid) return;
      setSyncBusy(true);
      setSyncError('');
      try {
        // Fast sync (owner rule, 2026-12-18: within ~5s). The backend
        // fetch itself is quick now, so no long retry ladder here —
        // one quick retry after 1s covers a transient blip (e.g. the
        // free server just waking). syncStats is an idempotent upsert,
        // so retrying it is safe.
        let s;
        try {
          s = await syncStats(pid);
        } catch (e) {
          if (!isTransient(e)) throw e;
          await sleep(1000);
          s = await syncStats(pid);
        }
        if (s?.warning) {
          // LeetCode could not be read. A warning response is never
          // real data, so its numbers are NOT shown: any stats the
          // card already has stay, and the readable warning appears
          // (inline under the card, or as the error card with Retry
          // when there is nothing to show yet), plus a toast. A silent
          // background refresh with a score already on screen stays
          // quiet — the shown score is simply the last known one.
          const msg = friendlyLeetCodeWarning(s.warning);
          if (!opts.silent || !statsDataRef.current) setSyncError(msg);
          if (!opts.silent) toast(msg, 4500);
        } else {
          setStatsData(s);
          if (!opts.silent) toast('LeetCode stats synced 🎉');
        }
      } catch (e) {
        const msg = errMsg(e, 'Sync failed. Check your LeetCode username.');
        if (!opts.silent || !statsDataRef.current) setSyncError(msg);
        if (!opts.silent) toast(msg, 4500);
      } finally {
        setSyncBusy(false);
      }
    },
    [pid, setStatsData, toast]
  );

  const doGenerate = useCallback(
    async (opts = {}) => {
      if (!pid) return;
      setPlanBusy(true);
      setPlanError('');
      try {
        const r = await generateRecommendation(pid);
        setPlanData(r);
        if (!opts.silent) toast('Your plan is ready ✨');
      } catch (e) {
        const msg = errMsg(e, 'Could not generate a plan yet.');
        setPlanError(msg);
        if (!opts.silent) toast(msg, 4500);
      } finally {
        setPlanBusy(false);
      }
    },
    [pid, setPlanData, toast]
  );

  // Default refresh (owner rule, 2026-12-18): the score depends on
  // problems solved, so every dashboard visit silently re-syncs the
  // LeetCode profile and fetches the fresh score in the background —
  // no Sync tap needed. The last known score stays on screen while it
  // runs, and the card updates the moment the fresh numbers land.
  // Once per mount per username; changing the username re-syncs.
  useEffect(() => {
    if (!pid || !username) return;
    const k = `${pid}:${username}`;
    if (autoSyncKey.current === k) return;
    autoSyncKey.current = k;
    doSync({ silent: true });
  }, [pid, username, doSync]);

  // No stored plan yet: build the first one automatically.
  useEffect(() => {
    if (plan.status !== 'empty' || !pid) return;
    if (autoPlanKey.current === pid) return;
    autoPlanKey.current = pid;
    doGenerate({ silent: true });
  }, [plan.status, pid, doGenerate]);


  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      const fn = auth.logout || auth.signOut || auth.signout || auth.logOut;
      if (typeof fn === 'function') await Promise.race([fn(), sleep(4000)]);
    } catch {
      /* fall through to local cleanup */
    }
    try {
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith('sb-') || k.toLowerCase().includes('profile')) localStorage.removeItem(k);
      });
    } catch {
      /* storage unavailable */
    }
    // Owner's flow (2026-10-23): after logout, go to the Login page,
    // not the landing page.
    window.location.assign('/login');
  };

  if (!profile) {
    return <ProfileWait onRetry={safeRefresh} onLogout={handleLogout} loggingOut={loggingOut} />;
  }

  /* ---------- derived values (profile exists from here on) ---------- */

  const year = Number(profile.year_of_study) || 1;
  const yearsLeft = Math.max(4 - year, 0);
  const field = profile.target_job_field;
  const languages = (field && FIELD_RESOURCES[field]) || FIELD_RESOURCES.SWE;
  const guide = YEAR_GUIDE[year] || YEAR_GUIDE[1];
  const firstName = profile.full_name?.split(' ')[0] || 'there';
  const s = stats.data;
  const r = plan.data;
  const streakDays = history.status === 'ready' ? computeStreak(history.data) : 0;
  const diffBuckets = [
    { label: 'Easy', value: s?.easy_solved || 0, color: 'from-zinc-300 to-white' },
    { label: 'Medium', value: s?.medium_solved || 0, color: 'from-zinc-400 to-zinc-200' },
    { label: 'Hard', value: s?.hard_solved || 0, color: 'from-zinc-500 to-zinc-300' },
  ];
  const maxSolved = Math.max(s?.total_solved || 0, 1);
  const langStats = s?.language_stats || {};
  const scheduleText = r?.plan_text || '';
  const scheduleParas = scheduleText.split(/\n{2,}/).filter((p) => p.trim());
  const scheduleLong = scheduleText.length > 600;

  /* ---------- home hero (real data only — never mock numbers) ---------- */
  const hour = new Date().getHours();
  const daypart = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const weekLogins = history.status === 'ready' ? countLoginDaysLastWeek(history.data) : 0;
  const totalSolved = s?.total_solved || 0;
  const lcLinked = !!profile.leetcode_username;
  // Placement readiness from real signals only. Formula (kept visible here):
  // 50% LeetCode solved toward 150 + 50% profile completeness
  // (name, year, target field, LeetCode).
  const filledFields = [profile.full_name, profile.year_of_study, profile.target_job_field, profile.leetcode_username].filter(
    (v) => v !== null && v !== undefined && v !== '',
  ).length;
  const profileComplete = filledFields / 4;
  const readiness = lcLinked
    ? Math.round(100 * (0.5 * Math.min(totalSolved / 150, 1) + 0.5 * profileComplete))
    : null;
  const readinessLabel = readiness === null
    ? 'Link LeetCode to see readiness'
    : readiness >= 70 ? 'Looking strong' : readiness >= 40 ? 'Building up' : 'Getting started';
  // Current plan week topic: the "**Week N: topic**" line for the week the
  // stored plan is in (weeks since the plan was created, capped at the
  // plan's own length — adaptive plans run to August of 4th year, far
  // past 12 weeks), falling back to the first week in the plan text.
  const weekMatches = [...scheduleText.matchAll(/\*\*Week\s+(\d+):\s*([^*]+?)\*\*/g)];
  const planCreated = r?.created_at ? new Date(r.created_at) : null;
  const planWeek = planCreated && !Number.isNaN(planCreated.getTime())
    ? Math.min(weekMatches.length || 12, Math.max(1, Math.floor((Date.now() - planCreated.getTime()) / 604800000) + 1))
    : 1;
  const weekEntry = weekMatches.find((m) => Number(m[1]) === planWeek) || weekMatches[0];
  const currentTopic = weekEntry ? `Week ${weekEntry[1]} · ${weekEntry[2].trim()}` : null;
  /* ---------- actions ---------- */

  const setField = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const openEdit = (kind) => {
    setForm({
      full_name: profile.full_name || '',
      year_of_study: year,
      target_job_field: profile.target_job_field || '',
      leetcode_username: profile.leetcode_username || '',
      codechef_username: profile.codechef_username || '',
      github_username: profile.github_username || '',
      gfg_username: profile.gfg_username || '',
      aim_company: profile.aim_company || '',
    });
    setEditing(kind);
    // Make the opened panel unmistakable: once React has rendered
    // it, scroll it into the middle of the viewport and focus its
    // first field, so a tap can never look like "nothing happened".
    const focusPanel = () => {
      const field = kind === 'lc'
        ? document.getElementById('leetcode-username-input')
        : document.querySelector('[data-edit-panel] input, [data-edit-panel] select');
      if (field) {
        field.scrollIntoView({ block: 'center', behavior: 'smooth' });
        try {
          field.focus();
        } catch {
          // focus is best-effort (e.g. touch keyboards)
        }
      }
    };
    // Run after React paints the panel, with a second pass for slower mobile
    // browsers where the animated panel is not mounted on the first frame.
    requestAnimationFrame(focusPanel);
    setTimeout(focusPanel, 120);
  };

  // LeetCode Add: open the username panel on THIS site only. It used to
  // also open LeetCode's login page in a new tab, but on phones that tab
  // took over the screen and the panel was gone when the student came
  // back — so Save/Cancel never showed. The panel itself carries a real
  // "Log in to LeetCode" link for anyone who needs it.
  const openLeetCodeAdd = () => {
    openEdit('lc');
  };

  // Always send the full field set so a partial edit never wipes other fields.
  const payloadWith = (o) => ({
    full_name: profile.full_name || '',
    year_of_study: year,
    target_job_field: profile.target_job_field || null,
    leetcode_username: profile.leetcode_username || null,
    codechef_username: profile.codechef_username || null,
    github_username: profile.github_username || null,
    gfg_username: profile.gfg_username || null,
    aim_company: profile.aim_company || null,
    ...o,
  });

  const saveProfile = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const nextYear = Number(form.year_of_study) || 1;
      const nextField = (form.target_job_field || '').trim() || null;
      const nextAim = form.aim_company || null;
      // Same retry as the LeetCode Save: a sleeping backend must not
      // fail the Edit profile Save on the first tap. withRetry
      // rethrows real 400s at once — only transient failures retry.
      // updateProfile is idempotent, so retrying is safe.
      await withRetry(
        () =>
          updateProfile(
            profile.id,
            payloadWith({
              full_name: (form.full_name || '').trim() || profile.full_name || '',
              year_of_study: nextYear,
              target_job_field: nextField,
              aim_company: nextAim,
            })
          ),
        () => true,
        () => {}
      );
      const changed = nextYear !== year || nextField !== (profile.target_job_field || null) || nextAim !== (profile.aim_company || null);
      setEditing(null);
      toast(changed ? 'Profile updated ✓ — refreshing your plan…' : 'Profile updated ✓');
      safeRefresh();
      if (changed) doGenerate({ silent: true });
    } catch (err) {
      toast(errMsg(err, 'Update failed.'), 4500);
    } finally {
      setSaving(false);
    }
  };

  const saveLeetCode = async (e) => {
    e.preventDefault();
    const next = (form.leetcode_username || '').trim();
    setSaving(true);
    try {
      // Same retry as doSync: a sleeping backend must not fail the
      // Save button on the first tap. withRetry rethrows real 400s
      // (e.g. "LeetCode user not found") at once — only transient
      // failures retry. updateProfile is idempotent, so retrying is safe.
      await withRetry(
        () => updateProfile(profile.id, payloadWith({ leetcode_username: next || null })),
        () => true,
        () => {}
      );
    } catch (err) {
      toast(errMsg(err, 'Couldn’t save your username.'), 4500);
      setSaving(false);
      return;
    }
    if (next) {
      // Do not start a sync against the old profile snapshot. Wait for the
      // profile update and refresh to complete, then ask the backend to fetch
      // the real score for the newly saved username.
      setEditing(null);
      await safeRefresh();
      setSaving(false);
      autoSyncKey.current = `${profile.id}:${next}`;
      toast(`@${next} saved — fetching your LeetCode score…`);
      doSync();
    } else {
      setSaving(false);
      setEditing(null);
      await safeRefresh();
      setStatsData(null);
      setSyncError('');
      toast('LeetCode username removed');
    }
  };


  // CodeChef / GitHub / GeeksforGeeks save — same configuration as
  // LeetCode: real-or-fake checked on the backend, then stats refresh.
  const savePlatform = (row) => async (e) => {
    e.preventDefault();
    const next = (form[row.field] || '').trim();
    setSaving(true);
    try {
      await withRetry(
        () => updateProfile(profile.id, payloadWith({ [row.field]: next || null })),
        () => true,
        () => {}
      );
    } catch (err) {
      toast(errMsg(err, `Couldn’t save your ${row.label} username.`), 4500);
      setSaving(false);
      return;
    }
    setEditing(null);
    setSaving(false);
    await safeRefresh();
    platformsRes.reload();
    toast(next ? `@${next} saved — fetching your ${row.label} stats…` : `${row.label} username removed`);
  };

  const handleAvatarUpload = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !pid) return;
    const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    if (!allowedTypes.has(file.type)) {
      toast('Choose a PNG, JPG, or WebP image.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast('Profile photos must be 2 MB or smaller.');
      return;
    }

    const objectPath = `${pid}/${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    setAvatarBusy(true);
    try {
      const { error: uploadError } = await supabase.storage
        .from('profile-pictures')
        .upload(objectPath, file, { contentType: file.type, cacheControl: '3600', upsert: false });
      if (uploadError) throw uploadError;

      try {
        await updateProfile(pid, { avatar_path: objectPath });
      } catch (saveError) {
        await supabase.storage.from('profile-pictures').remove([objectPath]);
        throw saveError;
      }

      if (profile.avatar_path) {
        await supabase.storage.from('profile-pictures').remove([profile.avatar_path]);
      }
      await safeRefresh();
      toast('Profile photo updated.');
    } catch (err) {
      toast(err?.response?.data?.detail || err?.message || 'Could not update the profile photo.', 4500);
    } finally {
      setAvatarBusy(false);
    }
  };

  const startPasswordOtp = async () => {
    setPasswordBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(profile.email);
      if (error) throw error;
      navigate('/login', {
        state: {
          passwordOtpEmail: profile.email,
          notice: 'A password-change code was sent to your email. Enter it below to continue.',
        },
      });
    } catch (err) {
      toast(err?.message || 'Could not send the password code.', 4500);
    } finally {
      setPasswordBusy(false);
    }
  };

  const startEmailChange = async (event) => {
    event.preventDefault();
    const nextEmail = emailForm.email.trim();
    if (!nextEmail || !nextEmail.includes('@')) {
      toast('Enter a valid new email address.');
      return;
    }
    setEmailBusy(true);
    try {
      const { error } = await supabase.auth.updateUser({ email: nextEmail });
      if (error) throw error;
      setEmailStep('code');
      toast('A verification code was sent to the new email.');
    } catch (err) {
      toast(err?.message || 'Could not start the email change.', 4500);
    } finally {
      setEmailBusy(false);
    }
  };

  const verifyEmailChange = async (event) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(emailForm.code)) {
      toast('Enter the 6-digit email code.');
      return;
    }
    setEmailBusy(true);
    try {
      const { error } = await supabase.auth.verifyOtp({ email: emailForm.email.trim(), token: emailForm.code, type: 'email_change' });
      if (error) throw error;
      await updateProfile(pid, payloadWith({ email: emailForm.email.trim() }));
      await safeRefresh();
      setEmailForm({ email: '', code: '' });
      setEmailStep('email');
      setEmailOpen(false);
      toast('Email address updated.');
    } catch (err) {
      toast(err?.message || 'That email code is invalid or expired.', 4500);
    } finally {
      setEmailBusy(false);
    }
  };

  /* ---------- LeetCode card body ---------- */

  let statsBody;
  if ((stats.status === 'loading' && !s) || (!s && syncBusy)) {
    statsBody = (
      <CardLoading
        label={syncBusy ? 'Syncing your LeetCode score…' : 'Loading your stats…'}
        waking={stats.waking}
      />
    );
  } else if (stats.status === 'error' && !s) {
    statsBody = <CardError message={stats.error} onRetry={stats.reload} />;
  } else if (s) {
    statsBody = (
      <div className="mt-6">
        <div className="text-center">
          <motion.div
            key={s.total_solved}
            initial={{ scale: 0.85, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="text-5xl font-extrabold text-[var(--bloom-ink)]"
          >
            <AnimatedCounter value={s.total_solved} />
          </motion.div>
          <p className="mt-1 text-xs font-medium uppercase tracking-widest text-zinc-400">Total solved</p>
        </div>
        <MilestoneRing value={s.total_solved} steps={LC_STEPS} />
        <div className="mt-6 space-y-4">
          {diffBuckets.map((b, i) => (
            <div key={b.label}>
              <div className="mb-1.5 flex justify-between text-sm">
                <span className="font-medium text-zinc-300">{b.label}</span>
                <span className="font-bold text-white">
                  <AnimatedCounter value={b.value} />
                </span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.min((b.value / maxSolved) * 100, 100)}%` }}
                  transition={{ duration: 0.9, delay: 0.1 + i * 0.1, ease: [0.22, 1, 0.36, 1] }}
                  className={`h-full rounded-full bg-gradient-to-r ${b.color}`}
                />
              </div>
            </div>
          ))}
        </div>
        {Object.keys(langStats).length > 0 && (
          <div className="mt-6">
            <p className="mb-3 text-sm font-semibold text-zinc-300">Languages used</p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(langStats).map(([lang, count]) => (
                <span
                  key={lang}
                  className="rounded-full border border-white/20 bg-white/10 px-3.5 py-1.5 text-xs font-semibold text-white"
                >
                  {lang} · {count}
                </span>
              ))}
            </div>
          </div>
        )}
        {syncError && <p className="mt-4 text-center text-xs text-zinc-200">{syncError}</p>}
        {s.synced_at && (
          <p className="mt-4 text-right text-xs text-zinc-500">
            Last synced: {new Date(s.synced_at).toLocaleString()}
          </p>
        )}
      </div>
    );
  } else if (!username) {
    statsBody = (
      <div className="mt-6 rounded-2xl border border-dashed border-white/20 bg-white/5 p-6 text-center">
        <p className="text-sm text-zinc-300">LeetCode is not linked yet. Add your username in the actions panel to see your real solved counts here.</p>
      </div>
    );
  } else if (syncError) {
    statsBody = <CardError message={syncError} onRetry={() => doSync()} busy={syncBusy} />;
  } else {
    statsBody = <CardLoading label="Fetching your LeetCode score…" />;
  }

  /* ---------- Plan card body ---------- */

  let planBody;
  if (plan.status === 'loading' && !r) {
    planBody = <CardLoading label="Loading your plan…" waking={plan.waking} />;
  } else if (plan.status === 'error' && !r) {
    planBody = <CardError message={plan.error} onRetry={plan.reload} />;
  } else if (!r && planBusy) {
    planBody = <CardLoading label="Building your personalised plan…" />;
  } else if (!r) {
    planBody = planError ? (
      <CardError message={planError} onRetry={() => doGenerate()} busy={planBusy} />
    ) : (
      <CardLoading label="Building your personalised plan…" />
    );
  } else {
    planBody = (
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
        {planError && <p className="mt-4 text-xs text-zinc-200">{planError}</p>}
        {r.recommended_languages?.length > 0 && (
          <div className="mt-5">
            <p className="mb-2.5 text-sm font-semibold text-zinc-300">Recommended languages</p>
            <div className="flex flex-wrap gap-2">
              {r.recommended_languages.map((lang) => (
                <span
                  key={lang}
                  className="rounded-full bg-white px-4 py-1.5 text-xs font-bold text-black shadow-glow"
                >
                  {lang}
                </span>
              ))}
            </div>
          </div>
        )}
        {r.focus_areas?.length > 0 && (
          <div className="mt-5">
            <p className="mb-2.5 text-sm font-semibold text-zinc-300">Focus areas</p>
            <ul className="space-y-2">
              {r.focus_areas.map((area, i) => (
                <li
                  key={i}
                  className="flex items-start gap-2.5 rounded-xl bg-white/5 px-4 py-2.5 text-sm text-zinc-200"
                >
                  <span className="mt-0.5 text-zinc-200">▸</span> {area}
                </li>
              ))}
            </ul>
          </div>
        )}
        {scheduleText && (
          <div id="student-weekly-schedule" className="mt-5 scroll-mt-32 rounded-2xl border border-white/15 bg-white/5 p-5">
            <p className="mb-3 text-sm font-semibold text-zinc-300">📅 Your exact schedule</p>
            <div className={`relative space-y-3 ${scheduleLong && !scheduleOpen ? 'max-h-60 overflow-hidden' : ''}`}>
              {scheduleParas.map((p, i) => (
                <div key={i} className="text-sm leading-relaxed">
                  {renderSchedulePara(p, i)}
                </div>
              ))}
              {scheduleLong && !scheduleOpen && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-zinc-900/80 to-transparent" />
              )}
            </div>
            {scheduleLong && (
              <TapButton variant="ghost" onClick={() => setScheduleOpen((o) => !o)} className="mt-2 px-0">
                {scheduleOpen ? 'Show less ▲' : 'Show full schedule ▼'}
              </TapButton>
            )}
          </div>
        )}
      </motion.div>
    );
  }

  /* ---------- render ---------- */

  return (
    <PageWrapper className="bloom-page">
      <main className="w-full px-4 pb-24 pt-28 sm:px-6 lg:pr-[20rem]">
        <aside className="fixed right-5 top-24 z-20 hidden w-64 space-y-4 lg:block">
          <div className="glass-strong p-5">
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-sky-100/70">Related for you</p>
            <h2 className="bloom-display mt-2 text-2xl">{field || 'SWE'} preparation</h2>
            <p className="mt-2 text-xs leading-relaxed text-zinc-300">
              Your sidebar companion for the next placement step.
            </p>
            <div className="mt-4 space-y-2">
              <a href="#student-progress" className="block rounded-xl border border-white/10 bg-white/[0.06] p-3 text-sm text-zinc-200 transition hover:bg-white/10">
                <span className="block text-xs text-zinc-400">Coding progress</span>
                <span className="mt-1 block font-semibold text-white">{totalSolved} problems solved</span>
              </a>
              <a href="#student-plan" className="block rounded-xl border border-white/10 bg-white/[0.06] p-3 text-sm text-zinc-200 transition hover:bg-white/10">
                <span className="block text-xs text-zinc-400">Next action</span>
                <span className="mt-1 block font-semibold text-white">{r ? 'Review your plan' : 'Generate your plan'}</span>
              </a>
              <a href="/placements" className="block rounded-xl border border-white/10 bg-white/[0.06] p-3 text-sm text-zinc-200 transition hover:bg-white/10">
                <span className="block text-xs text-zinc-400">Placement targets</span>
                <span className="mt-1 block font-semibold text-white">Explore company paths ↗</span>
              </a>
            </div>
          </div>
          <div className="rounded-2xl border border-sky-100/15 bg-sky-100/[0.06] p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-sky-100/70">Readiness</p>
            <p className="mt-2 text-2xl font-extrabold text-white">{readiness === null ? '—' : `${readiness}%`}</p>
            <p className="mt-1 text-xs text-zinc-300">{readinessLabel}</p>
          </div>
        </aside>
        {/* Section tabs at the TOP of the dashboard (owner request
            2026-12-22); Profile & settings lives at the top-right
            corner as a small profile picture. */}
        <div className="sticky top-[5.4rem] z-30 flex items-center justify-between gap-3">
          <DashboardTabs
            label="Student dashboard sections"
            items={[
              { id: 'student-progress', label: 'Coding progress' },
              { id: 'student-plan', label: 'My plan' },
              { id: 'student-weekly-schedule', label: 'Weekly schedule' },
              { id: 'student-growth', label: 'Achievements' },
            ]}
          />
          <button
            type="button"
            aria-label="Profile & settings"
            title="Profile & settings"
            onClick={() => setProfileOpen(true)}
            className="fixed right-4 top-20 z-40 shrink-0 touch-manipulation rounded-full border border-white/30 bg-white/10 p-1 shadow-lg transition hover:bg-white/20"
          >
            <Avatar name={profile.full_name} email={profile.email} avatarPath={profile.avatar_path} size={38} solid />
          </button>
        </div>

        {/* Home hero: greeting + real-data stats + continue learning + upcoming.
            Every number below comes from live data (login history, LeetCode
            stats, stored plan) — never mock numbers. */}
        <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
          <p className="bloom-kicker">Your placement journey</p>
          <h1 className="bloom-display mt-2 text-4xl sm:text-5xl">
            Good {daypart}, {firstName}.
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-zinc-300 sm:text-base">
            Keep your preparation moving. Your next opportunity is one good session away.
          </p>

          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <div className="bloom-card bloom-card--sage px-5 py-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Preparation streak</p>
              <p className="mt-2 text-3xl font-extrabold text-white">{String(streakDays).padStart(2, '0')} days</p>
              <p className="mt-1 text-xs text-zinc-400">
                {streakDays > 0 ? `+${weekLogins} this week` : 'Sign in daily to build your streak'}
              </p>
            </div>
            <div className="bloom-card bloom-card--blue px-5 py-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Problems solved</p>
              <p className="mt-2 text-3xl font-extrabold text-white">{totalSolved}</p>
              <p className="mt-1 text-xs text-zinc-400">
                {s ? `Easy ${s.easy_solved || 0} · Medium ${s.medium_solved || 0} · Hard ${s.hard_solved || 0}` : 'Not linked yet — add your LeetCode username'}
              </p>
            </div>
            <div className="bloom-card bloom-card--lavender px-5 py-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Placement readiness</p>
              <p className="mt-2 text-3xl font-extrabold text-white">{readiness === null ? '—' : `${readiness}%`}</p>
              <p className="mt-1 text-xs text-zinc-400">{readinessLabel}</p>
            </div>
          </div>

          <div className="mt-4">
            <div className="rounded-2xl border border-white/10 bg-white/[0.06] px-5 py-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Continue learning</p>
              <p className="mt-2 text-xl font-bold text-white">{currentTopic || (r ? 'Your plan is ready' : 'Your personal plan is being built…')}</p>
              <p className="mt-1 text-sm text-zinc-300">Pick up where you left off and keep your streak alive.</p>
              <Link to="/practice" className="mt-3 inline-block text-sm font-semibold text-emerald-300 hover:text-emerald-200 hover:underline">
                Open daily &amp; weekly problems →
              </Link>
              {!r && (
                <TapButton onClick={() => doGenerate()} loading={planBusy} className="mt-4">
                  {planBusy ? 'Generating…' : 'Generate my plan'}
                </TapButton>
              )}
            </div>
          </div>
        </motion.section>

        <div className="mt-6">
          <GlassCard delay={0.05}>
            <div className="p-6">
              <h3 className="bloom-display text-2xl">Practice platforms</h3>
              <p className="mt-1 text-sm text-zinc-300">Where your problems come from — open any platform to practise more.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {PRACTICE_PLATFORMS.map((p) => (
                  <a key={p.name} href={p.url} target="_blank" rel="noreferrer" className="rounded-full border border-white/20 bg-white/10 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/20">
                    {p.name} ↗
                  </a>
                ))}
              </div>
              <h4 className="mt-6 text-sm font-semibold text-white">Build with AI</h4>
              <p className="mt-1 text-sm text-zinc-300">Free tools to build AI projects of your own.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {AI_PROJECT_LINKS.map((p) => (
                  <a key={p.name} href={p.url} target="_blank" rel="noreferrer" className="rounded-full border border-white/20 bg-white/10 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/20">
                    {p.name} ↗
                  </a>
                ))}
              </div>
            </div>
          </GlassCard>
        </div>

        <div className="mt-6 grid items-start gap-6 lg:grid-cols-2">
        {/* Profile & settings: hidden small side tab (owner request
            2026-12-22). Removed from the dashboard flow; clicking the
            profile pic at the top-right opens it with all options. */}
        {profileOpen && (
          <button
            type="button"
            aria-label="Close profile settings"
            onClick={() => setProfileOpen(false)}
            className="fixed inset-0 z-40 cursor-default bg-black/40"
          />
        )}
        <section
          id="student-profile"
          aria-hidden={!profileOpen}
          className={`fixed inset-y-0 right-0 z-[60] w-[min(380px,94vw)] overflow-y-auto p-3 transition-transform duration-300 sm:p-4 ${profileOpen ? 'translate-x-0' : 'pointer-events-none translate-x-full'}`}
        >
          <div className="sticky top-0 z-10 mb-3 flex items-center justify-between rounded-2xl border border-[#173B32]/15 bg-[#FBF6EA] py-3 pl-4 pr-16 shadow-sm">
            <p className="text-sm font-bold text-[#173B32]">Profile &amp; settings</p>
            <button
              type="button"
              onClick={() => setProfileOpen(false)}
              aria-label="Close"
              className="touch-manipulation rounded-full border border-white/30 bg-white/10 px-3 py-1 text-sm font-bold text-white hover:bg-white/20"
            >
              ✕
            </button>
          </div>
          <GlassCard delay={0.05} tone="peach">
            <div className="grid gap-7">
              <div>
                <div className="flex flex-wrap items-center gap-4">
                  <Avatar name={profile.full_name} email={profile.email} avatarPath={profile.avatar_path} size={68} solid />
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-xl font-bold text-white">{profile.full_name}</h2>
                    <p className="truncate text-sm text-zinc-400">{profile.email}</p>
                    <p className="mt-1 text-xs font-medium uppercase tracking-[0.18em] text-sky-100/75">Student profile</p>
                  </div>
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    onChange={handleAvatarUpload}
                    aria-label="Choose a profile photo"
                  />
                  <TapButton variant="secondary" onClick={() => avatarInputRef.current?.click()} loading={avatarBusy}>
                    {avatarBusy ? 'Saving photo…' : 'Change photo'}
                  </TapButton>
                </div>
                <p className="mt-2 text-xs text-zinc-400">PNG, JPG, or WebP · up to 2 MB · used only as your profile photo</p>

                <div className="mt-5 grid gap-3 text-sm sm:grid-cols-3">
                  <div className="rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3">
                    <span className="block text-xs uppercase tracking-wider text-zinc-400">Year of study</span>
                    <span className="mt-1 block font-semibold text-white">Year {year}</span>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3">
                    <span className="block text-xs uppercase tracking-wider text-zinc-400">Target field</span>
                    <span className="mt-1 block font-semibold text-white">{field || 'Not set'}</span>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.06] px-4 py-3">
                    <span className="block text-xs uppercase tracking-wider text-zinc-400">Aim company</span>
                    <span className="mt-1 block font-semibold text-white">{profile.aim_company || 'Not set'}</span>
                    {companyByShort(profile.aim_company) && (
                      <Link
                        to={`/companies/${companySlug(companyByShort(profile.aim_company))}`}
                        className="mt-1 inline-block text-sm font-semibold text-sky-100 underline underline-offset-2"
                      >
                        View {profile.aim_company} prep guide →
                      </Link>
                    )}
                  </div>
                </div>

                <div className="mt-5 grid gap-3">
                  <TapButton variant="secondary" className="w-full" onClick={() => openEdit('profile')}>Edit details</TapButton>
                  <TapButton variant="secondary" className="w-full" onClick={startPasswordOtp} loading={passwordBusy}>
                    Change password by email code
                  </TapButton>
                  <TapButton variant="secondary" className="w-full" onClick={() => setEmailOpen((open) => !open)}>
                    {emailOpen ? 'Close email settings' : 'Change email'}
                  </TapButton>
                </div>

                {editing === 'profile' && (
                  <EditPanel onSubmit={saveProfile} onCancel={() => setEditing(null)} saving={saving}>
                    <AnimatedInput label="Full name" value={form.full_name} onChange={setField('full_name')} required />
                    <label className="block">
                      <span className="mb-1.5 block text-sm font-medium text-zinc-300">Year of study</span>
                      <select
                        value={form.year_of_study}
                        onChange={setField('year_of_study')}
                        className="w-full rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-white outline-none [&>option]:bg-ink-900"
                      >
                        {[1, 2, 3, 4].map((y) => <option key={y} value={y}>Year {y}</option>)}
                      </select>
                    </label>
                    <AnimatedInput
                      label="Target job field"
                      value={form.target_job_field}
                      onChange={setField('target_job_field')}
                      placeholder="SWE, Data Science, Frontend…"
                    />
                    <div className="flex flex-wrap gap-2">
                      {Object.keys(FIELD_RESOURCES).map((f) => (
                        <button
                          key={f}
                          type="button"
                          data-variant={form.target_job_field === f ? 'primary' : 'secondary'}
                          data-no-liquid
                          onClick={() => setForm((x) => ({ ...x, target_job_field: f }))}
                          className={`liquid-button touch-manipulation rounded-full px-3 py-1 text-xs font-semibold ${form.target_job_field === f ? 'text-slate-950' : 'text-zinc-300'}`}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                    <div className="block">
                      <span className="mb-1.5 block text-sm font-medium text-zinc-300">Aim company</span>
                      <span className="mb-2 block text-xs text-zinc-400">Your plan is built for this company.</span>
                      <CompanyPicker
                        value={form.aim_company}
                        onSelect={(c) => setForm((x) => ({ ...x, aim_company: c }))}
                        size="md"
                        badge="dark"
                      />
                    </div>
                  </EditPanel>
                )}

                {emailOpen && (
                  <form onSubmit={emailStep === 'email' ? startEmailChange : verifyEmailChange} className="mt-4 space-y-3 rounded-2xl border border-white/15 bg-white/[0.05] p-4">
                    <h3 className="text-sm font-semibold text-white">Change email by verification code</h3>
                    {emailStep === 'email' ? (
                      <AnimatedInput
                        label="New email address"
                        type="email"
                        value={emailForm.email}
                        onChange={(event) => setEmailForm((current) => ({ ...current, email: event.target.value }))}
                        autoComplete="email"
                        placeholder="new-email@example.com"
                        required
                      />
                    ) : (
                      <>
                        <p className="text-xs text-zinc-300">Enter the 6-digit code sent to {emailForm.email}.</p>
                        <AnimatedInput
                          label="Email verification code"
                          value={emailForm.code}
                          onChange={(event) => setEmailForm((current) => ({ ...current, code: event.target.value.replace(/\D/g, '').slice(0, 6) }))}
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          required
                        />
                      </>
                    )}
                    <TapButton type="submit" loading={emailBusy}>
                      {emailStep === 'email' ? 'Send email code' : 'Verify and save email'}
                    </TapButton>
                  </form>
                )}

                <div className="mt-5 rounded-2xl border border-sky-100/20 bg-sky-100/[0.06] p-4">
                  <p className="text-xl font-extrabold text-white">
                    {yearsLeft === 0 ? 'It’s placement season' : `${yearsLeft} year${yearsLeft > 1 ? 's' : ''} left`}
                  </p>
                  <p className="mt-1 text-xs text-zinc-300">until placements — make every week count.</p>
                </div>
              </div>

              <aside className="rounded-3xl border border-white/15 bg-white/[0.045] p-5 sm:p-6">
                <h3 className="bloom-display text-2xl">Connected coding profiles</h3>
                <p className="mt-1 text-sm text-zinc-400">Edit your handles here; stats and sync tools are below.</p>
                <div className="mt-4 grid gap-3">
                  {/* Each web profile gets its own separate, neat card:
                      LeetCode first, then GitHub, CodeChef, GeeksforGeeks. */}
                  <div className="rounded-2xl border border-white/15 bg-white/[0.06] p-4">
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/10 text-sm font-bold text-white">L</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-white">LeetCode</p>
                        <p className="text-xs text-zinc-400">{username ? 'Connected' : 'Not connected'}</p>
                      </div>
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${username ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        {username ? (
                          <a href={`https://leetcode.com/u/${encodeURIComponent(username)}`} target="_blank" rel="noreferrer" className="block truncate font-semibold text-white underline decoration-sky-100/40 underline-offset-2">
                            @{username} ↗
                          </a>
                        ) : (
                          <p className="font-semibold text-zinc-300">Not linked yet</p>
                        )}
                        {username && <p className="mt-0.5 text-xs text-zinc-400">{totalSolved} problems solved</p>}
                      </div>
                      <TapButton variant="secondary" onClick={() => (username ? openEdit('lc') : openLeetCodeAdd())}>{username ? 'Edit' : 'Add'}</TapButton>
                    </div>
                  </div>
                  {PLATFORM_ROWS.map((row) => {
                    const linked = profile[row.field];
                    const key = row.kind === 'cc' ? 'codechef' : row.kind === 'gh' ? 'github' : 'gfg';
                    const statsLine = linked ? row.statsText(platforms[key]?.stats) : null;
                    return (
                      <div key={row.kind} className="rounded-2xl border border-white/15 bg-white/[0.06] p-4">
                        <div className="flex items-center gap-3">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/10 text-sm font-bold text-white">{row.label[0]}</span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-bold text-white">{row.label}</p>
                            <p className="truncate text-xs text-zinc-400">{linked ? 'Connected' : 'Not connected'}</p>
                          </div>
                          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${linked ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0">
                            {linked ? (
                              <a href={row.url(linked)} target="_blank" rel="noreferrer" className="block truncate font-semibold text-white underline decoration-sky-100/40 underline-offset-2">
                                @{linked} ↗
                              </a>
                            ) : (
                              <p className="font-semibold text-zinc-300">Not linked yet</p>
                            )}
                            {linked && (
                              <p className="mt-0.5 text-xs text-zinc-400">{statsLine || 'Stats unavailable right now — profile link works.'}</p>
                            )}
                          </div>
                          <TapButton variant="secondary" onClick={() => openEdit(row.kind)}>{linked ? 'Edit' : 'Add'}</TapButton>
                        </div>
                        {editing === row.kind && (
                          <EditPanel onSubmit={savePlatform(row)} onCancel={() => setEditing(null)} saving={saving}>
                            {!linked && (
                              <div className="space-y-2">
                                <a
                                  href={row.loginUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex touch-manipulation items-center gap-1.5 rounded-xl border border-white/30 bg-white/10 px-4 py-2 text-sm font-semibold text-white hover:bg-white/15"
                                >
                                  Log in to {row.label} ↗
                                </a>
                                <p className="text-xs text-zinc-300">Log in to {row.label}, then enter your username below.</p>
                              </div>
                            )}
                            <AnimatedInput
                              id={`${row.kind}-username-input`}
                              label={`${row.label} username`}
                              value={form[row.field] || ''}
                              onChange={setField(row.field)}
                              placeholder={row.placeholder}
                            />
                            <p className="text-xs text-zinc-400">Saving checks the account is real and fetches your stats.</p>
                          </EditPanel>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="mt-4 text-xs leading-relaxed text-zinc-400">
                  Your profile picture is stored privately. Coding usernames remain editable from this profile panel.
                </p>
              </aside>
            </div>
          </GlassCard>
        </section>

        <section id="student-progress" className="scroll-mt-32 lg:col-span-2">
          {/* Coding progress: LeetCode as a small tab, GitHub / CodeChef /
              GeeksforGeeks score + analysis same as LeetCode's, all side
              by side neatly (owner request 2026-12-22). */}
          <h2 className="bloom-display mb-4 text-2xl">Coding progress</h2>
          <div className="grid items-start gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <GlassCard delay={0.1} tone="blue">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/10 text-sm font-bold text-white">L</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-white">LeetCode</p>
                  {username ? (
                    <a href={`https://leetcode.com/u/${encodeURIComponent(username)}`} target="_blank" rel="noreferrer" className="block truncate text-xs font-semibold text-white underline decoration-sky-100/40 underline-offset-2">
                      @{username} ↗
                    </a>
                  ) : <p className="text-xs text-zinc-400">Not linked yet</p>}
                </div>
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${username ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
              </div>
              {statsBody}
              <div className="mt-4 flex flex-col gap-2.5">
                <TapButton onClick={() => (username ? doSync() : setProfileOpen(true))} loading={syncBusy}>
                  {syncBusy ? 'Syncing…' : username ? 'Sync LeetCode stats' : 'Add username'}
                </TapButton>
                {username && (
                  <TapButton variant="secondary" onClick={() => setProfileOpen(true)}>Change username</TapButton>
                )}
              </div>
            </GlassCard>

            {PLATFORM_ROWS.map((row) => {
              const linked = profile[row.field];
              const key = row.kind === 'cc' ? 'codechef' : row.kind === 'gh' ? 'github' : 'gfg';
              const st = platforms[key]?.stats;
              const score = row.kind === 'gh' ? st?.public_repos
                : row.kind === 'cc' ? st?.rating
                : st?.problems_solved;
              const scoreLabel = row.kind === 'gh' ? 'Public repos'
                : row.kind === 'cc' ? 'Rating'
                : 'Problems solved';
              const analysis = !linked
                ? `Link your ${row.label} profile to see your score and analysis here, same as LeetCode.`
                : row.kind === 'gh'
                  ? `${st?.followers ?? 0} followers · ${st?.following ?? 0} following. Recruiters check this — keep projects public and updated.`
                  : row.kind === 'cc'
                    ? `${st?.stars ? `${st.stars}★ rated. ` : ''}Contest rating shows speed under pressure — one rated contest a week builds it.`
                    : 'GeeksforGeeks practice strengthens theory + interview questions alongside LeetCode.';
              return (
                <GlassCard key={row.kind} delay={0.12} tone="blue">
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/20 bg-white/10 text-sm font-bold text-white">{row.label[0]}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-white">{row.label}</p>
                      {linked ? (
                        <a href={row.url(linked)} target="_blank" rel="noreferrer" className="block truncate text-xs font-semibold text-white underline decoration-sky-100/40 underline-offset-2">
                          @{linked} ↗
                        </a>
                      ) : <p className="text-xs text-zinc-400">Not linked yet</p>}
                    </div>
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${linked ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                  </div>
                  <div className="mt-6 text-center">
                    <div className="text-5xl font-extrabold text-[var(--bloom-ink)]">{linked && score != null ? score : '—'}</div>
                    <p className="mt-1 text-xs font-medium uppercase tracking-widest text-zinc-400">{scoreLabel}</p>
                  </div>
                  <p className="mt-4 text-center text-xs leading-relaxed text-zinc-400">{analysis}</p>
                  {linked && score == null && (
                    <p className="mt-2 text-center text-xs text-zinc-400">Stats unavailable right now — profile link works.</p>
                  )}
                  <div className="mt-4 flex flex-col gap-2.5">
                    <TapButton onClick={() => (linked ? (platformsRes.reload(), toast(`Refreshing ${row.label} stats…`)) : setProfileOpen(true))}>
                      {linked ? `Sync ${row.label} stats` : 'Add username'}
                    </TapButton>
                    {linked && (
                      <TapButton variant="secondary" onClick={() => setProfileOpen(true)}>Change username</TapButton>
                    )}
                  </div>
                </GlassCard>
              );
            })}
          </div>
        </section>
        </div>

          <section id="student-plan" className="mt-6 scroll-mt-32">
          {/* My plan */}
          <GlassCard delay={0.15} tone="lavender">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="bloom-display flex items-center gap-2.5 text-2xl"><span className="bloom-icon-chip bloom-icon-chip--blue">M</span><span>My plan</span></h2>
              <TapButton onClick={() => doGenerate()} loading={planBusy}>
                {planBusy ? 'Generating…' : r ? '✨ Regenerate' : '✨ Generate'}
              </TapButton>
            </div>

            <div className="mt-4 rounded-2xl border border-white/30 bg-white/10 p-4">
              <p className="text-sm font-bold text-white">{guide.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-300">{guide.text}</p>
            </div>

            {planBody}

            <div className="mt-6">
              <p className="mb-2.5 text-sm font-semibold text-zinc-300">
                📚 Core languages for <span className="text-[var(--bloom-ink)]">{field || 'SWE'}</span>
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                {languages.map((lang) => (
                  <a
                    key={lang}
                    href={RESOURCE_LINKS[lang] || 'https://developer.mozilla.org/'}
                    target="_blank"
                    rel="noreferrer"
                    className="group rounded-2xl border border-white/20 bg-white/10 p-4 transition-colors hover:border-white/40"
                  >
                    <div className="text-xl">💡</div>
                    <p className="mt-1 font-bold text-white">{lang}</p>
                    <p className="mt-1 text-xs text-zinc-400 group-hover:text-zinc-200">Open official docs ↗</p>
                  </a>
                ))}
              </div>
          </div>
        </GlassCard>
          </section>

        <section id="student-growth" className="mt-6 grid scroll-mt-32 gap-6 lg:grid-cols-3">
          {/* Streak + badges (real data only) */}
          <GlassCard delay={0.18} className="lg:col-span-1" tone="sage">
            <h2 className="bloom-display text-2xl">Achievements</h2>
            <AchievementsCard stats={s} streakDays={streakDays} />
          </GlassCard>

          {/* Year roadmap (read-only) */}
          <GlassCard delay={0.2} className="lg:col-span-2">
            <h2 className="bloom-display text-2xl">Your year roadmap</h2>
            <YearRoadmap year={year} guides={YEAR_GUIDE} languages={r?.recommended_languages} />
          </GlassCard>
        </section>
      </main>

      {/* Toast: never intercepts taps */}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
        <AnimatePresence>
          {toastMsg && (
            <motion.div
              key={toastMsg}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 16 }}
              className="bloom-toast max-w-md rounded-2xl border border-white/30 bg-zinc-900/90 px-4 py-3 text-center text-sm font-medium text-zinc-200 shadow-lg"
            >
              {toastMsg}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </PageWrapper>
  );
}
