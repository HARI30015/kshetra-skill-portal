import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import BloomShell from '../components/BloomShell';
import GlassCard from '../components/GlassCard';
import LiquidButton from '../components/LiquidButton';
import { useAuth } from '../context/AuthContext';
import { getStats, updateProfile, generateRecommendation } from '../api';
import {
  COMPANIES,
  LEVEL_STYLES,
  MONOGRAM_TONES,
  monogram,
  companyBySlug,
  cleanPackage,
  parsePath,
  leetcodeTarget,
  topicsFor,
  processFor,
} from '../companiesData';

// Company preparation page (/companies/:slug) — one page per placement
// company: required skills, how its interview rounds generally go,
// problem-bank topics to study first, and the signed-in student's own
// readiness for that company. Company guidance comes from
// companiesData.js (the same data the Placements page shows); personal
// numbers come from the student's real profile + LeetCode stats, using
// the exact readiness formula the Dashboard uses. The page itself is
// public — signed-out visitors see the guidance and a sign-in prompt
// where the personal section would be.
export default function CompanyPrep() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { profile, isAuthenticated, loading: authLoading, refreshProfile } = useAuth();

  const company = useMemo(() => companyBySlug(slug), [slug]);
  const parsed = useMemo(() => (company ? parsePath(company.path) : null), [company]);
  const topics = useMemo(() => (company ? topicsFor(company) : []), [company]);
  const steps = useMemo(
    () => (company ? processFor(company, parsed?.steps) : []),
    [company, parsed],
  );
  const target = useMemo(() => (company ? leetcodeTarget(company) : null), [company]);
  const tone = company
    ? MONOGRAM_TONES[COMPANIES.indexOf(company) % MONOGRAM_TONES.length]
    : MONOGRAM_TONES[0];

  const isStudent = profile?.role === 'student';
  const isAim = !!company && profile?.aim_company === company.short;
  const lcLinked = !!profile?.leetcode_username;

  // The student's real LeetCode stats (same source as the Dashboard).
  // Only fetched when LeetCode is linked — without a username there are
  // no stats to load, and readiness stays "—" by design.
  const [stats, setStats] = useState(null);
  const [statsState, setStatsState] = useState('idle'); // idle | loading | ready | error
  useEffect(() => {
    if (!isStudent || !lcLinked || !profile?.id) return undefined;
    let cancelled = false;
    setStatsState('loading');
    getStats(profile.id)
      .then((data) => {
        if (cancelled) return;
        setStats(data);
        setStatsState('ready');
      })
      .catch(() => {
        if (!cancelled) setStatsState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [isStudent, lcLinked, profile?.id]);

  // Readiness — identical formula to the Dashboard: 50% LeetCode solved
  // toward 150 + 50% profile completeness. Null (shown as "—") until
  // LeetCode is linked; never a made-up number.
  const totalSolved = stats?.total_solved || 0;
  const filledFields = profile
    ? [profile.full_name, profile.year_of_study, profile.target_job_field, profile.leetcode_username].filter(
        (v) => v !== null && v !== undefined && v !== '',
      ).length
    : 0;
  const readiness = isStudent && lcLinked && statsState === 'ready'
    ? Math.round(100 * (0.5 * Math.min(totalSolved / 150, 1) + 0.5 * (filledFields / 4)))
    : null;
  const readinessLabel = readiness === null
    ? 'Link LeetCode to see readiness'
    : readiness >= 70 ? 'Looking strong' : readiness >= 40 ? 'Building up' : 'Getting started';

  const [aimBusy, setAimBusy] = useState(false);
  const [aimMsg, setAimMsg] = useState('');
  const setAsAim = async () => {
    if (!company || !profile) return;
    setAimBusy(true);
    setAimMsg('');
    try {
      // Full field set, same as the Dashboard edit — a partial update
      // must never wipe other profile fields.
      await updateProfile(profile.id, {
        full_name: profile.full_name || '',
        year_of_study: Number(profile.year_of_study) || 1,
        target_job_field: profile.target_job_field || null,
        leetcode_username: profile.leetcode_username || null,
        aim_company: company.short,
      });
      await refreshProfile?.();
      // Changing the aim company refreshes the study plan, exactly as
      // it does from the Dashboard. Best-effort: the aim is already
      // saved even if the plan refresh has to wait for a waking server.
      generateRecommendation(profile.id).catch(() => {});
      setAimMsg(`✓ ${company.short} is now your aim company — your plan is refreshing.`);
    } catch {
      setAimMsg('Could not update your aim company. Please try again in a moment.');
    } finally {
      setAimBusy(false);
    }
  };

  if (!company) {
    return (
      <BloomShell eyebrow="Company prep" title="Company not found">
        <GlassCard className="text-center">
          <p className="text-sm text-zinc-300">
            We don&apos;t have a prep page for that company yet.
          </p>
          <Link
            to="/placements"
            className="mt-4 inline-block text-sm font-semibold text-sky-100 underline underline-offset-2"
          >
            ← See all 50 placement targets
          </Link>
        </GlassCard>
      </BloomShell>
    );
  }

  return (
    <BloomShell
      eyebrow="Company prep"
      title={company.company}
      subtitle={company.roles}
    >
      <Link
        to="/placements"
        className="text-sm font-semibold text-sky-100 underline underline-offset-2"
      >
        ← All placement targets
      </Link>

      {/* Header: tier, package, reachability */}
      <GlassCard className="mt-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className={`bloom-monogram bloom-monogram--${tone}`} aria-hidden="true">
              {monogram(company.short)}
            </span>
            <div>
              <h2 className="text-lg font-bold text-white">{company.company}</h2>
              <p className="mt-1 text-sm text-zinc-300">{company.roles}</p>
            </div>
          </div>
          <span className={`shrink-0 rounded-full border px-3 py-1 text-[11px] font-bold ${LEVEL_STYLES[company.level]}`}>
            {company.level}
          </span>
        </div>
        <p className="mt-4 rounded-xl bg-white/10 px-4 py-3 text-sm font-semibold text-white">
          {cleanPackage(company.package)}
        </p>
        {parsed?.reachability && (
          <p className="mt-4 text-sm leading-relaxed text-zinc-200">{parsed.reachability}</p>
        )}
        <a
          href={company.source}
          target="_blank"
          rel="noreferrer"
          className="mt-4 inline-block text-xs font-semibold text-sky-100 underline underline-offset-2"
        >
          Check source / current opening ↗
        </a>
      </GlassCard>

      {/* Personal readiness */}
      <GlassCard className="mt-5" delay={0.05}>
        <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Your readiness for {company.short}
        </p>
        {authLoading ? (
          <p className="mt-3 text-sm text-zinc-300">Checking your sign-in…</p>
        ) : !isAuthenticated ? (
          <>
            <p className="mt-3 text-sm leading-relaxed text-zinc-200">
              Sign in to see how ready you are for {company.short} — your LeetCode
              progress, your gap to its practice target, and your personal study plan.
            </p>
            <LiquidButton size="sm" className="mt-4" onClick={() => navigate('/login')}>
              Sign in
            </LiquidButton>
          </>
        ) : !isStudent ? (
          <p className="mt-3 text-sm leading-relaxed text-zinc-200">
            Readiness is calculated for student accounts from their LeetCode progress
            and profile completeness.
          </p>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-end gap-x-6 gap-y-2">
              <p className="text-3xl font-extrabold text-white">
                {readiness === null ? '—' : `${readiness}%`}
              </p>
              <p className="pb-1 text-sm text-zinc-300">
                {statsState === 'loading'
                  ? 'Loading your LeetCode stats…'
                  : statsState === 'error'
                    ? 'Could not load your stats right now — try again in a moment.'
                    : readinessLabel}
              </p>
            </div>
            {lcLinked && statsState === 'ready' && (
              <p className="mt-2 text-sm leading-relaxed text-zinc-200">
                You&apos;ve solved {totalSolved} LeetCode problem{totalSolved === 1 ? '' : 's'}.
                {target
                  ? totalSolved >= target
                    ? ` You've crossed the ${target}+ practice mark ${company.short} preparation usually aims for.`
                    : ` ${company.short} preparation usually aims for around ${target}+ — ${target - totalSolved} to go.`
                  : ''}
              </p>
            )}
            {!lcLinked && (
              <p className="mt-2 text-sm leading-relaxed text-zinc-200">
                Link your LeetCode username on your{' '}
                <Link to="/dashboard" className="font-semibold text-sky-100 underline underline-offset-2">
                  dashboard
                </Link>{' '}
                to see your readiness here.
              </p>
            )}
            <div className="mt-4">
              {isAim ? (
                <p className="text-sm font-semibold text-white">
                  ✓ This is your aim company — your study plan is built around it.
                </p>
              ) : (
                <LiquidButton size="sm" loading={aimBusy} onClick={setAsAim}>
                  {aimBusy ? 'Saving…' : `Set ${company.short} as my aim company`}
                </LiquidButton>
              )}
              {aimMsg && <p className="mt-3 text-sm text-zinc-200">{aimMsg}</p>}
            </div>
          </>
        )}
      </GlassCard>

      {parsed ? (
        <>
          {/* Required skills */}
          <GlassCard className="mt-5" delay={0.1}>
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Skills {company.short} looks for
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {parsed.skills.map((skill) => (
                <span
                  key={skill}
                  className="rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  {skill}
                </span>
              ))}
            </div>
          </GlassCard>

          {/* Topics to study first */}
          <GlassCard className="mt-5" delay={0.15}>
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Topics to study first
            </p>
            <ol className="mt-3 space-y-2">
              {topics.map((topic, i) => (
                <li
                  key={topic}
                  className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.06] px-4 py-2.5 text-sm text-zinc-200"
                >
                  <span className="font-bold text-white">{i + 1}.</span>
                  <span className="font-semibold text-white">{topic}</span>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs leading-relaxed text-zinc-400">
              These are topics from the site&apos;s problem bank, in the order that
              matters most for {company.short}.{' '}
              {isAuthenticated && isStudent ? (
                <>
                  Your{' '}
                  <Link to="/dashboard" className="font-semibold text-sky-100 underline underline-offset-2">
                    dashboard plan
                  </Link>{' '}
                  gives you problems from these topics week by week.
                </>
              ) : (
                'Sign in and your dashboard plan gives you problems from these topics week by week.'
              )}
            </p>
          </GlassCard>

          {/* Interview rounds */}
          <GlassCard className="mt-5" delay={0.2}>
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              How the interview process generally goes
            </p>
            <ol className="mt-3 space-y-2">
              {steps.map((step, i) => (
                <li
                  key={step}
                  className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.06] px-4 py-2.5 text-sm leading-relaxed text-zinc-200"
                >
                  <span className="font-bold text-white">{i + 1}.</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-3 text-xs leading-relaxed text-zinc-400">
              The usual pattern from public hiring information — rounds can change by
              year, role and hiring track, so always check the official job notice.
            </p>
          </GlassCard>

          {/* Beyond code */}
          <GlassCard className="mt-5" delay={0.25}>
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Beyond code — what strengthens your profile
            </p>
            <ul className="mt-3 space-y-2">
              {parsed.beyondCode.map((item) => (
                <li key={item} className="flex items-start gap-3 text-sm leading-relaxed text-zinc-200">
                  <span aria-hidden="true" className="mt-0.5 font-bold text-white">·</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </GlassCard>
        </>
      ) : (
        <GlassCard className="mt-5" delay={0.1}>
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            How to reach this placement
          </p>
          <p className="mt-2 text-sm leading-relaxed text-zinc-200">{company.path}</p>
        </GlassCard>
      )}

      <div className="mt-6 rounded-2xl border border-amber-200/25 bg-amber-100/[0.08] p-4 text-xs leading-relaxed text-amber-50/90">
        Package figures are approximate annual India CTC/total-compensation benchmarks from
        public company and salary sources, not guaranteed offers or take-home pay. They vary
        by year, role, location, hiring track, stock/bonus and written offer. Always verify
        the current official job notice.
      </div>
    </BloomShell>
  );
}
