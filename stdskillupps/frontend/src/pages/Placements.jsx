import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import BloomShell from '../components/BloomShell';
import GlassCard from '../components/GlassCard';
import {
  COMPANIES,
  LEVEL_STYLES,
  MONOGRAM_TONES,
  monogram,
  companySlug,
} from '../companiesData';

export default function Placements() {
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState('All');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return COMPANIES.filter((item) => {
      const matchesQuery = !q || `${item.company} ${item.roles} ${item.path}`.toLowerCase().includes(q);
      return matchesQuery && (level === 'All' || item.level === level);
    });
  }, [query, level]);

  return (
    <BloomShell
      eyebrow="Placements"
      title="Placement targets"
      subtitle="A practical starting map for a 4th-year BTech CSE student: who hires, what roles to watch, the approximate package signal, and the preparation level needed."
    >
        <div className="rounded-2xl border border-amber-200/25 bg-amber-100/[0.08] p-4 text-xs leading-relaxed text-amber-50/90">
          Package figures are approximate annual India CTC/total-compensation benchmarks from public company and salary sources, not guaranteed offers or take-home pay. They vary by year, role, location, hiring track, stock/bonus and written offer. Always verify the current official job notice.
        </div>

        <div className="glass mt-6 p-5">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search company, role, skill or preparation…"
            className="w-full rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-white placeholder-zinc-400 outline-none focus:border-white"
          />
          <div className="mt-4 flex flex-wrap gap-2">
            {['All', 'Dream', 'Top', 'Core', 'Mass'].map((item) => (
              <button
                key={item}
                type="button"
                data-no-liquid
                data-no-glass
                onClick={() => setLevel(item)}
                className={`rounded-full border px-4 py-1.5 text-xs font-semibold ${level === item ? 'bloom-filter--active' : 'bloom-filter--inactive'}`}
              >
                {item}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-6 grid gap-5 md:grid-cols-2">
          {filtered.map((item, index) => (
            <motion.div key={item.company} initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(index * 0.04, 0.35) }}>
              <GlassCard className="h-full">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <Link to={`/companies/${companySlug(item)}`} className="flex items-start gap-3">
                      <span className={`bloom-monogram bloom-monogram--${MONOGRAM_TONES[index % MONOGRAM_TONES.length]}`} aria-hidden="true">
                        {monogram(item.short)}
                      </span>
                      <span>
                        <span className="block text-lg font-bold text-white">{item.company}</span>
                        <span className="mt-1 block text-sm text-zinc-300">{item.roles}</span>
                      </span>
                    </Link>
                  </div>
                  <span className={`shrink-0 rounded-full border px-3 py-1 text-[11px] font-bold ${LEVEL_STYLES[item.level]}`}>
                    {item.level}
                  </span>
                </div>
                <p className="mt-4 rounded-xl bg-white/10 px-4 py-3 text-sm font-semibold text-white">{item.package}</p>
                <div className="mt-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">How to reach this placement</p>
                  <p className="mt-2 text-sm leading-relaxed text-zinc-200">{item.path}</p>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
                  <Link
                    to={`/companies/${companySlug(item)}`}
                    className="text-sm font-semibold text-sky-100 underline underline-offset-2"
                  >
                    View {item.short} prep guide →
                  </Link>
                  <a href={item.source} target="_blank" rel="noreferrer" className="text-xs font-semibold text-sky-100 underline underline-offset-2">
                    Check source / current opening ↗
                  </a>
                </div>
              </GlassCard>
            </motion.div>
          ))}
        </div>
        {filtered.length === 0 && <GlassCard className="mt-6 text-center text-sm text-zinc-300">No company matches this search.</GlassCard>}
    </BloomShell>
  );
}
