import { useEffect, useRef, useState } from 'react';

export default function DashboardTabs({ items, label = 'Dashboard sections' }) {
  const ids = items.map((item) => item.id);
  const idsKey = ids.join('|');
  const [activeId, setActiveId] = useState(ids[0] || '');
  // After a click, the clicked option stays selected while the page
  // scrolls to it — the scroll tracker must not override it with
  // whichever section passes by (owner report 2026-12-22: "while
  // clicking options it is showing wrongly selected bar").
  const clickLockUntil = useRef(0);

  useEffect(() => {
    const update = () => {
      if (Date.now() < clickLockUntil.current) return;
      const targets = ids
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      if (!targets.length) return;
      // The selected option is the last section whose top has reached
      // just below the sticky bar — respectively, in page order.
      let current = targets[0].id;
      for (const target of targets) {
        if (target.getBoundingClientRect().top <= 170) current = target.id;
      }
      setActiveId(current);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  // idsKey intentionally captures the section ids, not the caller's array identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  // Each option in the top bar must work respectively (owner request
  // 2026-12-22): clicking scrolls to that exact section, landing
  // below the sticky bar, and that option stays selected. Weekly
  // schedule lives inside the plan, so before a plan exists it falls
  // back to the plan section instead of doing nothing.
  const goTo = (item) => (event) => {
    event.preventDefault();
    setActiveId(item.id);
    clickLockUntil.current = Date.now() + 1500;
    const target =
      document.getElementById(item.id) ||
      (item.id === 'student-weekly-schedule'
        ? document.getElementById('student-plan')
        : null);
    if (!target) return;
    const top = target.getBoundingClientRect().top + window.scrollY - 150;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  };

  return (
    <nav className="dashboard-tabs" aria-label={label}>
      {items.map((item) => (
        <a
          key={item.id}
          href={`#${item.id}`}
          aria-current={activeId === item.id ? 'location' : undefined}
          onClick={goTo(item)}
          className="dashboard-tab"
        >
          {item.label}
        </a>
      ))}
    </nav>
  );
}
