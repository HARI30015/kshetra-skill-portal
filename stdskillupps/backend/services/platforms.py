"""CodeChef / GitHub / GeeksforGeeks profile linking — same configuration
as the LeetCode profile (owner request 2026-12-22).

Same rules as LeetCode:
- Linking happens ONLY when the account really exists (owner rule
  2026-12-22): username format must be valid (no spaces) and the
  platform must positively confirm the account. Not found OR cannot
  verify both reject — nothing is linked on a guess.
- Stats are fetched live from the platform, never invented. When a
  platform gives no usable stats, the link still works and stats say
  so honestly.
GitHub has an official public API. CodeChef and GeeksforGeeks have no
official public API, so their checks/stats are best-effort page reads
with short timeouts — failures return None, never fake numbers.
"""
from __future__ import annotations

import re

import httpx

_HEADERS = {"User-Agent": "stdskillupps/0.1", "Accept": "text/html,application/json"}
_TIMEOUT = 8


def github_user_exists(username: str) -> bool | None:
    if not username:
        return False
    try:
        resp = httpx.get(f"https://api.github.com/users/{username}",
                         headers=_HEADERS, timeout=_TIMEOUT)
    except Exception:
        return None
    if resp.status_code == 404:
        return False
    if resp.status_code == 200:
        return True
    return None


def codechef_user_exists(username: str) -> bool | None:
    if not username:
        return False
    try:
        resp = httpx.get(f"https://www.codechef.com/users/{username}",
                         headers=_HEADERS, timeout=_TIMEOUT, follow_redirects=True)
    except Exception:
        return None
    if resp.status_code == 404:
        return False
    if resp.status_code == 200:
        # CodeChef serves a page for missing users too in some cases;
        # the profile header carries the username when real.
        return username.lower() in resp.text.lower() or None
    return None


def gfg_user_exists(username: str) -> bool | None:
    if not username:
        return False
    try:
        resp = httpx.get(f"https://www.geeksforgeeks.org/user/{username}/",
                         headers=_HEADERS, timeout=_TIMEOUT, follow_redirects=True)
    except Exception:
        return None
    if resp.status_code == 404:
        return False
    if resp.status_code == 200:
        return username.lower() in resp.text.lower() or None
    return None


# Valid username shapes (no spaces / display names ever).
USERNAME_PATTERNS = {
    "github_username": re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$"),
    "codechef_username": re.compile(r"^[A-Za-z0-9_]{3,30}$"),
    "gfg_username": re.compile(r"^[A-Za-z0-9_.-]{2,50}$"),
}

PLATFORM_CHECKS = {
    "github_username": ("GitHub", github_user_exists),
    "codechef_username": ("CodeChef", codechef_user_exists),
    "gfg_username": ("GeeksforGeeks", gfg_user_exists),
}


def fetch_github_stats(username: str) -> dict | None:
    try:
        resp = httpx.get(f"https://api.github.com/users/{username}",
                         headers=_HEADERS, timeout=_TIMEOUT)
        resp.raise_for_status()
        d = resp.json()
    except Exception:
        return None
    # Score = total commits authored till now (owner request
    # 2026-12-22), from GitHub's official commit search total.
    total_commits = None
    try:
        sr = httpx.get("https://api.github.com/search/commits",
                       params={"q": f"author:{username}", "per_page": 1},
                       headers=_HEADERS, timeout=_TIMEOUT)
        if sr.status_code == 200:
            total_commits = sr.json().get("total_count")
    except Exception:
        total_commits = None
    return {
        "total_commits": total_commits,
        "public_repos": d.get("public_repos"),
        "followers": d.get("followers"),
        "following": d.get("following"),
        "url": d.get("html_url") or f"https://github.com/{username}",
    }


def fetch_codechef_stats(username: str) -> dict | None:
    """Rating + stars from the public profile page, best-effort."""
    try:
        resp = httpx.get(f"https://www.codechef.com/users/{username}",
                         headers=_HEADERS, timeout=_TIMEOUT, follow_redirects=True)
        if resp.status_code != 200:
            return None
        html = resp.text
    except Exception:
        return None
    rating = None
    m = re.search(r'class="rating-number"[^>]*>\s*(\d+)', html)
    if m:
        rating = int(m.group(1))
    stars = None
    m = re.search(r'(\d)\s*★', html)
    if m:
        stars = int(m.group(1))
    # Unrated accounts (no contest yet) still have a real score:
    # problems solved + contests played, both on the profile page.
    solved = None
    m = re.search(r'Total Problems Solved:\s*(\d+)', html)
    if m:
        solved = int(m.group(1))
    contests = None
    m = re.search(r'Contests \((\d+)\)', html)
    if m:
        contests = int(m.group(1))
    return {"rating": rating, "stars": stars,
            "problems_solved": solved, "contests": contests,
            "url": f"https://www.codechef.com/users/{username}"}


def fetch_gfg_stats(username: str) -> dict | None:
    """Problems solved from the public profile page, best-effort."""
    try:
        resp = httpx.get(f"https://www.geeksforgeeks.org/user/{username}/",
                         headers=_HEADERS, timeout=_TIMEOUT, follow_redirects=True)
        if resp.status_code != 200:
            return None
        html = resp.text
    except Exception:
        return None
    solved = None
    # GFG embeds profile JSON with escaped quotes
    # (total_problems_solved\":9) — allow optional backslashes.
    m = re.search(r'total_problems_solved\\?"\s*:\s*(\d+)', html) or \
        re.search(r'Problems Solved[^0-9]{0,40}(\d+)', html)
    if m:
        solved = int(m.group(1))
    if solved is None:
        return {"url": f"https://www.geeksforgeeks.org/user/{username}/"}
    return {"problems_solved": solved,
            "url": f"https://www.geeksforgeeks.org/user/{username}/"}
