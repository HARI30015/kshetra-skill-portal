"""Fetch public LeetCode stats for a username via the GraphQL API."""
import time

import httpx

LEETCODE_GRAPHQL_URL = "https://leetcode.com/graphql"

_QUERY = """
query userStats($username: String!) {
  matchedUser(username: $username) {
    submitStatsGlobal {
      acSubmissionNum {
        difficulty
        count
      }
    }
    languageProblemCount {
      languageName
      problemsSolved
    }
  }
}
"""

ZEROES = {"total": 0, "easy": 0, "medium": 0, "hard": 0, "language_stats": {}}


def fetch_leetcode_stats(username: str) -> dict:
    """Return {total, easy, medium, hard, language_stats}.

    On user-not-found / network errors returns zeros with an ``error`` flag
    instead of raising, so profile syncs degrade gracefully.
    """
    if not username:
        return {**ZEROES, "error": "no leetcode username on profile"}

    # Fast path (owner rule, 2026-12-18: sync must finish within ~5s).
    # LeetCode's GraphQL normally answers in well under a second, so a
    # 5s timeout and one quick retry is plenty; the old 20s timeout x3
    # attempts could block a sync for over a minute. A failed fetch is
    # safe: the sync endpoint keeps the stored stats and returns a
    # warning instead of overwriting the score with zeros.
    # Only transient statuses retry — any other 4xx is a definitive
    # answer and returns at once.
    payload = None
    last_error = None
    for attempt in range(2):
        try:
            resp = httpx.post(
                LEETCODE_GRAPHQL_URL,
                json={"query": _QUERY, "variables": {"username": username}},
                headers={
                    "Content-Type": "application/json",
                    "Referer": f"https://leetcode.com/u/{username}/",
                    "User-Agent": "stdskillupps/0.1",
                },
                timeout=5,
            )
            resp.raise_for_status()
            payload = resp.json()
            break
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code not in (429, 500, 502, 503, 504):
                return {**ZEROES, "error": f"leetcode request failed: {exc}"}
            last_error = exc
        except Exception as exc:
            last_error = exc
        if attempt < 1:
            time.sleep(0.5)
    if payload is None:
        return {**ZEROES, "error": f"leetcode request failed: {last_error}"}

    matched = (payload.get("data") or {}).get("matchedUser")
    if matched is None:
        return {**ZEROES, "error": f"leetcode user '{username}' not found"}

    counts = {"Easy": 0, "Medium": 0, "Hard": 0, "All": 0}
    for item in ((matched.get("submitStatsGlobal") or {}).get("acSubmissionNum") or []):
        if item.get("difficulty") in counts:
            counts[item["difficulty"]] = item.get("count", 0) or 0

    language_stats = {}
    for item in matched.get("languageProblemCount") or []:
        name = item.get("languageName")
        if name:
            language_stats[name] = item.get("problemsSolved", 0) or 0

    return {
        "total": counts["All"],
        "easy": counts["Easy"],
        "medium": counts["Medium"],
        "hard": counts["Hard"],
        "language_stats": language_stats,
    }


def leetcode_user_exists(username: str) -> bool | None:
    """Whether LeetCode has a real account with this username.

    Returns True/False on a definitive answer from LeetCode, and None
    when LeetCode itself could not be reached - callers fail open on
    None so a LeetCode outage never blocks profile saving."""
    if not username:
        return False
    try:
        resp = httpx.post(
            LEETCODE_GRAPHQL_URL,
            json={
                "query": "query ($u: String!) { matchedUser(username: $u) { username } }",
                "variables": {"u": username},
            },
            headers={
                "Content-Type": "application/json",
                "Referer": f"https://leetcode.com/u/{username}/",
                "User-Agent": "stdskillupps/0.1",
            },
            timeout=15,
        )
        resp.raise_for_status()
        payload = resp.json()
    except Exception:
        return None
    return ((payload.get("data") or {}).get("matchedUser")) is not None
