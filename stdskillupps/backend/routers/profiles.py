"""Profile endpoints."""
import hmac
import os
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from supabase import Client

from deps import get_current_profile, get_current_user, get_supabase, require_lecturer, self_or_lecturer
from shaping import normalize_profile_update, profile_out
from services.leetcode import leetcode_user_exists
from services.platforms import (
    PLATFORM_CHECKS,
    USERNAME_PATTERNS,
    fetch_codechef_stats,
    fetch_gfg_stats,
    fetch_github_stats,
)
from services.recommender import generate_adaptive_plan

router = APIRouter(prefix="/profiles", tags=["profiles"])


class ProfileCreate(BaseModel):
    full_name: str | None = None
    email: str | None = None


def _valid_avatar_path(value: object) -> bool:
    """Accept a relative storage object path, never a public URL."""
    if not isinstance(value, str) or not value or len(value) > 1024:
        return False
    parts = value.split("/")
    if len(parts) < 2:
        return False
    return all(
        part not in (".", "..")
        and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,254}", part) is not None
        for part in parts
    )


@router.post("")
def create_profile(
    body: ProfileCreate,
    user=Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Create the profile row for the signed-up user (their auth id is the PK).

    First-time users have no profile row yet, so this validates only the JWT.
    """
    existing = db.table("profiles").select("*").eq("id", user.id).limit(1).execute()
    if existing.data:
        return profile_out(existing.data[0])
    # The JWT's email is authoritative: the frontend does not send
    # one, and writing null here silently wiped the email of profiles
    # that already had one (found by smoke test, 2026-10-23), which
    # broke the email-exists routing for those accounts.
    row = {"id": user.id, "full_name": body.full_name, "role": "student", "email": body.email or user.email}
    try:
        resp = db.table("profiles").insert(row).execute()
        created = resp.data[0] if resp.data else row
    except Exception:
        # A concurrent signup request may have inserted the row after the
        # initial read. Return that row unchanged, including lecturer role.
        existing = db.table("profiles").select("*").eq("id", user.id).limit(1).execute()
        if not existing.data:
            raise
        created = existing.data[0]
    return profile_out(created)


@router.get("/email-exists")
def email_exists(email: str, db: Client = Depends(get_supabase)):
    """Pre-auth check for the sign-up / sign-in forms: does this email
    already have an account (i.e. a profile row)? The UI uses it to send
    existing users to sign-in instead of a duplicate sign-up, and to
    tell unknown emails apart from wrong passwords at sign-in."""
    resp = (
        db.table("profiles")
        .select("id")
        .ilike("email", email.strip())
        .limit(1)
        .execute()
    )
    return {"exists": bool(resp.data)}


class LecturerClaim(BaseModel):
    code: str


@router.post("/me/lecturer-claim")
def lecturer_claim(
    body: LecturerClaim,
    profile: dict = Depends(get_current_profile),
    db: Client = Depends(get_supabase),
):
    """Teacher sign-up: only a really correct secret code (set by the
    owner in the backend env, never in code) turns this account into
    a lecturer. Wrong/missing code changes nothing."""
    expected = os.environ.get("LECTURER_SIGNUP_CODE", "")
    if not expected or not hmac.compare_digest(body.code.strip(), expected):
        raise HTTPException(status_code=403, detail="Invalid teacher code. Ask the site owner for the correct code.")
    resp = db.table("profiles").update({"role": "lecturer", "onboarded": True}).eq("id", profile["id"]).execute()
    if not resp.data:
        raise HTTPException(status_code=404, detail="Profile not found")
    return profile_out(resp.data[0])


@router.get("/me")
def get_me(profile: dict = Depends(get_current_profile)):
    return profile_out(profile)


@router.get("/me/platforms")
def my_platforms(profile: dict = Depends(get_current_profile)):
    """Linked CodeChef / GitHub / GeeksforGeeks profiles + live stats,
    same configuration as the LeetCode profile. Unlinked platforms
    return username null; a platform that cannot be read returns
    stats null — never invented numbers."""
    from concurrent.futures import ThreadPoolExecutor

    jobs = {
        "codechef": (profile.get("codechef_username"), fetch_codechef_stats),
        "github": (profile.get("github_username"), fetch_github_stats),
        "gfg": (profile.get("gfg_username"), fetch_gfg_stats),
    }
    out = {}
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {
            key: pool.submit(fetch, name.strip())
            for key, (name, fetch) in jobs.items()
            if isinstance(name, str) and name.strip()
        }
        for key, (name, _fetch) in jobs.items():
            username = name.strip() if isinstance(name, str) and name.strip() else None
            stats = None
            if key in futures:
                try:
                    stats = futures[key].result()
                except Exception:
                    stats = None
            out[key] = {"username": username, "stats": stats}
    return out


@router.get("/me/login-history")
def my_login_history(
    user=Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Read-only: the signed-in user's own sign-in timestamps, for the streak.
    Returns only this user's rows. The frontend hides the streak when empty.
    Table + column (logged_in_at) are in schema.sql; a missing table or
    DB error returns an empty list instead of a 500."""
    try:
        resp = (
            db.table("login_history")
            .select("logged_in_at")
            .eq("user_id", user.id)
            .limit(1000)
            .execute()
        )
    except Exception:
        return {"logins": []}
    stamps = sorted(
        (str(row["logged_in_at"]) for row in (resp.data or []) if row.get("logged_in_at")),
        reverse=True,
    )
    return {"logins": stamps[:120]}


@router.delete("/me/incomplete")
def delete_my_incomplete_profile(
    user=Depends(get_current_user),
    db: Client = Depends(get_supabase),
):
    """Delete the caller's profile row ONLY when it is half-done: never
    onboarded and no user-entered fields filled in. This runs when a
    sign-in breaks midway (or the user signs out mid-setup) so the next
    sign-in starts with fresh info. Completed profiles are never touched
    — the guard below is checked server-side on every call."""
    resp = db.table("profiles").select("*").eq("id", user.id).execute()
    rows = resp.data or []
    if not rows:
        return {"deleted": False, "reason": "no profile"}
    row = rows[0]
    user_fields = ("year", "target_field", "leetcode_username")
    if row.get("onboarded") or any(row.get(k) for k in user_fields):
        return {"deleted": False, "reason": "profile has user data"}
    db.table("profiles").delete().eq("id", user.id).execute()
    return {"deleted": True}


@router.get("")
def list_profiles(
    _lecturer: dict = Depends(require_lecturer),
    db: Client = Depends(get_supabase),
):
    from concurrent.futures import ThreadPoolExecutor
    cols = "id,full_name,email,role,year,target_field,aim_company,leetcode_username,avatar_path,onboarded,created_at"
    def _profiles():
        return db.table("profiles").select(cols).eq("role", "student").order("created_at").execute()
    def _stats():
        return db.table("student_stats").select("profile_id,leetcode_total_solved,leetcode_easy,leetcode_medium,leetcode_hard,updated_at").execute()
    with ThreadPoolExecutor(max_workers=2) as pool:
        f1, f2 = pool.submit(_profiles), pool.submit(_stats)
        resp = f1.result()
        stats = {}
        try:
            for row in f2.result().data or []:
                stats[row["profile_id"]] = row
        except Exception:
            stats = {}
    out = []
    for row in resp.data:
        item = profile_out(row)
        st = stats.get(row["id"]) or {}
        item["leetcode_total_solved"] = st.get("leetcode_total_solved")
        item["leetcode_easy"] = st.get("leetcode_easy")
        item["leetcode_medium"] = st.get("leetcode_medium")
        item["leetcode_hard"] = st.get("leetcode_hard")
        item["leetcode_last_synced"] = st.get("last_synced_at") or st.get("updated_at")
        out.append(item)
    return out


@router.put("/{profile_id}")
def update_profile(
    profile_id: str,
    body: dict,
    profile: dict = Depends(get_current_profile),
    db: Client = Depends(get_supabase),
):
    """Update profile fields. Accepts both canonical column names
    (year, target_field) and frontend aliases
    (year_of_study, target_job_field, onboarded)."""
    self_or_lecturer(profile_id, profile)
    updates = normalize_profile_update(body)
    if not updates:
        raise HTTPException(status_code=400, detail="Nothing to update")
    if "avatar_path" in updates:
        avatar_path = updates["avatar_path"]
        if not _valid_avatar_path(avatar_path):
            raise HTTPException(status_code=400, detail="avatar_path must be a relative storage object path")
        if profile.get("role") != "lecturer" and profile_id == profile.get("id"):
            if avatar_path.split("/", 1)[0] != str(profile_id):
                raise HTTPException(status_code=400, detail="avatar_path must be inside your profile folder")
    # Real-or-fake check (owner's rule, 2026-10-22): a LeetCode
    # username is accepted only when LeetCode confirms the account
    # really exists.
    lc_name = updates.get("leetcode_username")
    if isinstance(lc_name, str) and lc_name.strip():
        if leetcode_user_exists(lc_name.strip()) is False:
            raise HTTPException(
                status_code=400,
                detail=f"LeetCode user '{lc_name.strip()}' not found. Enter a real LeetCode username.",
            )
    # Same real-or-fake check for CodeChef / GitHub / GeeksforGeeks,
    # same configuration as LeetCode (owner request 2026-12-22).
    for field, (label, check) in PLATFORM_CHECKS.items():
        name = updates.get(field)
        if isinstance(name, str) and name.strip():
            handle = name.strip()
            if not USERNAME_PATTERNS[field].match(handle):
                raise HTTPException(
                    status_code=400,
                    detail=f"'{handle}' is not a valid {label} username (no spaces — use the exact handle from your {label} profile URL).",
                )
            # Link ONLY a really existing account: the platform must
            # positively confirm it. Not found or unverifiable rejects.
            if check(handle) is not True:
                raise HTTPException(
                    status_code=400,
                    detail=f"{label} account '{handle}' could not be verified as existing. Check the exact username and try again.",
                )
    if "year" in updates and not (1 <= updates["year"] <= 4):
        raise HTTPException(status_code=400, detail="year must be between 1 and 4")
    resp = db.table("profiles").update(updates).eq("id", profile_id).execute()
    if not resp.data:
        raise HTTPException(status_code=404, detail="Profile not found")
    updated = resp.data[0]
    # Owner concept (2026-12-22): the AI analyses the student's current
    # year + chosen placement company and generates their unique plan
    # the moment the account is created — this update is where sign-up
    # saves year + aim company. Changing either later regenerates too.
    # Best-effort: a plan failure must never break sign-up/profile save.
    if ("aim_company" in updates or "year" in updates) and updated.get("role") == "student" \
            and updated.get("aim_company") and updated.get("year"):
        try:
            stats_resp = (
                db.table("student_stats").select("*").eq("profile_id", profile_id)
                .limit(1).execute()
            )
            stats = stats_resp.data[0] if stats_resp.data else {}
            plan_text, meta = generate_adaptive_plan(updated, stats, [])
            db.table("recommendations").insert({
                "profile_id": profile_id,
                "year": meta["year"],
                "recommended_languages": meta["recommended_languages"],
                "focus_areas": meta["focus_areas"],
                "plan": plan_text,
            }).execute()
        except Exception:
            pass
    return profile_out(updated)
