import { useState } from 'react';
import { motion } from 'framer-motion';
import { AIM_COMPANY_GROUPS } from '../aimCompanies';

// Aim-company picker with search — shared by Signup, Onboarding Step 4
// and the Dashboard edit-profile panel. Search-first (owner's call,
// 2026-12-11): with an empty search box NO companies are listed, only
// a hint line — plus the currently selected company, which always
// stays visible so the choice can be seen and changed. Typing filters
// the 50 companies by name (case-insensitive, partial match); tier
// headings with no matches disappear, and clearing the search returns
// to the hint. `size` keeps each page's existing pill sizing exactly
// as it was before the search box existed: sm = Signup, md =
// Dashboard, lg = Onboarding. `badge` keeps each page's
// selected-tick colours.
const SIZES = {
  sm: {
    wrap: 'space-y-4',
    tier: 'mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400',
    grid: 'grid grid-cols-2 gap-2',
    pill: 'rounded-xl px-2 py-2.5 text-[13px]',
    tick: '-right-1.5 -top-1.5 h-5 w-5 text-[10px]',
  },
  md: {
    wrap: 'space-y-5',
    tier: 'mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400',
    grid: 'grid grid-cols-2 gap-3',
    pill: 'rounded-2xl px-4 py-3 text-sm',
    tick: '-right-2 -top-2 h-6 w-6 text-xs',
  },
  lg: {
    wrap: 'space-y-5',
    tier: 'mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-400',
    grid: 'grid grid-cols-2 gap-3',
    pill: 'rounded-2xl px-4 py-3.5 text-sm',
    tick: '-right-2 -top-2 h-6 w-6 text-xs',
  },
};

const BADGES = {
  bloom: 'border-[var(--bloom-ink)] bg-[var(--bloom-ivory)] text-[var(--bloom-ink)]',
  dark: 'border-white bg-black text-white',
};

export default function CompanyPicker({ value, onSelect, size = 'md', badge = 'bloom' }) {
  const [query, setQuery] = useState('');
  const s = SIZES[size] || SIZES.md;
  const q = query.trim().toLowerCase();
  const total = AIM_COMPANY_GROUPS.reduce((n, group) => n + group.companies.length, 0);
  // Search-first: no query, no list. Matches only appear while typing.
  const groups = !q
    ? []
    : AIM_COMPANY_GROUPS
        .map((group) => ({
          ...group,
          companies: group.companies.filter((c) => c.toLowerCase().includes(q)),
        }))
        .filter((group) => group.companies.length > 0);

  const pill = (company) => {
    const active = value === company;
    return (
      <button
        key={company}
        type="button"
        aria-pressed={active}
        onClick={() => onSelect(company)}
        data-variant={active ? 'primary' : 'secondary'}
        data-no-liquid
        className={`liquid-button relative border text-center font-semibold transition-colors ${s.pill} ${
          active
            ? 'border-transparent bg-white text-black shadow-glow'
            : 'border-white/20 bg-white/10 text-zinc-200 hover:bg-white/15'
        }`}
      >
        {company}
        {active && (
          <motion.span
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className={`absolute flex items-center justify-center rounded-full border shadow ${s.tick} ${BADGES[badge] || BADGES.bloom}`}
          >
            ✓
          </motion.span>
        )}
      </button>
    );
  };

  return (
    <div className={s.wrap}>
      <input
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          // Enter while searching must never submit the surrounding
          // form (Signup code send / Dashboard profile save) or fire
          // Onboarding's Enter-to-continue handler. Enter everywhere
          // else keeps the owner's step-action rule untouched.
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        placeholder="Search companies…"
        aria-label="Search companies"
        autoComplete="off"
        className="w-full rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-white placeholder-zinc-400 outline-none focus:border-white"
      />
      {!q ? (
        <>
          {value && (
            <div>
              <p className={s.tier}>Selected</p>
              <div className={s.grid}>{pill(value)}</div>
            </div>
          )}
          <p className="py-2 text-center text-sm text-zinc-400">
            Type to search {total} companies
          </p>
        </>
      ) : groups.length === 0 ? (
        <p className="py-2 text-center text-sm text-zinc-400">
          No companies match &lsquo;{query.trim()}&rsquo;
        </p>
      ) : (
        groups.map((group) => (
          <div key={group.tier}>
            <p className={s.tier}>{group.tier}</p>
            <div className={s.grid}>{group.companies.map(pill)}</div>
          </div>
        ))
      )}
    </div>
  );
}
