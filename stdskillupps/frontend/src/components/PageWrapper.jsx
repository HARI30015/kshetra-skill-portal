// Instant pages, no fade (owner, 2026-12-13): the old 0.5s fade-out /
// 0.4s fade-in left an empty beige screen between pages on every
// login / sign-up / page change. Content now swaps immediately.
// The wrapper structure and stacking stay the same.
export default function PageWrapper({ children, className = '' }) {
  return (
    <div className={`relative min-h-screen ${className}`}>
      <div className="relative" style={{ zIndex: 1 }}>
        {children}
      </div>
    </div>
  );
}
