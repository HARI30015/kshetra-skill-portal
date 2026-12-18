#!/usr/bin/env python3
"""Local day-by-day simulation of the adaptive planner (no DB, no server).

Covers: a strong student, a student who misses days, a student who
opens the app twice in one day (rollover idempotency), reminder nudges
at 0/1/3/7 missed days, and week order for Google / TCS / McKinsey.

Run:  python3 backend/tests/simulate_planner.py
"""
import datetime
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))

from services.recommender import (  # noqa: E402
    assess_effort,
    build_schedule,
    COMPANY_TIERS,
    evaluate_yesterday,
    generate_adaptive_plan,
    get_daily_tasks_for_today,
    missed_day_streak,
    ordered_topics,
    reminder_nudge,
)

TODAY = datetime.date(2026, 12, 18)


def activity(days_ago_list, tasks=3, problems=5):
    return [
        {"date": (TODAY - datetime.timedelta(days=d)).isoformat(),
         "tasks_completed": tasks, "problems_solved": problems, "login_count": 1}
        for d in days_ago_list
    ]


def show(title, lines):
    print(f"\n=== {title} ===")
    for line in lines:
        print(" ", line)


# --- 1. Strong student: active 6 of last 7 days, 90% tasks done ---
act = activity([1, 2, 3, 4, 5, 6])
effort = assess_effort(act, {"done": 18, "missed": 2}, leetcode_delta=30,
                       year=2, days_left=600, today=TODAY)
profile = {"year": 2, "aim_company": "Google", "target_field": "SWE"}
plan, meta = generate_adaptive_plan(
    profile, {"leetcode_total_solved": 210}, act,
    task_counts={"done": 18, "missed": 2}, leetcode_delta=30)
tasks = get_daily_tasks_for_today(plan, COMPANY_TIERS["Google"], 2, 3,
                                  effort={"mode": meta["effort_mode"]}, aim_name="Google")
show("Strong student (Google, year 2)", [
    f"effort={effort['mode']} pace={meta['daily_pace']}/day status={meta['status']}",
    *[f"task: {t['task_description']}" for t in tasks],
    "week order: " + " -> ".join(s["topic"] for s in build_schedule(14, 2, COMPANY_TIERS["Google"], meta["status"], aim_name="Google", effort=effort)[:8]),
])
assert effort["mode"] == "strong"
assert any("Stretch" in t["task_description"] for t in tasks)

# --- 2. Student who misses days: active once in last 7, 20% done ---
act = activity([6], tasks=1, problems=2)
effort = assess_effort(act, {"done": 2, "missed": 8}, leetcode_delta=0,
                       year=2, days_left=600, today=TODAY)
plan, meta = generate_adaptive_plan(
    profile, {"leetcode_total_solved": 60}, act,
    task_counts={"done": 2, "missed": 8}, leetcode_delta=0)
yesterday_tasks = [
    {"created_at": "2026-12-17T10:00:00", "is_completed": False, "completed_at": None, "topic": "Trees"},
    {"created_at": "2026-12-17T10:00:00", "is_completed": True, "completed_at": "2026-12-17T18:00:00", "topic": "Trees"},
]
ev = evaluate_yesterday(yesterday_tasks, TODAY - datetime.timedelta(days=1))
tasks = get_daily_tasks_for_today(plan, COMPANY_TIERS["Google"], 2, 3,
                                  effort={"mode": meta["effort_mode"], "pace_floor": 2},
                                  aim_name="Google", weak_topic=ev["weak_topic"])
show("Student who misses days (Google, year 2)", [
    f"effort={effort['mode']} pace={meta['daily_pace']}/day yesterday={ev}",
    *[f"task: {t['task_description']}" for t in tasks],
])
assert effort["mode"] == "weak" and ev["verdict"] == "partial"
assert any("catch-up" in t["task_description"] for t in tasks)
assert meta["daily_pace"] < 5

# --- 3. Opens twice in one day: rollover idempotency (fake store) ---
store = {"activity": {}, "tasks": []}


def fake_rollover(day):
    """Mirror of the router's guard: today's row + today's tasks."""
    today_row = store["activity"].get(day.isoformat())
    todays = [t for t in store["tasks"] if t["created_at"][:10] == day.isoformat()]
    if today_row is not None and todays:
        return "already rolled over — reused"
    store["activity"][day.isoformat()] = {"login_count": 1}
    for t in get_daily_tasks_for_today(plan, COMPANY_TIERS["Google"], 2, 3,
                                       effort={"mode": "steady"}, aim_name="Google"):
        store["tasks"].append({**t, "created_at": day.isoformat() + "T09:00:00"})
    return "rolled over — tasks generated"


first = fake_rollover(TODAY)
count_after_first = len(store["tasks"])
second = fake_rollover(TODAY)
show("Opens twice in one day", [
    f"first open: {first} (tasks={count_after_first})",
    f"second open: {second} (tasks={len(store['tasks'])}, duplicates={len(store['tasks']) - count_after_first})",
])
assert len(store["tasks"]) == count_after_first

# --- 4. Reminder nudges at 0 / 1 / 3 / 7 missed days ---
lines = []
for missed in (0, 1, 3, 7):
    act = activity([missed + 1]) if missed else activity([1])
    streak = missed_day_streak(act, TODAY)
    nudge = reminder_nudge(tasks_left=2, tasks_total=5, missed_days=streak)
    lines.append(f"missed={missed}: [{nudge['level']}] {nudge['message']}")
    assert streak == missed, (missed, streak)
show("Reminder nudges", lines)

# --- 5. Week order samples: Google / TCS / McKinsey ---
for name in ("Google", "TCS", "McKinsey"):
    aim = COMPANY_TIERS[name]
    schedule = build_schedule(14, 2, aim, "STEADY", aim_name=name)
    _, meta = generate_adaptive_plan(
        {"year": 2, "aim_company": name}, {"leetcode_total_solved": 100}, activity([1, 2, 3]))
    show(f"Week order — {name} (coding_round={meta['coding_round']})", [
        "ranked topics: " + (", ".join(meta["ranked_topics"]) or "none (non-coding)"),
        "weeks 1-8: " + " -> ".join(f"{s['topic']} ({s['difficulty']})" for s in schedule[:8]),
    ])

print("\nAll simulation checks passed.")
