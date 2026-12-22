"""Recommendation generation endpoints (adaptive, key-free).

The plan generator is deterministic and rule-based: no LLM, no paid
keys. POST /generate/{profile_id} rebuilds the plan from the student's
live LeetCode score, aim company and last-7-days activity; the dashboard
Regenerate button calls it.

Daily rollover (default, no button press): the first GET /me/today of
each IST day re-fetches the profile + LeetCode stats (a failed fetch
never overwrites stored stats with zeros), re-checks yesterday's tasks
(done / missed / partial), upserts daily_activity, recalculates the
plan and generates today's tasks. It is lazy (runs when the student
opens the app — no cron, no always-on server) and idempotent: a second
open the same IST day reuses today's activity row and tasks and never
duplicates them.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from supabase import Client

from deps import get_current_profile, get_supabase, self_or_lecturer
from services.leetcode import fetch_leetcode_stats
from services.recommender import (
    COMPANY_TIERS,
    FOUNDATION_TOPICS,
    current_week_for,
    evaluate_yesterday,
    generate_adaptive_plan,
    get_daily_tasks_for_today,
    missed_day_streak,
    reminder_nudge,
    today_ist,
    week_topic_for,
)
from services.problem_bank import TOPIC_LIST, today_problems, week_problems
from shaping import recommendation_out

router = APIRouter(prefix="/recommendations", tags=["recommendations"])


def _load_activity(db: Client, profile_id: str, days: int = 7) -> list[dict]:
    """Last N days of daily_activity. Empty list when the table is not
    there yet (migration pending) — the plan still generates."""
    since = (today_ist() - timedelta(days=days)).isoformat()
    try:
        resp = (
            db.table("daily_activity")
            .select("*")
            .eq("profile_id", profile_id)
            .gte("date", since)
            .execute()
        )
    except Exception:
        return []
    return resp.data or []


def _load_stats(db: Client, profile_id: str) -> dict:
    try:
        resp = db.table("student_stats").select("*").eq("profile_id", profile_id).single().execute()
        return resp.data or {}
    except Exception:
        return {}


def _load_recent_tasks(db: Client, profile_id: str, days: int = 8) -> list[dict]:
    since = (today_ist() - timedelta(days=days)).isoformat()
    try:
        return (
            db.table("plan_tasks")
            .select("*")
            .eq("profile_id", profile_id)
            .gte("created_at", since)
            .order("created_at")
            .execute()
            .data
            or []
        )
    except Exception:
        return []


def _task_counts(tasks: list[dict], today) -> dict:
    """Done vs missed in the last 7 days (missed = still open, created
    before today)."""
    week_ago = (today - timedelta(days=7)).isoformat()
    done = missed = 0
    for t in tasks:
        created = str(t.get("created_at") or "")[:10]
        completed = str(t.get("completed_at") or "")[:10]
        if t.get("is_completed") and completed >= week_ago:
            done += 1
        elif not t.get("is_completed") and created and created < today.isoformat():
            missed += 1
    return {"done": done, "missed": missed}


def _upsert_activity(db, profile_id: str, date_iso: str, fields: dict) -> None:
    """Insert-or-update the UNIQUE(profile_id, date) daily_activity row."""
    try:
        existing = (
            db.table("daily_activity").select("*")
            .eq("profile_id", profile_id).eq("date", date_iso).execute().data or []
        )
    except Exception:
        existing = []
    try:
        if existing:
            db.table("daily_activity").update(fields).eq("profile_id", profile_id).eq("date", date_iso).execute()
        else:
            db.table("daily_activity").insert(
                {"profile_id": profile_id, "date": date_iso,
                 "problems_solved": 0, "tasks_completed": 0, "login_count": 0, **fields}
            ).execute()
    except Exception:
        pass


def _refresh_leetcode(db, profile: dict, stats: dict) -> tuple[dict, int | None, bool]:
    """Re-fetch LeetCode stats. Returns (stats, delta, linked).

    A failed fetch keeps the stored stats untouched — never zeros.
    """
    username = (profile.get("leetcode_username") or "").strip()
    if not username:
        return stats, None, False
    fetched = fetch_leetcode_stats(username)
    if fetched.pop("error", None):
        return stats, None, True
    stored_total = int(stats.get("leetcode_total_solved") or 0)
    delta = max(0, int(fetched["total"]) - stored_total)
    row = {
        "profile_id": profile["id"],
        "leetcode_total_solved": fetched["total"],
        "leetcode_easy": fetched["easy"],
        "leetcode_medium": fetched["medium"],
        "leetcode_hard": fetched["hard"],
        "language_stats": fetched["language_stats"],
    }
    try:
        db.table("student_stats").upsert(row).execute()
    except Exception:
        pass
    return {**stats, **row}, delta, True


def _refresh_today_tasks(db, profile_id, plan_text, aim_name, year, weeks_total, created_at,
                         effort=None, weak_topic=None):
    """Rebuild today's task list. Missed work CARRIES FORWARD: only
    incomplete tasks older than 7 days are dropped; today's list is
    added only when none exists yet today (idempotent per IST day)."""
    today = today_ist()
    week_ago = (today - timedelta(days=7)).isoformat()
    try:
        db.table("plan_tasks").delete().eq("profile_id", profile_id).eq("is_completed", False).lt("created_at", week_ago).execute()
    except Exception:
        pass
    try:
        existing = (
            db.table("plan_tasks")
            .select("id")
            .eq("profile_id", profile_id)
            .gte("created_at", today.isoformat())
            .execute()
            .data
            or []
        )
    except Exception:
        existing = []
    if existing:
        return
    aim = COMPANY_TIERS.get(aim_name) or COMPANY_TIERS["TCS Ninja"]
    current_week = current_week_for(created_at, weeks_total)
    for t in get_daily_tasks_for_today(plan_text, {**aim, "aim": aim_name}, year, current_week,
                                       effort=effort, aim_name=aim_name, weak_topic=weak_topic):
        try:
            db.table("plan_tasks").insert({**t, "profile_id": profile_id}).execute()
        except Exception:
            pass


@router.post("/generate/{profile_id}")
def generate_recommendation(
    profile_id: str,
    profile: dict = Depends(get_current_profile),
    db: Client = Depends(get_supabase),
):
    self_or_lecturer(profile_id, profile)

    # .single() raises (PGRST116) when no row matches — convert to 404
    # instead of letting it surface as a 500. Same for student_stats below.
    try:
        prof_resp = db.table("profiles").select("*").eq("id", profile_id).single().execute()
    except Exception:
        raise HTTPException(status_code=404, detail="Profile not found") from None
    target = prof_resp.data
    if target is None:
        raise HTTPException(status_code=404, detail="Profile not found")

    with ThreadPoolExecutor(max_workers=3) as pool:
        stats_f = pool.submit(_load_stats, db, profile_id)
        activity_f = pool.submit(_load_activity, db, profile_id)
        tasks_f = pool.submit(_load_recent_tasks, db, profile_id)
        stats = stats_f.result()
        activity = activity_f.result()
        recent_tasks = tasks_f.result()
    plan_text, meta = generate_adaptive_plan(
        target, stats, activity, task_counts=_task_counts(recent_tasks, today_ist())
    )

    row = {
        "profile_id": profile_id,
        "year": meta["year"],
        "recommended_languages": meta["recommended_languages"],
        "focus_areas": meta["focus_areas"],
        "plan": plan_text,
    }
    inserted = db.table("recommendations").insert(row).execute()
    created = inserted.data[0] if inserted.data else row
    _refresh_today_tasks(
        db, profile_id, plan_text, meta["aim"], meta["year"], meta["weeks_left"],
        created.get("created_at"),
        effort={"mode": meta.get("effort_mode", "steady")},
    )
    return recommendation_out(created)


@router.get("/me/today")
def get_today_tasks(
    profile: dict = Depends(get_current_profile),
    db: Client = Depends(get_supabase),
):
    """Today's tasks + plan meta + problems, with the daily rollover.

    First dashboard load of each IST day: refresh LeetCode stats,
    re-check yesterday, update daily_activity, recalculate the plan,
    generate today's tasks. Later loads the same day reuse everything.
    Also returns the gentle reminder nudge (real data only).
    """
    pid = profile["id"]
    today = today_ist()
    yesterday = today - timedelta(days=1)

    def _load_rec():
        try:
            return (
                db.table("recommendations")
                .select("plan,created_at")
                .eq("profile_id", pid)
                .order("created_at", desc=True)
                .limit(1)
                .execute()
                .data
                or []
            )
        except Exception:
            return []

    def _load_first_rec_at():
        # Week number anchors to the FIRST plan, so daily recalculation
        # never resets the student to week 1.
        try:
            rows = (
                db.table("recommendations")
                .select("created_at")
                .eq("profile_id", pid)
                .order("created_at")
                .limit(1)
                .execute()
                .data
                or []
            )
            return rows[0].get("created_at") if rows else None
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=5) as pool:
        stats_f = pool.submit(_load_stats, db, pid)
        activity_f = pool.submit(_load_activity, db, pid, 30)
        tasks_f = pool.submit(_load_recent_tasks, db, pid)
        rec_f = pool.submit(_load_rec)
        first_f = pool.submit(_load_first_rec_at)
        stats = stats_f.result()
        activity = activity_f.result()
        recent_tasks = tasks_f.result()
        rec = rec_f.result()
        first_plan_at = first_f.result()

    today_iso = today.isoformat()
    today_row = next((a for a in activity if str(a.get("date"))[:10] == today_iso), None)
    todays_tasks = [t for t in recent_tasks if str(t.get("created_at") or "")[:10] == today_iso]
    already_rolled = today_row is not None and bool(todays_tasks)

    yesterday_eval = evaluate_yesterday(recent_tasks, yesterday)
    counts = _task_counts(recent_tasks, today)
    leetcode_delta: int | None = None
    leetcode_linked = bool((profile.get("leetcode_username") or "").strip())

    if not already_rolled:
        # --- Daily rollover (once per IST day) ---
        stats, leetcode_delta, leetcode_linked = _refresh_leetcode(db, profile, stats)
        if leetcode_delta:
            # Problems solved since the last check belong to yesterday.
            y_row = next((a for a in activity if str(a.get("date"))[:10] == yesterday.isoformat()), None)
            _upsert_activity(db, pid, yesterday.isoformat(), {
                "problems_solved": (y_row.get("problems_solved") or 0) + leetcode_delta if y_row else leetcode_delta,
                "tasks_completed": yesterday_eval["done"],
            })
        elif yesterday_eval["done"]:
            _upsert_activity(db, pid, yesterday.isoformat(),
                             {"tasks_completed": yesterday_eval["done"]})
        _upsert_activity(db, pid, today_iso, {
            "login_count": ((today_row or {}).get("login_count") or 0) + 1,
        })
        activity = _load_activity(db, pid, 30)
    else:
        y_row = next((a for a in activity if str(a.get("date"))[:10] == yesterday.isoformat()), None)
        if leetcode_linked and y_row is not None:
            leetcode_delta = int(y_row.get("problems_solved") or 0)

    plan_text, meta = generate_adaptive_plan(
        profile, stats, activity, task_counts=counts, leetcode_delta=leetcode_delta
    )
    effort = {"mode": meta["effort_mode"], "pace_floor": 4 if meta["year"] >= 4 else 2}

    if not already_rolled:
        try:
            db.table("recommendations").insert({
                "profile_id": pid,
                "year": meta["year"],
                "recommended_languages": meta["recommended_languages"],
                "focus_areas": meta["focus_areas"],
                "plan": plan_text,
            }).execute()
        except Exception:
            pass
        _refresh_today_tasks(
            db, pid, plan_text, meta["aim"], meta["year"], meta["weeks_left"],
            first_plan_at, effort=effort, weak_topic=yesterday_eval.get("weak_topic"),
        )
        recent_tasks = _load_recent_tasks(db, pid)

    open_tasks = [t for t in recent_tasks if not t.get("is_completed")]
    tasks = open_tasks[:5]
    done_today = len([
        t for t in recent_tasks
        if t.get("is_completed") and str(t.get("completed_at") or "")[:10] == today_iso
    ])
    tasks_left = len(open_tasks)
    tasks_total = tasks_left + done_today
    missed_days = missed_day_streak(activity, today)
    reminder = {
        **reminder_nudge(tasks_left, tasks_total, missed_days, yesterday_eval["verdict"]),
        "tasks_left": tasks_left,
        "tasks_total": tasks_total,
        "missed_days": missed_days,
    }
    # What changed in today's updated plan vs the previous stored plan:
    # gap closed since, pace change — so the student sees the AI
    # re-analysed their performance, not just re-sent the old plan.
    changes = None
    prev_plan = (rec[0].get("plan") if rec else "") or ""
    if prev_plan:
        import re as _re
        m = _re.search(r"\((\d+) problems to go\)", prev_plan)
        prev_gap = int(m.group(1)) if m else None
        m2 = _re.search(r"runs at (\d+)/day", prev_plan)
        prev_pace = int(m2.group(1)) if m2 else None
        changes = {
            "gap_before": prev_gap,
            "gap_now": meta.get("gap_remaining"),
            "gap_closed": (prev_gap - meta["gap_remaining"]) if prev_gap is not None else None,
            "pace_before": prev_pace,
            "pace_now": meta.get("daily_pace"),
            "trend": (meta.get("progress") or {}).get("trend"),
            "verdict": (meta.get("progress") or {}).get("verdict"),
        }
    rollover = {
        "updated_today": True,
        "date": today_iso,
        "leetcode_linked": leetcode_linked,
        "leetcode_delta": leetcode_delta,
        "yesterday": yesterday_eval,
        "effort_mode": meta["effort_mode"],
        "changes": changes,
    }

    problems = {"week": None, "week_topic": None, "focus": False, "today": [], "week_problems": {}}
    try:
        current_week = current_week_for(first_plan_at, meta.get("weeks_left") or 1)
        week, topic = week_topic_for(plan_text, current_week)
        if topic not in TOPIC_LIST:
            topic = FOUNDATION_TOPICS[0]
        aim = COMPANY_TIERS.get(meta.get("aim") or "TCS Ninja") or COMPANY_TIERS["TCS Ninja"]
        focus = topic in aim.get("extras", []) or topic in (meta.get("ranked_topics") or [])[:3]
        if meta["effort_mode"] == "strong":
            focus = True  # harder problems + one extra on strong weeks
        pace = meta.get("daily_pace") or 4
        day_index = min(today.weekday(), 5)  # 6-day week; Sunday repeats Saturday's set
        coding = meta.get("coding_round", True)
        problems = {
            "week": week,
            "week_topic": topic,
            "focus": focus,
            "today": today_problems(topic, week, day_index, pace, focus) if coding else [],
            "week_problems": week_problems(topic, week, pace, focus) if coding else {},
        }
    except Exception:
        pass
    return {"tasks": tasks, "meta": meta, "problems": problems,
            "rollover": rollover, "reminder": reminder}


@router.post("/me/today/{task_id}/complete")
def complete_today_task(
    task_id: str,
    profile: dict = Depends(get_current_profile),
    db: Client = Depends(get_supabase),
):
    pid = profile["id"]
    try:
        task_resp = db.table("plan_tasks").select("*").eq("id", task_id).single().execute()
    except Exception:
        raise HTTPException(status_code=404, detail="Task not found") from None
    task = task_resp.data
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if task.get("profile_id") != pid:
        raise HTTPException(status_code=403, detail="Not authorized for this task")
    if task.get("is_completed"):
        return {"status": "completed"}
    db.table("plan_tasks").update(
        {"is_completed": True, "completed_at": datetime.now(timezone.utc).isoformat()}
    ).eq("id", task_id).eq("profile_id", pid).execute()

    today = today_ist().isoformat()
    try:
        existing = db.table("daily_activity").select("*").eq("profile_id", pid).eq("date", today).execute().data or []
    except Exception:
        existing = []
    if existing:
        db.table("daily_activity").update(
            {"tasks_completed": (existing[0].get("tasks_completed") or 0) + 1}
        ).eq("profile_id", pid).eq("date", today).execute()
    else:
        try:
            db.table("daily_activity").insert(
                {"profile_id": pid, "date": today, "tasks_completed": 1, "problems_solved": 0, "login_count": 0}
            ).execute()
        except Exception:
            pass
    return {"status": "completed"}


@router.get("/{profile_id}")
def get_latest_recommendation(
    profile_id: str,
    profile: dict = Depends(get_current_profile),
    db: Client = Depends(get_supabase),
):
    self_or_lecturer(profile_id, profile)
    resp = (
        db.table("recommendations")
        .select("*")
        .eq("profile_id", profile_id)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    if not resp.data:
        raise HTTPException(status_code=404, detail="No recommendations generated yet")
    return recommendation_out(resp.data[0])
