import PageWrapper from './PageWrapper';

// BloomShell — the shared light page shell (PDF §3). It owns only visual
// layout: the ivory bloom canvas and an optional editorial header (kicker /
// serif title / subtitle). It never fetches data and never moves business
// logic. Pages whose layout does not fit the header (the Dashboard hero,
// the centred auth cards) use <PageWrapper className="bloom-page">
// directly instead.
export default function BloomShell({
  children,
  eyebrow,
  title,
  subtitle,
}) {
  return (
    <PageWrapper className="bloom-page">
      <main className="mx-auto w-full max-w-[1440px] px-4 pb-24 pt-28 sm:px-6 lg:px-10">
        {(eyebrow || title || subtitle) && (
          <header className="mb-8 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div>
              {eyebrow && <p className="bloom-kicker mb-3">{eyebrow}</p>}
              {title && <h1 className="bloom-display text-4xl md:text-5xl">{title}</h1>}
              {subtitle && (
                <p className="mt-3 max-w-2xl text-sm leading-6 text-[var(--bloom-muted)]">{subtitle}</p>
              )}
            </div>
          </header>
        )}
        {children}
      </main>
    </PageWrapper>
  );
}
