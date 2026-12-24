import { useCallback, useEffect, useRef, useState } from 'react';
import BloomShell from '../components/BloomShell';
import GlassCard from '../components/GlassCard';
import { useAuth } from '../context/AuthContext';
import { readCache, writeCache, DASHBOARD_CACHE_TTL_MS } from '../cache';
import { getTodayPlan, completeTask, getLecturerTasks, completeLecturerTask } from '../api';

const errMsg = (e, fallback) => {
  const d = e?.response?.data?.detail;
  if (typeof d === 'string' && d) return d;
  return fallback;
};

// Daily task text is a link to do the problems (owner report
// 2026-12-22: "only the text is displaying not the link to do
// problems — make that text to link"). Each topic opens its LeetCode
// problem list; unknown topics open the full problemset.
const TOPIC_LEETCODE_SLUGS = {
  'Arrays & Hashing': 'array',
  'Two Pointers': 'two-pointers',
  'Sliding Window': 'sliding-window',
  Strings: 'string',
  Stack: 'stack',
  'Binary Search': 'binary-search',
  'Linked List': 'linked-list',
  Trees: 'tree',
  Heap: 'heap-priority-queue',
  Tries: 'trie',
  Backtracking: 'backtracking',
  Graphs: 'graph',
  'Dynamic Programming': 'dynamic-programming',
  'System Design': 'design',
};
const taskLink = (task) => {
  const slug = TOPIC_LEETCODE_SLUGS[task?.topic];
  return slug
    ? `https://leetcode.com/problemset/?topicSlugs=${slug}`
    : 'https://leetcode.com/problemset/';
};

// Practice — daily and weekly problems on their own page (owner
// request 2026-12-21: "keep the weekly problems and daily problems in
// another separate slide with side options"). The two cards moved here
// from the Dashboard unchanged: Today's Map (daily tasks + today's
// problems) and This week's problems, switched by the side options.
// Data comes from the same adaptive-planner endpoint (/me/today).
export default function Practice() {
  const { profile } = useAuth();
  const pid = profile?.id;
  const [view, setView] = useState('daily');
  const [lecTasks, setLecTasks] = useState([]);
  useEffect(() => { getLecturerTasks().then(setLecTasks).catch(() => {}); }, []); // daily | weekly

  const [toastMsg, setToastMsg] = useState('');
  const toastTimer = useRef(null);
  const toast = useCallback((msg, ms = 3500) => {
    setToastMsg(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMsg(''), ms);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // ---- Today's Map: today's tasks from the adaptive planner ----
  const [todayTasks, setTodayTasks] = useState([]);
  const [planMeta, setPlanMeta] = useState(null);
  const [todayLoaded, setTodayLoaded] = useState(false);
  const [todayProblems, setTodayProblems] = useState([]);
  const [weekProblems, setWeekProblems] = useState({});
  const [weekInfo, setWeekInfo] = useState(null);
  const [rollover, setRollover] = useState(null);
  const [reminder, setReminder] = useState(null);
  const [notifyState, setNotifyState] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported',
  );

  const applyToday = useCallback((d) => {
    setTodayTasks(d?.tasks || []);
    setPlanMeta(d?.meta || null);
    setTodayProblems(d?.problems?.today || []);
    setRollover(d?.rollover || null);
    setReminder(d?.reminder || null);
    setWeekProblems(d?.problems?.week_problems || {});
    setWeekInfo(
      d?.problems?.week
        ? { week: d.problems.week, topic: d.problems.week_topic, focus: d.problems.focus }
        : null,
    );
  }, []);

  // Paint today's card from cache instantly; loadToday refreshes behind it.
  useEffect(() => {
    if (!pid) return;
    const cached = readCache(pid, 'today', DASHBOARD_CACHE_TTL_MS);
    if (cached) {
      applyToday(cached);
      setTodayLoaded(true);
    }
  }, [pid, applyToday]);

  const loadToday = useCallback(async () => {
    if (!pid) return;
    try {
      const d = await getTodayPlan();
      writeCache(pid, 'today', d);
      applyToday(d);
    } catch {
      // Today card stays hidden until the endpoint answers.
    } finally {
      setTodayLoaded(true);
    }
  }, [pid, applyToday]);

  useEffect(() => {
    loadToday();
  }, [loadToday]);

  const handleCompleteTask = async (id) => {
    try {
      await completeTask(id);
      setTodayTasks((p) => p.filter((t) => t.id !== id));
    } catch (e) {
      toast(errMsg(e, 'Could not mark the task done.'), 4500);
    }
  };

  // Browser reminder (₹0, no push server): permission is asked ONLY on
  // this explicit tap. The notification itself is shown by the service
  // worker; nothing is sent anywhere.
  const showTaskNotification = useCallback(async (left) => {
    try {
      const reg = await navigator.serviceWorker?.ready;
      if (reg?.showNotification) {
        await reg.showNotification('stdskillupps — today\'s plan', {
          body: left > 0 ? `${left} task${left === 1 ? '' : 's'} left today. One small step at a time.` : 'All today\'s tasks are done 🎉',
          tag: 'stdskillupps-daily-plan',
        });
      }
    } catch {
      // Notifications are a bonus; never break the page for them.
    }
  }, []);

  const handleEnableReminders = async () => {
    if (typeof Notification === 'undefined') {
      toast('This browser does not support notifications.', 4500);
      return;
    }
    const permission = await Notification.requestPermission();
    setNotifyState(permission);
    if (permission === 'granted') {
      toast('Reminders on — we\'ll nudge you here, free.');
      showTaskNotification(reminder?.tasks_left ?? todayTasks.length);
    } else {
      toast('No problem — the in-app reminder above still works.', 4500);
    }
  };

  // Already allowed earlier: one gentle notification per day when tasks
  // are still left (checked locally, nothing leaves the device).
  useEffect(() => {
    if (notifyState !== 'granted' || !reminder || reminder.tasks_left <= 0) return;
    const todayKey = `stdskillupps_notified_${new Date().toISOString().slice(0, 10)}`;
    if (localStorage.getItem(todayKey)) return;
    localStorage.setItem(todayKey, '1');
    showTaskNotification(reminder.tasks_left);
  }, [notifyState, reminder, showTaskNotification]);

  const sideOptions = [
    { id: 'daily', label: 'Daily problems', hint: 'Today\'s Map' },
    { id: 'weekly', label: 'Weekly problems', hint: weekInfo ? `Week ${weekInfo.week} · ${weekInfo.topic}` : 'This week' },
  ];

  return (
    <BloomShell
      eyebrow="Practice"
      title="Daily & weekly problems"
      subtitle="Your adaptive plan's problems, on their own page. Pick Daily or Weekly on the side."
    >
      {toastMsg && (
        <div className="mb-4 rounded-lg border border-white/15 bg-white/10 px-4 py-2 text-sm text-white">
          {toastMsg}
        </div>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[220px_1fr]">
        {/* Side options */}
        <div className="flex gap-2 lg:flex-col">
          {sideOptions.map((o) => (
            <button
              key={o.id}
              type="button"
              data-no-liquid
              data-no-glass
              onClick={() => setView(o.id)}
              className={`flex-1 rounded-2xl border px-4 py-3 text-left transition-colors lg:flex-none ${
                view === o.id
                  ? 'border-emerald-500/60 bg-emerald-500/20 text-white'
                  : 'border-white/15 bg-white/5 text-zinc-200 hover:bg-white/10'
              }`}
            >
              <span className="block text-sm font-semibold">{o.label}</span>
              <span className="mt-0.5 block text-xs text-zinc-400">{o.hint}</span>
            </button>
          ))}
        </div>

        <div className="min-w-0">
          {lecTasks.length > 0 && (
            <GlassCard delay={0.03} className="mb-5">
              <div className="p-6">
                <h3 className="bloom-display text-2xl">Tasks from your teacher</h3>
                <div className="mt-3 space-y-2">
                  {lecTasks.map((t) => (
                    <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm">
                      <span>{t.is_completed ? '✅' : '⏳'} <strong>{t.title}</strong>{t.topic ? ` · ${t.topic}` : ''}{t.due_date ? ` · due ${t.due_date}` : ''}{t.description ? <span className="block text-zinc-300">{t.description}</span> : null}</span>
                      {!t.is_completed && (
                        <button type="button" data-no-liquid data-no-glass onClick={async () => { await completeLecturerTask(t.id); setLecTasks((rows) => rows.map((r) => (r.id === t.id ? { ...r, is_completed: true } : r))); }} className="rounded-full border border-white/30 px-3 py-1 text-xs font-semibold">Done</button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </GlassCard>
          )}
          {!todayLoaded && (
            <p className="text-sm text-zinc-300">Loading your problems…</p>
          )}

          {view === 'daily' && todayLoaded && planMeta && (
            <GlassCard delay={0.05}>
              <div className="p-6">
                <div className="flex items-center justify-between">
                  <h3 className="bloom-display text-2xl">
                    Today&apos;s Map → {planMeta?.aim || profile?.aim_company || 'Your Aim'}
                  </h3>
                  <span className="rounded-full border border-emerald-500/40 bg-emerald-500/20 px-3 py-1 text-xs text-emerald-300">
                    {planMeta?.gap_label || 'Syncing'}
                  </span>
                </div>
                {rollover?.updated_today && (
                  <p className="mt-2 text-xs text-zinc-400">
                    Plan updated today · LeetCode{' '}
                    {rollover.leetcode_linked
                      ? rollover.leetcode_delta != null
                        ? `+${rollover.leetcode_delta} since last check`
                        : 'score kept from last sync'
                      : '—'}
                    {rollover.yesterday?.verdict === 'done' && ' · Yesterday: all done ✓'}
                    {rollover.yesterday?.verdict === 'partial' && ` · Yesterday: ${rollover.yesterday.done} done, ${rollover.yesterday.missed} carried over`}
                    {rollover.yesterday?.verdict === 'missed' && ' · Yesterday carried over — lighter today'}
                  </p>
                )}
                {rollover?.changes && (rollover.changes.gap_closed > 0 || rollover.changes.pace_before !== rollover.changes.pace_now || rollover.changes.trend) && (
                  <p className="mt-1 text-xs text-zinc-400">
                    Updated plan from your performance
                    {rollover.changes.gap_closed > 0 && ` · gap closed by ${rollover.changes.gap_closed}`}
                    {rollover.changes.pace_before && rollover.changes.pace_before !== rollover.changes.pace_now
                      && ` · pace ${rollover.changes.pace_before} → ${rollover.changes.pace_now}/day`}
                    {rollover.changes.trend && ` · trend ${rollover.changes.trend}`}
                    {rollover.changes.verdict && ` · ${rollover.changes.verdict.replace('-', ' ')}`}
                  </p>
                )}
                {reminder?.message && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2">
                    <p className="text-sm text-zinc-200">{reminder.message}</p>
                    {notifyState === 'default' && (
                      <button
                        type="button"
                        data-no-liquid
                        data-no-glass
                        onClick={handleEnableReminders}
                        className="shrink-0 rounded-full border border-emerald-500/50 bg-emerald-500/20 px-3 py-1 text-xs text-emerald-300 hover:bg-emerald-500/30"
                      >
                        Remind me
                      </button>
                    )}
                  </div>
                )}
                {todayTasks.length > 0 ? (
                  <ul className="mt-4 space-y-3">
                    {todayTasks.map((t) => (
                      <li key={t.id} className="flex items-center justify-between rounded-lg border border-white/10 bg-white/5 p-3">
                        <div>
                          <a href={taskLink(t)} target="_blank" rel="noreferrer" className="font-semibold text-sky-100 hover:text-white hover:underline">
                            {t.task_description} ↗
                          </a>
                          <p className="text-sm text-gray-400">Week {t.week} · {t.topic} · tap to open problems</p>
                        </div>
                        <button
                          type="button"
                          data-no-liquid
                          data-no-glass
                          onClick={() => handleCompleteTask(t.id)}
                          className="rounded-full border border-emerald-500/50 bg-emerald-500/20 px-4 py-2 text-emerald-300 hover:bg-emerald-500/30"
                        >
                          Done
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-4 text-sm text-zinc-300">All today&apos;s tasks are done 🎉</p>
                )}
                {todayProblems.length > 0 && (
                  <div className="mt-5 border-t border-white/10 pt-4">
                    <p className="text-sm font-semibold text-white">
                      Today&apos;s problems · {weekInfo?.topic || ''}
                    </p>
                    <ul className="mt-3 space-y-2">
                      {todayProblems.map((p) => (
                        <li key={`${p.platform}-${p.title}`} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2">
                          <a href={p.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-sky-100 hover:text-white hover:underline">
                            {p.title}
                          </a>
                          <span className="shrink-0 rounded-full border border-white/20 px-2 py-0.5 text-xs text-zinc-300">{p.platform}</span>
                          <span className="shrink-0 rounded-full border border-white/20 px-2 py-0.5 text-xs text-zinc-300">{p.difficulty}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </GlassCard>
          )}

          {view === 'daily' && todayLoaded && !planMeta && (
            <p className="text-sm text-zinc-300">
              Your plan is still being built — open the Dashboard once and come back here.
            </p>
          )}

          {view === 'weekly' && todayLoaded && weekInfo && Object.keys(weekProblems).length > 0 && (
            <GlassCard delay={0.05} tone="lavender">
              <div className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="bloom-display text-2xl">
                    This week&apos;s problems · Week {weekInfo.week} · {weekInfo.topic}
                  </h3>
                  {weekInfo.focus && (
                    <span className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/20 px-3 py-1 text-xs text-amber-300">
                      Focus week for {planMeta?.aim || 'your placement'}
                    </span>
                  )}
                </div>
                <div className="mt-4 space-y-4">
                  {['1', '2', '3', '4', '5', '6'].map((day, i) => (
                    <div key={day}>
                      <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i]}
                      </p>
                      <ul className="mt-2 space-y-2">
                        {(weekProblems[day] || []).map((p) => (
                          <li key={`${p.platform}-${p.title}`} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/5 px-3 py-2">
                            <a href={p.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-medium text-sky-100 hover:text-white hover:underline">
                              {p.title}
                            </a>
                            <span className="shrink-0 rounded-full border border-white/20 px-2 py-0.5 text-xs text-zinc-300">{p.platform}</span>
                            <span className="shrink-0 rounded-full border border-white/20 px-2 py-0.5 text-xs text-zinc-300">{p.difficulty}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            </GlassCard>
          )}

          {view === 'weekly' && todayLoaded && !(weekInfo && Object.keys(weekProblems).length > 0) && (
            <p className="text-sm text-zinc-300">
              No weekly problems yet — they appear once your plan is generated on the Dashboard.
            </p>
          )}
        </div>
      </div>
    </BloomShell>
  );
}
