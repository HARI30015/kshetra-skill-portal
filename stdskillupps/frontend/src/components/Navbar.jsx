import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  animate,
  motion,
  AnimatePresence,
  useMotionValue,
  useReducedMotion,
  useTransform,
  useVelocity,
} from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import Avatar from './Avatar';

const linkBase =
  'rounded-lg px-4 py-2 text-sm font-medium transition-colors duration-200';

// Desktop tabs: same as linkBase but WITHOUT its rounding, so the active pill
// (rounded-full) and the inactive tab (rounded-lg) each carry their own corner
// radius. Two radius classes on one element would be decided by CSS order, and
// Tailwind emits rounded-lg after rounded-full, so the pill would not be round.
const linkShape = linkBase.replace('rounded-lg ', '');

// Warm a destination page's chunk on hover / focus / touch, before the tap.
// Same module paths App.jsx lazy-loads, so the browser reuses the same chunks.
// Fire-and-forget: never blocks navigation, never shows a loader.
const PAGE_LOADERS = {
  '/dashboard': () => import('../pages/Dashboard'),
  '/placements': () => import('../pages/Placements'),
  '/lecturer': () => import('../pages/LecturerDashboard'),
  '/login': () => import('../pages/Login'),
  '/signup': () => import('../pages/Signup'),
};
const prefetchProps = (to) => {
  const run = () => {
    try {
      PAGE_LOADERS[to]?.().catch(() => {});
    } catch {
      /* prefetch is best-effort */
    }
  };
  return { onMouseEnter: run, onFocus: run, onTouchStart: run };
};

// Ember orb — the Instagram reel "Ember Nav" by @shardloop, adapted to a
// vertical sidebar. One glossy amber sphere springs between nav rows. It
// stretches along the direction of travel while moving and snaps back to a
// circle at rest, a blurred amber halo travels with it so the bar seems to
// bulge around the orb, and the orb can be grabbed and dragged to the
// nearest row, which navigates there. The orb is positioned by a single
// motion value (the centre of the active row, measured live), so the spring
// and the velocity stretch drive the same value. The drag is manual pointer
// handling, not Framer's drag gesture: two live checks showed Framer's drag
// never moved the orb at all, so the orb now follows the pointer 1:1 on
// pointermove and snaps to the nearest row on release.
const EMBER_ORB_SIZE = 20; // Same size as the row icons (owner's call, 2026-12-01).
const EMBER_ORB_SPRING = { type: 'spring', stiffness: 480, damping: 23, mass: 0.7 };

function useEmberOrb({ items, activeTo, draggable, enabled = true, onNavigate }) {
  const containerRef = useRef(null);
  const itemRefs = useRef([]);
  const y = useMotionValue(0);
  const reducedMotion = useReducedMotion();
  const yVelocity = useVelocity(y);
  // Reel stretch: ~15-25% wider along the travel axis while moving.
  const scaleY = useTransform(
    yVelocity,
    [-1400, 0, 1400],
    reducedMotion ? [1, 1, 1] : [1.22, 1, 1.22],
  );
  const scaleX = useTransform(
    yVelocity,
    [-1400, 0, 1400],
    reducedMotion ? [1, 1, 1] : [0.86, 1, 0.86],
  );
  const animRef = useRef(null);
  const readyRef = useRef(false);
  const [visible, setVisible] = useState(false);

  const centresRef = useRef([]);
  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return [];
    const top = container.getBoundingClientRect().top;
    const centres = itemRefs.current.map((el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.top - top + r.height / 2;
    });
    centresRef.current = centres;
    return centres;
  }, []);

  const activeIndex = items.findIndex((it) => it.to === activeTo);

  const goToIndex = useCallback((index, instant = false) => {
    const centre = centresRef.current[index];
    if (centre == null) return;
    const target = centre - EMBER_ORB_SIZE / 2;
    animRef.current?.stop();
    if (instant || reducedMotion) y.set(target);
    else animRef.current = animate(y, target, EMBER_ORB_SPRING);
  }, [reducedMotion, y]);

  // Keep the orb on the active row whenever the route, the list, or the
  // panel visibility changes. First placement is instant (no slide from
  // the top); later moves spring.
  useEffect(() => {
    if (!enabled) {
      readyRef.current = false;
      setVisible(false);
      return undefined;
    }
    const centres = measure();
    if (activeIndex < 0 || centres[activeIndex] == null) {
      setVisible(false);
      return undefined;
    }
    setVisible(true);
    const instant = !readyRef.current;
    // Re-measure after paint so the first placement uses final layout.
    const raf = requestAnimationFrame(() => {
      measure();
      goToIndex(activeIndex, instant);
      readyRef.current = true;
    });
    return () => cancelAnimationFrame(raf);
  }, [activeIndex, enabled, goToIndex, items.length, measure]);

  // Re-measure on resize so the orb stays centred on its row. Never
  // reposition while the user is dragging the orb.
  useEffect(() => {
    if (!enabled) return undefined;
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (draggingRef.current) return;
      measure();
      if (activeIndex >= 0) goToIndex(activeIndex, true);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeIndex, enabled, goToIndex, measure]);

  const setItemRef = useCallback((index) => (el) => {
    itemRefs.current[index] = el;
  }, []);

  // Manual drag: the orb follows the pointer 1:1 while held, then snaps to
  // the nearest row and navigates there on release.
  const dragStateRef = useRef(null);
  const draggingRef = useRef(false);

  const clampY = useCallback((value) => {
    const centres = centresRef.current.filter((c) => c != null);
    if (centres.length === 0) return value;
    const min = Math.min(...centres) - EMBER_ORB_SIZE / 2;
    const max = Math.max(...centres) - EMBER_ORB_SIZE / 2;
    return Math.max(min, Math.min(max, value));
  }, []);

  const snapToNearest = useCallback(() => {
    const centres = centresRef.current;
    const currentCentre = y.get() + EMBER_ORB_SIZE / 2;
    let best = -1;
    let bestDist = Infinity;
    centres.forEach((c, i) => {
      if (c == null) return;
      const d = Math.abs(c - currentCentre);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    if (best < 0) return;
    goToIndex(best);
    if (items[best] && items[best].to !== activeTo) onNavigate?.(items[best].to);
  }, [activeTo, goToIndex, items, onNavigate, y]);

  const handleOrbPointerDown = useCallback((e) => {
    if (!draggable) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {
      /* pointer capture is best-effort */
    }
    animRef.current?.stop();
    draggingRef.current = true;
    dragStateRef.current = { startClientY: e.clientY, startY: y.get() };
  }, [draggable, y]);

  const handleOrbPointerMove = useCallback((e) => {
    const drag = dragStateRef.current;
    if (!drag) return;
    y.set(clampY(drag.startY + (e.clientY - drag.startClientY)));
  }, [clampY, y]);

  const endOrbDrag = useCallback(() => {
    if (!dragStateRef.current) return;
    dragStateRef.current = null;
    draggingRef.current = false;
    snapToNearest();
  }, [snapToNearest]);

  const orbProps = draggable
    ? {
        onPointerDown: handleOrbPointerDown,
        onPointerMove: handleOrbPointerMove,
        onPointerUp: endOrbDrag,
        onPointerCancel: endOrbDrag,
      }
    : {};

  return { containerRef, setItemRef, y, scaleX, scaleY, visible, orbProps };
}


const NAV_ICONS = {
  Dashboard: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></svg>,
  Placements: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 8.5h16v10.25A1.25 1.25 0 0 1 18.75 20H5.25A1.25 1.25 0 0 1 4 18.75V8.5Z" /><path d="M8 8.5V6.75A1.75 1.75 0 0 1 9.75 5h4.5A1.75 1.75 0 0 1 16 6.75V8.5M4 12h16M10 12v1.5h4V12" /></svg>,
  Students: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="9" cy="8" r="3" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0M15 5.5a3 3 0 0 1 0 5.8M16 14.2a5.5 5.5 0 0 1 4.5 4.8" /></svg>,
};

export default function Navbar() {
  const { isAuthenticated, role, logout, profile, loading } = useAuth();
  const navigate = useNavigate();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const location = useLocation();
  const links = useMemo(() => {
    if (!isAuthenticated) return [];
    if (role === 'lecturer') {
      return [
        { to: '/lecturer', label: 'Students' },
        { to: '/placements', label: 'Placements' },
      ];
    }
    return [
      { to: '/dashboard', label: 'Dashboard' },
      { to: '/practice', label: 'Practice' },
      { to: '/placements', label: 'Placements' },
    ];
  }, [isAuthenticated, role]);

  // Auth is still resolving and no session is known yet: the sidebar
  // must not guess. Rendering the signed-out rows here made them flash
  // for a second on every signed-in dashboard load, then flip to
  // Dashboard/Placements/Logout (owner report, 2026-12-10). While
  // unknown, render neutral placeholder rows; signed-out rows appear
  // only once loading finishes with no session.
  const authUnknown = loading && !isAuthenticated;

  // The rows the orb can rest on: the nav links plus Sign in and Get
  // started when signed out. The avatar and Logout are actions, not
  // destinations the orb travels between. No orb while auth is unknown.
  const orbItems = useMemo(
    () => (isAuthenticated
      ? links
      : authUnknown
        ? []
        : [...links, { to: '/login', label: 'Sign in' }, { to: '/signup', label: 'Get started' }]),
    [isAuthenticated, authUnknown, links],
  );

  const desktopOrb = useEmberOrb({
    items: orbItems,
    activeTo: location.pathname,
    draggable: true,
    onNavigate: (to) => navigate(to),
  });
  const mobileOrb = useEmberOrb({
    items: orbItems,
    activeTo: location.pathname,
    draggable: false,
    enabled: menuOpen,
    onNavigate: (to) => { setMenuOpen(false); navigate(to); },
  });

  const handleLogout = async () => {
    setLeaving(true);
    // No artificial wait (owner's rule, 2026-10-23): a normal single
    // click acts instantly.
    await logout();
    setConfirmOpen(false);
    setLeaving(false);
    // Owner's flow (2026-10-23): after logout, go to the Login page,
    // not the landing page.
    navigate('/login', { replace: true });
  };

  return (
    <>
      {/* Mobile menu backdrop: while the menu is open, a tap anywhere outside
          it closes it instead of being swallowed by the menu panel. It is a
          sibling of the header (z-30 < the header's z-40), fully transparent. */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-30 md:hidden"
          onClick={() => setMenuOpen(false)}
          aria-hidden="true"
        />
      )}
      <motion.header
        initial={{ y: -70, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        className="fixed inset-x-0 top-0 z-40 md:inset-y-0 md:left-0 md:right-auto md:w-auto"
      >
        <div className="mx-auto h-full max-w-7xl px-4 pt-4 md:p-4">
          <nav className={`glass sidebar-glass flex items-center justify-between px-4 py-3 sm:px-6 md:h-full md:flex-col md:items-stretch md:justify-start md:px-2 md:py-4 ${sidebarExpanded ? 'sidebar-expanded' : 'sidebar-collapsed'}`}>
            <Link to="/" className="flex items-center gap-2">
              {/* Logo: a thin white rocket on a curved orbit with two tiny stars,
                  on a black tile. Inline SVG, white only. */}
              <motion.div
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/70 bg-black shadow-glow"
              >
                <svg viewBox="0 0 48 48" width="28" height="28" fill="none" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M 9 37 C 10 22 20 10 30 11 C 37 12 40 22 38 37" strokeWidth="1.5" />
                  <g transform="rotate(45 24 24)">
                    <path d="M 24 5 C 27 11 28.5 17 28.5 23 C 28.5 27 26.5 30 24 31.5 C 21.5 30 19.5 27 19.5 23 C 19.5 17 21 11 24 5 Z" />
                    <path d="M 24 10 L 24 27" strokeWidth="1.1" />
                    <path d="M 20.5 25 L 13.5 30.5 Q 17.5 29.5 20.5 27.5 Z" />
                    <path d="M 27.5 25 L 34.5 30.5 Q 30.5 29.5 27.5 27.5 Z" />
                  </g>
                  <path d="M 10 7.5 L 10.9 10.1 L 13.5 11 L 10.9 11.9 L 10 14.5 L 9.1 11.9 L 6.5 11 L 9.1 10.1 Z" fill="#fff" stroke="none" />
                  <path d="M 38 34.5 L 38.9 37.1 L 41.5 38 L 38.9 38.9 L 38 41.5 L 37.1 38.9 L 34.5 38 L 37.1 37.1 Z" fill="#fff" stroke="none" />
                </svg>
              </motion.div>
              <span className="sidebar-label text-lg font-extrabold tracking-tight text-[var(--bloom-ink)]">
                std<span className="sidebar-wordmark-gradient">skillupps</span>
              </span>
            </Link>
            <button
              type="button"
              data-no-glass
              data-no-liquid
              className="sidebar-toggle hidden h-9 w-9 shrink-0 items-center justify-center text-[var(--bloom-muted)] transition hover:text-[var(--bloom-ink)] md:inline-flex"
              onClick={() => setSidebarExpanded((open) => !open)}
              aria-label={sidebarExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
              aria-expanded={sidebarExpanded}
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d={sidebarExpanded ? 'M15 6 9 12l6 6' : 'm9 6 6 6-6 6'} strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            <div ref={desktopOrb.containerRef} className="relative hidden items-center gap-1 md:mt-10 md:flex md:flex-col md:items-stretch md:gap-2">
              {authUnknown ? (
                <>
                  {/* Neutral placeholder rows while auth resolves: same
                      size/spacing as real rows, no labels, so the layout
                      does not jump when the real rows appear. */}
                  {[0, 1].map((i) => (
                    <div
                      key={i}
                      aria-hidden="true"
                      className={`sidebar-link ${linkShape} liquid-nav-link pointer-events-none`}
                    >
                      <span className="sidebar-icon h-5 w-5 shrink-0" />
                      <span className="sidebar-label liquid-nav-label">&nbsp;</span>
                    </div>
                  ))}
                </>
              ) : (
                <>
              {links.map((l, i) => (
                <NavLink
                  key={l.to}
                  ref={desktopOrb.setItemRef(i)}
                  to={l.to}
                  {...prefetchProps(l.to)}
                  title={!sidebarExpanded ? l.label : undefined}
                  className={({ isActive }) =>
                    `sidebar-link ${linkShape} liquid-nav-link ${isActive ? 'liquid-nav-link--active' : ''}`
                  }
                >
                  <span className="sidebar-icon h-5 w-5 shrink-0">{NAV_ICONS[l.label]}</span>
                  <span className="sidebar-label liquid-nav-label">{l.label}</span>
                </NavLink>
              ))}
              {!isAuthenticated ? (
                <>
                  <NavLink
                    to="/login"
                    ref={desktopOrb.setItemRef(links.length)}
                    {...prefetchProps('/login')}
                    title={!sidebarExpanded ? 'Sign in' : undefined}
                    className={({ isActive }) =>
                      `sidebar-link ${linkShape} liquid-nav-link ${isActive ? 'liquid-nav-link--active' : ''}`
                    }
                  >
                    <span className="sidebar-icon h-5 w-5 shrink-0">{NAV_ICONS.Dashboard}</span>
                    <span className="sidebar-label liquid-nav-label">Sign in</span>
                  </NavLink>
                  <Link to="/signup" {...prefetchProps('/signup')}>
                    <motion.span
                      ref={desktopOrb.setItemRef(links.length + 1)}
                      data-variant="primary"
                      whileTap={{ scale: 0.98 }}
                      transition={{ duration: 0.08 }}
                      title={!sidebarExpanded ? 'Get started' : undefined}
                      className="liquid-button sidebar-cta inline-flex min-h-11 items-center rounded-full px-4 py-2 text-sm font-semibold text-black"
                    >
                      <span className="sidebar-icon h-5 w-5 shrink-0">{NAV_ICONS.Placements}</span>
                      <span className="sidebar-label">Get started</span>
                    </motion.span>
                  </Link>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    aria-label="Open profile settings"
                    onClick={() => navigate('/dashboard#student-profile')}
                    className="sidebar-avatar h-11 w-11 shrink-0 self-center rounded-full p-0 focus:outline-none focus:ring-2 focus:ring-white/70"
                  >
                    <Avatar name={profile?.full_name} email={profile?.email} avatarPath={profile?.avatar_path} size={sidebarExpanded ? 44 : 56} />
                  </button>
                  <motion.button
                    data-variant="secondary"
                    data-no-glass
                    data-no-liquid
                    whileTap={{ scale: 0.98 }}
                    transition={{ duration: 0.08 }}
                    onClick={() => setConfirmOpen(true)}
                    title={!sidebarExpanded ? 'Logout' : undefined}
                    className="liquid-button sidebar-logout inline-flex min-h-11 items-center rounded-full px-4 py-2 text-sm font-semibold text-[var(--bloom-ink)] transition"
                  >
                    <span className="sidebar-icon h-5 w-5 shrink-0">{NAV_ICONS.Students}</span>
                    <span className="sidebar-label">Logout</span>
                  </motion.button>
                </>
              )}
                </>
              )}
              {/* The orb renders LAST on purpose: it shares the rows' paint
                  layer, so tree order decides what is on top. Rendered first
                  it sat underneath the rows and the row swallowed every
                  pointer event, so the drag never started. Rendered last it
                  sits above the row backgrounds (still below the icons,
                  which are z-index 1) and the grab reaches it. */}
              {desktopOrb.visible && (
                <motion.span
                  className="liquid-nav-orb-wrap"
                  style={{ y: desktopOrb.y, scaleX: desktopOrb.scaleX, scaleY: desktopOrb.scaleY }}
                  aria-hidden="true"
                >
                  <span className="liquid-nav-bulge" />
                  <span className="liquid-nav-orb" {...desktopOrb.orbProps} />
                </motion.span>
              )}
            </div>

            {/* Mobile: avatar + menu toggle */}
            <div className="flex items-center gap-2 md:hidden">
              {isAuthenticated && (
                <button
                  type="button"
                  aria-label="Open profile settings"
                  onClick={() => navigate('/dashboard#student-profile')}
                  className="rounded-full focus:outline-none focus:ring-2 focus:ring-white/70"
                >
                  <Avatar name={profile?.full_name} email={profile?.email} avatarPath={profile?.avatar_path} size={32} />
                </button>
              )}
              <button
                data-variant="ghost"
                className="liquid-button rounded-lg p-2 text-[var(--bloom-ink)] hover:bg-[rgba(21,33,59,0.06)]"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="Toggle menu"
              >
                <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={menuOpen ? 'M6 18L18 6M6 6l12 12' : 'M4 6h16M4 12h16M4 18h16'} />
                </svg>
              </button>
            </div>
          </nav>

          <AnimatePresence>
            {menuOpen && (
              <motion.div
                ref={mobileOrb.containerRef}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="glass sidebar-glass relative mt-2 overflow-hidden p-2 md:hidden"
              >
                {authUnknown ? (
                  <>
                    {[0, 1].map((i) => (
                      <div
                        key={i}
                        aria-hidden="true"
                        className="liquid-nav-link liquid-nav-link--mobile pointer-events-none"
                      >
                        <span className="sidebar-label liquid-nav-label">&nbsp;</span>
                      </div>
                    ))}
                  </>
                ) : (
                  <>
                {links.map((l, i) => (
                  <NavLink
                    key={l.to}
                    ref={mobileOrb.setItemRef(i)}
                    to={l.to}
                    {...prefetchProps(l.to)}
                    onClick={() => setMenuOpen(false)}
                    className={({ isActive }) =>
                      `liquid-nav-link liquid-nav-link--mobile ${isActive ? 'liquid-nav-link--active' : ''}`
                    }
                  >
                    <span className="sidebar-label liquid-nav-label">{l.label}</span>
                  </NavLink>
                ))}
                {!isAuthenticated ? (
                  <>
                    <NavLink
                      to="/login"
                      ref={mobileOrb.setItemRef(links.length)}
                      {...prefetchProps('/login')}
                      onClick={() => setMenuOpen(false)}
                      className={({ isActive }) =>
                        `liquid-nav-link liquid-nav-link--mobile ${isActive ? 'liquid-nav-link--active' : ''}`
                      }
                    >
                      <span className="sidebar-label liquid-nav-label">Sign in</span>
                    </NavLink>
                    <NavLink
                      to="/signup"
                      ref={mobileOrb.setItemRef(links.length + 1)}
                      {...prefetchProps('/signup')}
                      onClick={() => setMenuOpen(false)}
                      data-variant="primary"
                      className="liquid-button block rounded-lg px-4 py-2.5 text-sm font-semibold text-black"
                    >
                      Get started
                    </NavLink>
                  </>
                ) : (
                  <button
                    data-variant="ghost"
                    onClick={() => {
                      setMenuOpen(false);
                      setConfirmOpen(true);
                    }}
                    className="liquid-button block w-full rounded-lg px-4 py-2.5 text-left text-sm font-medium text-[var(--bloom-ink)]"
                  >
                    Logout
                  </button>
                )}
                  </>
                )}
                {/* Orb renders last, same reason as desktop: it must sit
                    above the rows to be seen and grabbed, not under them. */}
                {mobileOrb.visible && (
                  <motion.span
                    className="liquid-nav-orb-wrap liquid-nav-orb-wrap--mobile"
                    style={{ y: mobileOrb.y, scaleX: mobileOrb.scaleX, scaleY: mobileOrb.scaleY }}
                    aria-hidden="true"
                  >
                    <span className="liquid-nav-orb" {...mobileOrb.orbProps} />
                  </motion.span>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.header>

      {/* Animated logout confirmation */}
      <AnimatePresence>
        {confirmOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
            onClick={() => !leaving && setConfirmOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.85, y: 30 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 20 }}
              transition={{ type: 'spring', stiffness: 300, damping: 26 }}
              onClick={(e) => e.stopPropagation()}
              className="glass-strong w-full max-w-sm p-8 text-center"
            >
              {leaving ? (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  className="flex flex-col items-center gap-4 py-4"
                >
                  <motion.div
                    className="h-12 w-12 rounded-full border-[3px] border-transparent border-t-white border-r-white"
                    animate={{ rotate: 360 }}
                    transition={{ repeat: Infinity, duration: 0.8, ease: 'linear' }}
                  />
                  <p className="text-sm text-zinc-300">Signing you out…</p>
                </motion.div>
              ) : (
                <>
                  <motion.div
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    transition={{ type: 'spring', stiffness: 300, damping: 18, delay: 0.1 }}
                    className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-white/20 text-2xl"
                  >
                    👋
                  </motion.div>
                  <h3 className="text-xl font-bold text-white">Log out?</h3>
                  <p className="mt-2 text-sm text-zinc-300">
                    You'll need to sign in again to track your progress.
                  </p>
                  <div className="mt-6 flex gap-3">
                    <motion.button
                      data-variant="secondary"
                      whileTap={{ scale: 0.98 }}
                      transition={{ duration: 0.08 }}
                      onClick={() => setConfirmOpen(false)}
                      className="liquid-button flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold text-white"
                    >
                      Stay
                    </motion.button>
                    <motion.button
                      data-variant="primary"
                      whileTap={{ scale: 0.98 }}
                      transition={{ duration: 0.08 }}
                      onClick={handleLogout}
                      className="liquid-button flex-1 rounded-xl px-4 py-2.5 text-sm font-semibold text-black"
                    >
                      Log out
                    </motion.button>
                  </div>
                </>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
