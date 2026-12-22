"""Deterministic placement-readiness recommender. No LLM calls.

ADAPTIVE RULES (exact — daily rollover, effort, company topics, nudges)
========================================================================
Daily rollover (lazy, on first dashboard load of each IST day; see
routers/recommendations.py): re-fetch profile + LeetCode stats (a failed
fetch NEVER overwrites stored stats with zeros), re-check yesterday's
tasks (done / missed / partial), upsert daily_activity, recalculate the
plan and generate today's tasks. Idempotent: a second open the same IST
day reuses today's row and tasks, never duplicates. No cron, no paid
service — it runs when the student opens the app.

Effort modes (assess_effort, from the last 7 days):
- Inputs: plan tasks done vs missed, LeetCode problems solved since the
  last check, active-day streak, year of study, days left in the plan.
- STRONG week: completion >= 80% with >= 5 active days, OR LeetCode
  delta >= 5x daily pace. Effect: pace +1/day (cap 8), difficulty one
  step harder, one stretch task from the aim company's top focus topic.
- WEAK / missed week: completion < 40% or <= 2 active days (only when
  there is real history; a brand-new student is STEADY, never punished).
  Effect: pace -2/day (floor 2; year 4 floor 4, intensive), difficulty
  one step easier, the weak topic repeats, one gentle catch-up task.
  Wording is always encouraging, never shaming.
- STEADY: everything else. Base pace by year: Y1 3, Y2 5 (steady),
  Y3 7 (faster), Y4 6 (intensive, more mocks/revision).
- Days left < 30: pace is not lowered below the year floor; weak weeks
  swap new topics for revision of the aim company's top topics instead.

Company topics (company_profiles.json, researched + sourced):
- Weeks are ordered so the aim company's ranked DSA topics come first;
  top topics repeat in later cycles at harder difficulty.
- Companies with no coding round (e.g. McKinsey Business Analyst) get
  an aptitude / case / communication plan. LeetCode is never forced.

Student analysis (owner concept, 2026-12-22 — analyse_student):
- The plan is generated from the company the student picks at sign-up
  plus their current year, the moment the account is created (the
  profile update that saves year + aim company triggers generation;
  changing either later regenerates). No waiting for first dashboard.
- analyse_student computes THIS student's gap (total + Easy/Medium/
  Hard), the exact daily pace that closes it in the weeks left, the
  year strategy (Y1 foundation, Y2 steady, Y3 faster, Y4 intensive),
  the company's top topics, other skills and hiring rounds. The plan
  text carries a "Your analysis" section with their name and numbers,
  so same-year same-company students get different plans when their
  current level differs.
- Pace is gap-driven: required pace above the year base raises the
  plan pace (cap 8/day, weak weeks still ease). Final weeks switch to
  interview-round preparation named after the company's real process.

Reminders (reminder_nudge): gentle in-app nudge from real task/login
data only; escalation at 1, 3 and 7 missed days, always encouraging.
"""
from __future__ import annotations

import datetime
import json
import os
from zoneinfo import ZoneInfo

# Core languages per job field — used as the foundation each year builds on.
# TRAINED values (learned 2026-11-06 from the 15 live placements; counts are real demand).
FIELD_CORE_LANGUAGES: dict[str, list[str]] = {
    "SWE": ["Python", "Java", "C++"],
    "Data Science": ["Python", "SQL", "R"],
    "Frontend": ["JavaScript", "TypeScript"],
    "Backend": ["Java", "SQL", "Go", "C++"],
    "DevOps": ["Python", "Bash", "SQL"],
    "Mobile": ["Kotlin", "Swift", "Java"],
}

def _coerce_year(value) -> int:
    """Coerce a year value to int. Strings ("2"), floats (2.0) and None are
    all accepted; anything unparseable falls back to year 1 so a malformed
    row can never crash plan generation with a TypeError."""
    if isinstance(value, bool):
        return 1
    if isinstance(value, int):
        return value
    try:
        return int(float(str(value).strip()))
    except (TypeError, ValueError):
        return 1


# ---------------------------------------------------------------------------
# Adaptive company-targeted planner (key-free, deterministic).
# Added 2026-11-17 from Qwen's bundle, fixed to the live code:
# - lives in services/recommender.py (not backend/recommender.py)
# - reads the live stats columns (leetcode_total_solved, ...)
# - the old field planner was removed 2026-12-11 (fully unused)
# ---------------------------------------------------------------------------

COMPANY_TIERS: dict[str, dict] = {
    "Google": {
        "tier": 1, "target": 400, "easy": 100, "med": 230, "hard": 70,
        "extras": ["Graphs", "Dynamic Programming", "Tries"],
        "skills": ["DSA advanced (400+ LeetCode)", "System design basics", "C++ or Java", "OS, DBMS, CN fundamentals", "Python or Go", "Behavioural prep (Googleyness)"],
        "extras_list": ["1-2 internships (Google STEP or similar)", "Open-source contributions", "Competitive programming rating (CodeChef/Codeforces)", "Hackathon wins", "Strong GitHub projects"],
        "package": "18-30 LPA", "difficulty": "Dream",
        "chance": "Needs 400+ LeetCode problems, strong CS fundamentals and an internship; campus seats are few and mostly go to top colleges, so off-campus and referrals matter a lot.",
    },
    "Microsoft": {
        "tier": 1, "target": 320, "easy": 90, "med": 180, "hard": 50,
        "extras": ["System Design", "Trees", "Dynamic Programming"],
        "skills": ["DSA advanced (300+ LeetCode)", "C# or C++ or Java", "OS, DBMS, CN fundamentals", "System design basics", "Azure/cloud basics", "OOP design"],
        "extras_list": ["Microsoft Engage program", "Internships", "Open-source contributions", "Hackathon wins", "CodeChef/Codeforces rating"],
        "package": "20-25 LPA", "difficulty": "Dream",
        "chance": "Needs strong DSA and CS fundamentals; hires from many colleges through Engage and campus drives, but seats are limited.",
    },
    "Amazon": {
        "tier": 1, "target": 350, "easy": 100, "med": 200, "hard": 50,
        "extras": ["System Design", "Graphs", "Dynamic Programming"],
        "skills": ["DSA advanced (300+ LeetCode)", "Java or C++", "OS, DBMS, CN fundamentals", "System design basics", "Amazon Leadership Principles", "AWS basics"],
        "extras_list": ["Internships", "LeetCode contest rating", "Open-source contributions", "Hackathon wins", "Strong GitHub projects"],
        "package": "18-24 LPA", "difficulty": "Dream",
        "chance": "The most reachable of the big three for an average-college student \u2014 strong DSA plus Leadership Principles can win it off-campus too.",
    },
    "Adobe": {
        "tier": 2, "target": 250, "easy": 80, "med": 140, "hard": 30,
        "extras": ["Arrays & Hashing", "Strings", "Dynamic Programming"],
        "skills": ["DSA advanced (400+ LeetCode)", "C++ (deep)", "OS, DBMS, CN fundamentals", "OOP design", "System design basics", "JavaScript + React for web roles"],
        "extras_list": ["Adobe internship", "Competitive programming rating", "Open-source contributions", "Hackathon wins", "Research projects"],
        "package": "~25-40 LPA", "difficulty": "Dream",
        "chance": "Needs elite DSA and strong CS fundamentals; very few campus seats outside top colleges, and the internship route is the main door in.",
    },
    "Atlassian": {
        "tier": 1, "target": 350, "easy": 105, "med": 195, "hard": 50,
        "extras": ["System Design"],
        "skills": ["DSA advanced (400+ LeetCode)", "Java or Python", "System design basics", "OS, DBMS, CN fundamentals", "API design", "Behavioural prep (Atlassian values)"],
        "extras_list": ["Open-source contributions", "Internships", "Codeforces/CodeChef rating", "Hackathon wins", "Strong GitHub projects"],
        "package": "25-35 LPA", "difficulty": "Dream",
        "chance": "Almost no campus hiring in India \u2014 mostly off-campus via HackerRank and referrals; needs elite DSA and values-fit.",
    },
    "Apple": {
        "tier": 1, "target": 350, "easy": 105, "med": 195, "hard": 50,
        "extras": ["System Design"],
        "skills": ["C/C++ (deep)", "Data structures + algorithms", "OS fundamentals", "Embedded systems basics", "Swift for app roles", "System design basics"],
        "extras_list": ["Embedded/hardware projects", "Internships", "Open-source contributions", "Hackathon wins", "Robotics/IoT projects"],
        "package": "~20-35 LPA", "difficulty": "Dream",
        "chance": "Very few fresher seats in India, mostly embedded and systems roles; needs deep C/C++ and hardware basics.",
    },
    "Oracle": {
        "tier": 2, "target": 300, "easy": 90, "med": 165, "hard": 45,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate (200+ LeetCode)", "Java (core + advanced)", "SQL + DBMS internals", "OS/CN fundamentals", "OOP design", "Cloud basics"],
        "extras_list": ["Internships", "Database projects", "Open-source contributions", "Hackathon participation", "SQL certification"],
        "package": "12-18 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and strong DBMS skills; hires from many campuses for Member of Technical Staff roles.",
    },
    "NVIDIA": {
        "tier": 1, "target": 350, "easy": 105, "med": 195, "hard": 50,
        "extras": ["System Design"],
        "skills": ["C++ (deep)", "DSA advanced (300+ LeetCode)", "OS + computer architecture", "CUDA/GPU basics", "Python + ML basics", "System design basics"],
        "extras_list": ["GPU/CUDA projects", "AI/ML projects", "Internships", "Open-source contributions", "Hackathon wins"],
        "package": "18-30 LPA", "difficulty": "Dream",
        "chance": "Needs strong DSA plus C++/systems or AI skills; campus seats are few, and the internship is the main route in.",
    },
    "Rubrik": {
        "tier": 1, "target": 350, "easy": 105, "med": 195, "hard": 50,
        "extras": ["System Design"],
        "skills": ["DSA advanced (400+ LeetCode)", "C++ or Go", "OS + distributed systems", "DBMS fundamentals", "System design basics", "Python"],
        "extras_list": ["Internships (Rubrik preferred)", "Competitive programming rating", "Open-source contributions", "Systems projects", "Hackathon wins"],
        "package": "~25-40 LPA", "difficulty": "Dream",
        "chance": "Tiny fresher intake, almost all through internships; needs elite DSA and systems depth.",
    },
    "Jane Street": {
        "tier": 1, "target": 400, "easy": 120, "med": 220, "hard": 60,
        "extras": ["Arrays & Hashing"],
        "skills": ["OCaml/functional programming", "Probability + statistics", "Maths puzzles", "DSA advanced", "Python", "Trading/finance basics"],
        "extras_list": ["Maths olympiad or competitive programming wins", "Quantitative trading projects", "Internships at quant firms", "Research papers", "Puzzle-solving profile"],
        "package": "~40-80 LPA", "difficulty": "Dream",
        "chance": "Near-impossible from an average college \u2014 hires almost only from IITs and top institutes, and needs elite maths plus functional programming.",
    },
    "Goldman Sachs": {
        "tier": 1, "target": 320, "easy": 95, "med": 175, "hard": 50,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA advanced (300+ LeetCode)", "Java (core)", "OOP design", "DBMS + SQL", "OS/CN fundamentals", "Finance basics"],
        "extras_list": ["Internships", "Hackathon wins (GS Summer Analyst)", "Open-source contributions", "Competitive programming rating", "Finance projects"],
        "package": "22-30 LPA", "difficulty": "Dream",
        "chance": "Hires from many colleges through its open Engineering Campus Hiring program; needs strong DSA, Java and aptitude.",
    },
    "JP Morgan Chase": {
        "tier": 2, "target": 300, "easy": 90, "med": 165, "hard": 45,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate-advanced (250+ LeetCode)", "Java", "SQL + DBMS", "OS/CN fundamentals", "Spring Boot basics", "Finance basics"],
        "extras_list": ["Code for Good participation", "Internships", "Hackathon wins", "Open-source contributions", "Banking/fintech projects"],
        "package": "15-25 LPA", "difficulty": "Top",
        "chance": "Reachable with good DSA and Java; the Code for Good hackathon and campus drives are the main doors in.",
    },
    "Morgan Stanley": {
        "tier": 2, "target": 300, "easy": 90, "med": 165, "hard": 45,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA advanced (300+ LeetCode)", "Java", "SQL + DBMS", "OS/CN fundamentals", "OOP design", "Finance basics"],
        "extras_list": ["Technology Summer Analyst internship", "Hackathon wins", "Open-source contributions", "Competitive programming rating", "Finance projects"],
        "package": "15-25 LPA", "difficulty": "Top",
        "chance": "Selective but hires from many campuses; needs strong DSA, Java and CS fundamentals.",
    },
    "Cisco": {
        "tier": 2, "target": 280, "easy": 85, "med": 155, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA intermediate (200+ LeetCode)", "C/C++ or Python", "Computer networks (deep)", "OS fundamentals", "System design basics", "Java"],
        "extras_list": ["Internships", "Networking/CCNA basics", "Open-source contributions", "Hackathon participation", "Networking projects"],
        "package": "~15-20 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and networking basics; hires from many campuses.",
    },
    "Intel": {
        "tier": 2, "target": 260, "easy": 80, "med": 145, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA intermediate (200+ LeetCode)", "C/C++", "OS + computer architecture", "Embedded systems basics", "Python", "System design basics"],
        "extras_list": ["Internships", "Hardware/embedded projects", "Open-source contributions", "Hackathon participation", "VLSI/digital design basics"],
        "package": "~12-18 LPA", "difficulty": "Top",
        "chance": "Reachable with good DSA and hardware/systems basics; campus plus off-campus, and ECE students have an edge.",
    },
    "Qualcomm": {
        "tier": 2, "target": 260, "easy": 80, "med": 145, "hard": 35,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate (200+ LeetCode)", "C/C++", "OS + computer architecture", "Embedded systems", "Python", "Wireless/communication basics"],
        "extras_list": ["Internships", "Embedded projects", "Open-source contributions", "Hackathon participation", "Digital design projects"],
        "package": "~15-20 LPA", "difficulty": "Top",
        "chance": "Reachable with DSA and C/systems skills; mostly off-campus drives, and ECE students have an edge.",
    },
    "Samsung": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA intermediate (200+ LeetCode)", "C/C++", "Java + Android", "OS fundamentals", "DBMS basics", "System design basics"],
        "extras_list": ["Internships", "Android/app projects", "Open-source contributions", "Hackathon participation", "Strong GitHub projects"],
        "package": "~12-18 LPA", "difficulty": "Top",
        "chance": "Hires from many campuses (R&D); needs solid DSA and C++/Android skills.",
    },
    "Flipkart": {
        "tier": 2, "target": 280, "easy": 85, "med": 155, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA advanced (300+ LeetCode)", "Java", "System design basics", "DBMS + SQL", "OS/CN fundamentals", "Spring Boot/microservices"],
        "extras_list": ["Internships", "Hackathon wins", "Open-source contributions", "Competitive programming rating", "E-commerce scale projects"],
        "package": "18-22 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and system design; hires from many colleges, off-campus too.",
    },
    "Razorpay": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java/Go/Python", "System design basics", "DBMS + SQL", "Microservices", "Payment/fintech basics"],
        "extras_list": ["Internships", "Backend projects", "Open-source contributions", "Hackathon wins", "Fintech projects"],
        "package": "15-20 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and backend skills; hires from many colleges off-campus.",
    },
    "PhonePe": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java", "System design basics", "DBMS + SQL", "Microservices", "UPI/payments basics"],
        "extras_list": ["Internships", "Backend projects", "Open-source contributions", "Hackathon wins", "Fintech projects"],
        "package": "15-20 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and backend skills; hires from many colleges.",
    },
    "Postman": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "JavaScript/TypeScript", "Node.js", "REST API design", "DBMS basics", "System design basics"],
        "extras_list": ["Internships", "API projects", "Open-source contributions", "Hackathon wins", "Strong GitHub projects"],
        "package": "15-18 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and API/backend skills; hires via campus and off-campus.",
    },
    "Zoho": {
        "tier": 3, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate (150+ problems)", "C/Java", "OOP design", "DBMS + SQL", "OS fundamentals", "Problem-solving speed"],
        "extras_list": ["Coding contest participation", "Personal projects", "Internships", "Hackathon participation", "Strong GitHub profile"],
        "package": "6-10 LPA", "difficulty": "Core",
        "chance": "Very reachable \u2014 no strict marks filter, hires on pure coding ability from any college.",
    },
    "Freshworks": {
        "tier": 3, "target": 180, "easy": 55, "med": 100, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate (200+ LeetCode)", "JavaScript + React", "Node.js", "DBMS + SQL", "REST APIs", "OS/CN fundamentals"],
        "extras_list": ["Internships", "Full-stack projects", "Open-source contributions", "Hackathon participation", "Strong GitHub projects"],
        "package": "10-14 LPA", "difficulty": "Core",
        "chance": "Reachable with solid DSA and full-stack skills; hires from many colleges.",
    },
    "Swiggy": {
        "tier": 2, "target": 220, "easy": 65, "med": 120, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java/Go", "System design basics", "DBMS + SQL", "Microservices", "Real-time systems basics"],
        "extras_list": ["Internships", "Backend projects", "Open-source contributions", "Hackathon wins", "Scale projects"],
        "package": "14-20 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and backend/scale skills; hires from many colleges.",
    },
    "Zomato": {
        "tier": 2, "target": 220, "easy": 65, "med": 120, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java/Go/Python", "System design basics", "DBMS + SQL", "Microservices", "OS/CN fundamentals"],
        "extras_list": ["Internships", "Backend projects", "Open-source contributions", "Hackathon wins", "Strong GitHub projects"],
        "package": "~16-22 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and backend skills; hires from many colleges.",
    },
    "Meesho": {
        "tier": 2, "target": 200, "easy": 60, "med": 110, "hard": 30,
        "extras": ["System Design"],
        "skills": ["DSA intermediate-advanced (200+ LeetCode)", "Python", "System design basics", "DBMS + SQL", "Microservices", "Java"],
        "extras_list": ["Internships", "Backend projects", "Open-source contributions", "Hackathon participation", "E-commerce projects"],
        "package": "~12-18 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and Python/backend skills; hires from many colleges.",
    },
    "CRED": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA advanced (350+ LeetCode)", "Java/Kotlin", "System design basics", "DBMS + SQL", "Microservices", "Fintech basics"],
        "extras_list": ["Internships at top startups", "Hackathon wins", "Open-source contributions", "Competitive programming rating", "Standout GitHub projects"],
        "package": "16-24 LPA", "difficulty": "Top",
        "chance": "Very selective for freshers \u2014 needs elite DSA and backend-at-scale skills plus a standout profile.",
    },
    "Groww": {
        "tier": 2, "target": 220, "easy": 65, "med": 120, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA intermediate-advanced (200+ LeetCode)", "Java/Python", "DBMS + SQL", "System design basics", "REST APIs", "Data basics"],
        "extras_list": ["Internships", "Backend/data projects", "Open-source contributions", "Hackathon participation", "Fintech projects"],
        "package": "12-18 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and backend/data skills; hires from many colleges.",
    },
    "Zerodha": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["Python/Go", "DSA intermediate-advanced (200+ LeetCode)", "Linux + OS fundamentals", "DBMS + SQL", "System design basics", "Finance basics"],
        "extras_list": ["Open-source contributions", "Personal projects", "Hackathon wins", "Trading/fintech projects", "Strong GitHub profile"],
        "package": "12-18 LPA", "difficulty": "Top",
        "chance": "Very selective with a small intake \u2014 needs strong Python/Go and systems skills plus a standout profile.",
    },
    "Zepto": {
        "tier": 2, "target": 220, "easy": 65, "med": 120, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java/Go", "System design basics", "DBMS + SQL", "Microservices", "Kafka/queues basics"],
        "extras_list": ["Internships", "Backend projects", "Open-source contributions", "Hackathon wins", "Strong GitHub projects"],
        "package": "~15-22 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and microservices skills; hires aggressively from many colleges.",
    },
    "Uber": {
        "tier": 1, "target": 320, "easy": 95, "med": 175, "hard": 50,
        "extras": ["System Design"],
        "skills": ["DSA advanced (400+ LeetCode)", "Java/Go/C++", "System design (HLD + LLD)", "DBMS + SQL", "OS/CN fundamentals", "Distributed systems basics"],
        "extras_list": ["Internships", "Competitive programming rating", "Open-source contributions", "Hackathon wins", "Distributed systems projects"],
        "package": "22-30 LPA", "difficulty": "Dream",
        "chance": "Needs elite DSA and system design; campus seats are few and mostly at top colleges, and off-campus is hard.",
    },
    "Salesforce": {
        "tier": 1, "target": 320, "easy": 95, "med": 175, "hard": 50,
        "extras": ["System Design"],
        "skills": ["DSA advanced (300+ LeetCode)", "Java", "OOP design", "DBMS + SQL", "System design basics", "Cloud/SaaS basics"],
        "extras_list": ["Salesforce internship (Futureforce)", "Trailhead badges", "Internships", "Open-source contributions", "Hackathon wins"],
        "package": "18-28 LPA", "difficulty": "Dream",
        "chance": "Needs strong DSA and Java; hires freshers through Futureforce, with limited seats but open to many colleges.",
    },
    "SAP Labs": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate (200+ LeetCode)", "Java", "SQL + DBMS", "OOP design", "OS/CN fundamentals", "Cloud basics"],
        "extras_list": ["Internships", "Database projects", "Open-source contributions", "Hackathon participation", "SAP certification basics"],
        "package": "11-18 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and Java/ABAP basics; hires from many campuses.",
    },
    "ServiceNow": {
        "tier": 2, "target": 250, "easy": 75, "med": 140, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java", "JavaScript", "DBMS + SQL", "System design basics", "Cloud basics"],
        "extras_list": ["Internships", "Full-stack projects", "Open-source contributions", "Hackathon wins", "ServiceNow certification basics"],
        "package": "15-22 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and Java/JavaScript; hires from many campuses.",
    },
    "Walmart Global Tech": {
        "tier": 2, "target": 240, "easy": 70, "med": 130, "hard": 40,
        "extras": ["System Design"],
        "skills": ["DSA advanced (250+ LeetCode)", "Java", "System design basics", "DBMS + SQL", "Spring Boot/microservices", "Cloud basics"],
        "extras_list": ["Internships", "Hackathon wins (CodeHers for women)", "Open-source contributions", "Competitive programming rating", "Retail-tech projects"],
        "package": "~16-25 LPA", "difficulty": "Top",
        "chance": "Reachable with strong DSA and Java; hires from many colleges and is a good middle path to product-level pay.",
    },
    "Target India": {
        "tier": 2, "target": 220, "easy": 65, "med": 120, "hard": 35,
        "extras": ["System Design"],
        "skills": ["DSA intermediate-advanced (200+ LeetCode)", "Java/Python", "SQL + data engineering", "System design basics", "React/Node.js", "Cloud basics"],
        "extras_list": ["Internships", "Full-stack/data projects", "Open-source contributions", "Hackathon participation", "Strong GitHub projects"],
        "package": "14-20 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and full-stack/data skills; hires from many colleges.",
    },
    "Wells Fargo": {
        "tier": 2, "target": 220, "easy": 65, "med": 120, "hard": 35,
        "extras": ["Arrays & Hashing"],
        "skills": ["DSA intermediate (200+ LeetCode)", "Java", "SQL + DBMS", "Spring Boot", "OS/CN fundamentals", "Finance basics"],
        "extras_list": ["Internships", "Banking/fintech projects", "Open-source contributions", "Hackathon participation", "Java certification basics"],
        "package": "10-16 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and Java; hires from many campuses into stable banking tech.",
    },
    "Lowe's India": {
        "tier": 2, "target": 200, "easy": 60, "med": 110, "hard": 30,
        "extras": ["System Design"],
        "skills": ["DSA intermediate (200+ LeetCode)", "Java", "SQL + DBMS", "System design basics", "DevOps basics", "Cloud basics"],
        "extras_list": ["Internships", "Full-stack projects", "Open-source contributions", "Hackathon participation", "DevOps/cloud projects"],
        "package": "~12-16 LPA", "difficulty": "Top",
        "chance": "Reachable with solid DSA and Java/DevOps skills; hires from many colleges.",
    },
    "Deloitte": {
        "tier": 3, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + logical reasoning", "SQL + Excel", "Python/Java basics", "Communication + presentation", "DBMS basics", "Business analysis basics"],
        "extras_list": ["Case competitions", "Internships", "Leadership roles (clubs/fests)", "Volunteering", "Strong communication profile"],
        "package": "~6-12 LPA", "difficulty": "Core",
        "chance": "Very reachable \u2014 hires in bulk from many colleges for tech and consulting roles; needs aptitude and communication more than elite DSA.",
    },
    "EY": {
        "tier": 3, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + logical reasoning", "SQL", "Python/Java basics", "Excel + data basics", "Communication", "Cybersecurity basics (for cyber roles)"],
        "extras_list": ["Case competitions", "Internships", "Leadership roles", "Volunteering", "Analytics projects"],
        "package": "6-11 LPA", "difficulty": "Core",
        "chance": "Very reachable \u2014 hires in bulk for tech consulting and cyber roles; needs aptitude, SQL and communication.",
    },
    "PwC": {
        "tier": 3, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + logical reasoning", "SQL + Excel", "Python/Java basics", "Data analysis basics", "Communication", "Business analysis basics"],
        "extras_list": ["Case competitions", "Internships", "Leadership roles", "Volunteering", "Analytics projects"],
        "package": "6-11 LPA", "difficulty": "Core",
        "chance": "Very reachable \u2014 hires in bulk for tech analyst and consulting roles.",
    },
    "KPMG": {
        "tier": 3, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + logical reasoning", "SQL + Excel", "Python/Java basics", "Risk/consulting basics", "Communication", "Data analysis basics"],
        "extras_list": ["Case competitions", "Internships", "Leadership roles", "Volunteering", "Analytics projects"],
        "package": "6-10 LPA", "difficulty": "Core",
        "chance": "Very reachable \u2014 hires in bulk for consulting and risk roles.",
    },
    "McKinsey": {
        "tier": 1, "target": 250, "easy": 75, "med": 140, "hard": 35,
        "extras": ["Arrays & Hashing"],
        "skills": ["Case interview mastery", "Mental maths + estimation", "SQL + Excel", "Python basics", "Structured problem-solving", "Communication + presentation"],
        "extras_list": ["Case competition wins", "Leadership roles", "Consulting club", "Internships", "Top academic record"],
        "package": "~15-22 LPA", "difficulty": "Dream",
        "chance": "Near-impossible for a CSE undergrad from an average college \u2014 hires Business Analysts almost only from IITs and IIMs, and needs elite aptitude plus case skills.",
    },
    "TCS": {
        "tier": 4, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS + SQL basics", "OOP basics", "OS/CN basics", "Communication"],
        "extras_list": ["NQT practice", "Basic projects", "Internships (optional)", "Coding practice", "Communication skills"],
        "package": "3-7 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding \u2014 the safety net; Ninja is easy, Digital needs good coding.",
    },
    "Infosys": {
        "tier": 4, "target": 150, "easy": 45, "med": 80, "hard": 25,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "Python/Java basics", "DBMS + SQL basics", "OOP basics", "OS/CN basics", "Communication"],
        "extras_list": ["InfyTQ practice", "Basic projects", "Internships (optional)", "Coding practice", "Communication skills"],
        "package": "3-10 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding; the SP track needs strong coding.",
    },
    "Wipro": {
        "tier": 4, "target": 100, "easy": 55, "med": 40, "hard": 5,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS + SQL basics", "OOP basics", "Communication", "OS basics"],
        "extras_list": ["Elite NTH practice", "Basic projects", "Internships (optional)", "Coding practice", "Communication skills"],
        "package": "3.5-6.5 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding; Turbo needs better coding.",
    },
    "HCLTech": {
        "tier": 4, "target": 100, "easy": 30, "med": 55, "hard": 15,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS basics", "OOP basics", "Communication", "OS basics"],
        "extras_list": ["Basic projects", "Coding practice", "Internships (optional)", "Communication skills", "Aptitude practice"],
        "package": "3.5-5 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding.",
    },
    "Cognizant": {
        "tier": 4, "target": 100, "easy": 55, "med": 40, "hard": 5,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS + SQL basics", "OOP basics", "Communication", "OS basics"],
        "extras_list": ["Basic projects", "Coding practice", "Internships (optional)", "Communication skills", "Aptitude practice"],
        "package": "4-6.75 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding; GenC Next needs stronger coding.",
    },
    "Accenture": {
        "tier": 4, "target": 100, "easy": 55, "med": 40, "hard": 5,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS + SQL basics", "Communication (strong filter)", "OOP basics", "Cloud basics"],
        "extras_list": ["Basic projects", "Coding practice", "Internships (optional)", "Communication skills", "Aptitude practice"],
        "package": "4-6.5 LPA", "difficulty": "Mass",
        "chance": "Almost certain with aptitude, coding and communication; the highest-paying of the mass recruiters.",
    },
    "Capgemini": {
        "tier": 4, "target": 80, "easy": 25, "med": 45, "hard": 10,
        "extras": ["Arrays & Hashing"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS basics", "Communication (strong filter)", "OOP basics", "Pseudo-code practice"],
        "extras_list": ["Basic projects", "Coding practice", "Internships (optional)", "Communication skills", "Aptitude practice"],
        "package": "~4-5 LPA", "difficulty": "Mass",
        "chance": "Almost certain with aptitude and communication; communication is a strong filter here.",
    },
    "TCS Ninja": {
        "tier": 4, "target": 120, "easy": 60, "med": 50, "hard": 10,
        "extras": ["Arrays & Hashing", "Strings"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS + SQL basics", "OOP basics", "OS/CN basics", "Communication"],
        "extras_list": ["NQT practice", "Basic projects", "Internships (optional)", "Coding practice", "Communication skills"],
        "package": "3-7 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding \u2014 the safety net; Ninja is easy, Digital needs good coding.",
    },
    "TCS Digital": {
        "tier": 2, "target": 200, "easy": 70, "med": 110, "hard": 20,
        "extras": ["Arrays & Hashing", "Strings"],
        "skills": ["Aptitude + reasoning", "C/Java/Python basics", "DBMS + SQL basics", "OOP basics", "OS/CN basics", "Communication"],
        "extras_list": ["NQT practice", "Basic projects", "Internships (optional)", "Coding practice", "Communication skills"],
        "package": "3-7 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding \u2014 the safety net; Ninja is easy, Digital needs good coding.",
    },
    "Infosys PP": {
        "tier": 2, "target": 200, "easy": 70, "med": 110, "hard": 20,
        "extras": ["Arrays & Hashing", "Strings"],
        "skills": ["Aptitude + reasoning", "Python/Java basics", "DBMS + SQL basics", "OOP basics", "OS/CN basics", "Communication"],
        "extras_list": ["InfyTQ practice", "Basic projects", "Internships (optional)", "Coding practice", "Communication skills"],
        "package": "3-10 LPA", "difficulty": "Mass",
        "chance": "Almost certain with basic aptitude and coding; the SP track needs strong coding.",
    },
}
TIER_LABEL = {1: "Dream", 2: "Top", 3: "Core", 4: "Mass"}

# NOTE: company targets are starting values (Qwen 2026-11-17 for the first 10;
# researched 2026-11-17 for the other 40 from the Top-50 map), NOT measured
# from the placements table (which has no score column). The owner can retune
# them here; the planner reads only this table.

FOUNDATION_TOPICS = ["Arrays & Hashing", "Two Pointers", "Sliding Window", "Strings"]
INTERMEDIATE_TOPICS = ["Stack", "Binary Search", "Linked List", "Trees", "Heap"]
ADVANCED_TOPICS = ["Tries", "Backtracking", "Graphs", "Dynamic Programming", "System Design"]
_ADAPTIVE_YEAR_PACE = {1: 3, 2: 5, 3: 7, 4: 6}


def today_ist() -> datetime.date:
    """Today's date in Asia/Kolkata (the owner's timezone)."""
    return datetime.datetime.now(ZoneInfo("Asia/Kolkata")).date()


def weeks_until_placement(year: int) -> int:
    """Whole weeks from today until 4th-year placements (1 August).

    Year 4 is special: placements are THIS year, so the runway ends at
    the close of placement season (1 December) instead of next August,
    which would run past graduation.
    """
    today = today_ist()
    if year >= 4:
        target = datetime.date(today.year, 12, 1)
        if target <= today:
            target = datetime.date(today.year + 1, 8, 1)
        return max(4, (target - today).days // 7)
    years_left = max(0, 4 - year)
    target = datetime.date(today.year + years_left, 8, 1)
    if target <= today:
        target = datetime.date(today.year + 1, 8, 1)
    return max(4, (target - today).days // 7)


def current_week_for(created_at, weeks_total: int) -> int:
    """Which week of the plan we are in (1-based), from the plan's
    creation timestamp. Mirrors the dashboard hero's maths."""
    try:
        if isinstance(created_at, str):
            created = datetime.datetime.fromisoformat(created_at.replace("Z", "+00:00"))
        else:
            created = created_at
        if created.tzinfo is None:
            created = created.replace(tzinfo=datetime.timezone.utc)
        now = datetime.datetime.now(datetime.timezone.utc)
        week = (now - created).days // 7 + 1
    except Exception:
        week = 1
    return max(1, min(weeks_total, week))


def compute_gap(current: int, target: int) -> tuple[str, int]:
    if current >= target:
        return "READY", 0
    ratio = current / target if target else 0
    if ratio >= 0.8:
        return "NEARLY THERE", target - current
    if ratio >= 0.5:
        return "ON TRACK", target - current
    if ratio >= 0.2:
        return "BUILDING UP", target - current
    return "EARLY STAGE", target - current


def compute_status(completion_pct: float, active_days: int, gap_ratio: float) -> str:
    if completion_pct >= 80 and active_days >= 5:
        return "AHEAD"
    if completion_pct < 30 or active_days <= 1:
        return "BEHIND"
    if gap_ratio > 0.8:
        return "ON TRACK"
    return "STEADY"


# Year strategy (owner concept, 2026-12-22): the plan is generated from
# the company the student picks at sign-up + their current year, and the
# analysis below makes every student's plan unique to their own numbers.
YEAR_STRATEGY: dict[int, dict] = {
    1: {"label": "Foundation year",
        "focus": "One language deeply (start with the first recommended language), programming basics, and easy problems a few times a week. No pressure — build the habit."},
    2: {"label": "Steady build year",
        "focus": "Core DSA topics in your aim company's order, steady daily pace, and your first real projects. This is the year the base is built."},
    3: {"label": "Faster training year",
        "focus": "Harder problems at a faster pace, CS fundamentals (OS, DBMS, CN), and internship applications — your aim company's intern route opens now."},
    4: {"label": "Intensive placement year",
        "focus": "Placement season is this year: company-pattern mocks, revision of top topics, and interview-round practice. New topics only where the gap demands it."},
}


def analyse_student(year: int, aim_name: str, aim: dict, company: dict | None,
                    current: dict, weeks_total: int,
                    stats: dict | None = None, effort: dict | None = None) -> dict:
    """The AI's analysis of THIS student: current year + chosen company +
    their real numbers -> the exact gap and the pace that closes it.

    required_pace is gap-driven (problems still needed / study days
    left), not a fixed year number, so two students aiming at the same
    company in the same year still get different plans when their
    current level differs. The analysis also reads everything the user
    has given us: difficulty mix, languages actually used on LeetCode,
    consistency (active days / streak / completion) — and turns it into
    a level diagnosis, a lagging-difficulty call, a language verdict,
    readiness %, milestones and honest risk flags."""
    stats = stats or {}
    effort = effort or {}
    total = current["total"]
    gap = max(0, aim["target"] - total)
    study_days = max(1, weeks_total * 6)
    required_pace = -(-gap // study_days) if gap else 0  # ceil
    ranked = [t["topic"] for t in (company or {}).get("ranked_topics", [])]

    # Level diagnosis from total + hard share.
    hard_share = current["hard"] / total if total else 0
    if total >= aim["target"]:
        level = "Placement-ready level"
    elif total >= 250 or (total >= 150 and hard_share >= 0.15):
        level = "Advanced"
    elif total >= 100:
        level = "Intermediate"
    elif total >= 30:
        level = "Building"
    elif total > 0:
        level = "Beginner"
    else:
        level = "Starting from zero"

    # Which difficulty lags furthest behind the company's target mix.
    mix = [("Easy", current["easy"], aim["easy"]), ("Medium", current["medium"], aim["med"]),
           ("Hard", current["hard"], aim["hard"])]
    lagging = min(mix, key=lambda m: (m[1] / m[2]) if m[2] else 1)
    lagging_difficulty = lagging[0] if total and lagging[1] < lagging[2] else None

    # Language analysis: what they actually solve in vs what the
    # company interviews in (from other_skills / skills text).
    language_stats = stats.get("language_stats") or {}
    strongest_language = None
    if isinstance(language_stats, dict) and language_stats:
        strongest_language = max(language_stats.items(), key=lambda kv: kv[1] or 0)[0]

    readiness_pct = min(100, round(100 * total / aim["target"])) if aim["target"] else 100

    # Consistency verdict from real activity.
    active_days = effort.get("active_days", 0)
    streak = effort.get("streak", 0)
    completion = effort.get("completion_rate")
    if streak >= 5 or active_days >= 5:
        consistency = f"Strong habit — {active_days} active days this week, {streak}-day streak. The plan trusts you with more."
    elif active_days >= 3:
        consistency = f"Building habit — {active_days} active days this week. Two more active days a week changes everything."
    elif active_days > 0 or completion is not None:
        consistency = "Habit is shaky right now — the plan eases the load so showing up daily gets easy again."
    else:
        consistency = "No activity history yet — the plan starts steady and adapts from your first week."

    risks = []
    if required_pace > 8:
        risks.append(f"Gap needs {required_pace}/day — above the safe cap, so top topics are prioritised over covering everything.")
    if year >= 4 and gap > aim["target"] * 0.5:
        risks.append("Final year with over half the target still to go — mocks and top-topic revision matter more than new topics now.")
    if lagging_difficulty == "Hard" and year >= 3 and total >= 100:
        risks.append("Hard problems are your lagging difficulty — dream companies filter on exactly these.")
    if not total:
        risks.append("No LeetCode score linked yet — link your profile so the plan can measure you for real.")

    return {
        "year_label": YEAR_STRATEGY[year]["label"],
        "year_focus": YEAR_STRATEGY[year]["focus"],
        "gap": gap,
        "gap_easy": max(0, aim["easy"] - current["easy"]),
        "gap_medium": max(0, aim["med"] - current["medium"]),
        "gap_hard": max(0, aim["hard"] - current["hard"]),
        "required_pace": required_pace,
        "pace_feasible": required_pace <= 8,
        "top_topics": ranked[:3],
        "process": list((company or {}).get("process") or []),
        "other_skills": list((company or {}).get("other_skills") or []),
        "role": (company or {}).get("role"),
        "level": level,
        "lagging_difficulty": lagging_difficulty,
        "strongest_language": strongest_language,
        "readiness_pct": readiness_pct,
        "consistency": consistency,
        "risks": risks,
    }


def build_schedule(weeks_total: int, year: int, aim: dict, status: str,
                   aim_name: str | None = None, effort: dict | None = None,
                   required_pace: int = 0, process: list | None = None) -> list[dict]:
    """Week-by-week topic rotation until placements.

    Order: the aim company's ranked topics first (from the researched
    company profile), then Foundation -> Intermediate -> Advanced for
    the rest. Later cycles repeat the top topics at harder difficulty.
    Companies with no coding round get aptitude/case topics instead.
    Effort mode adjusts pace: STRONG +1/day, WEAK lighter (see the
    rules block at the top of this file). The pace also honours the
    student's own gap: when closing their gap needs more than the year
    base pace, the plan runs at the required pace (cap 8/day; a weak
    week still eases off — the note in the plan says so honestly).
    The final weeks switch to interview-round preparation mapped to
    the aim company's real hiring process.
    """
    pace = _ADAPTIVE_YEAR_PACE.get(year, 4)
    effort = effort or {}
    mode = effort.get("mode")
    if mode == "strong" or status == "AHEAD":
        daily_pace = min(8, pace + 1)
    elif mode == "weak":
        daily_pace = max(effort.get("pace_floor", 2), pace - 2)
    else:
        daily_pace = pace
    if mode != "weak" and required_pace > daily_pace:
        daily_pace = min(8, required_pace)
    profile = company_profile(aim_name) if aim_name else None
    coding = True if profile is None else profile.get("coding_round") is not False
    if coding:
        cycle = ordered_topics(aim_name)
    else:
        cycle = non_coding_topics(profile)
    ranked = [t["topic"] for t in (profile or {}).get("ranked_topics", [])] if coding else []
    # Final interview-prep phase: last weeks mapped to the company's
    # real process rounds (only when the runway is long enough).
    rounds = [r for r in (process or []) if r]
    final_weeks = min(6, max(2, weeks_total // 8)) if weeks_total >= 8 and rounds else 0
    schedule = []
    for w in range(1, weeks_total + 1):
        if final_weeks and w > weeks_total - final_weeks:
            idx = min(len(rounds) - 1, (w - (weeks_total - final_weeks) - 1) * len(rounds) // final_weeks)
            topic, phase = f"Interview prep — {rounds[idx]}", "Interview prep"
            difficulty = "Hard" if coding else "Medium"
        elif status == "BEHIND" and w == 1 and mode != "strong":
            topic, phase = "Revision & catch-up", "Catch-up"
            difficulty = "Easy"
        else:
            idx = (w - 1) % len(cycle)
            topic = cycle[idx]
            cycle_no = (w - 1) // len(cycle)
            if topic in FOUNDATION_TOPICS:
                phase = "Foundation"
            elif topic in INTERMEDIATE_TOPICS:
                phase = "Intermediate"
            elif topic in ADVANCED_TOPICS:
                phase = "Advanced"
            else:
                phase = "Company focus" if coding else "Aptitude & case"
            base = topic_difficulty(aim_name, topic) if coding else "Medium"
            difficulty = shift_difficulty(base, cycle_no + (1 if mode == "strong" else -1 if mode == "weak" else 0))
        schedule.append({
            "week": w, "phase": phase, "topic": topic,
            "weekly_target": daily_pace * 6, "daily_pace": daily_pace,
            "difficulty": difficulty, "focus": topic in ranked[:3] or topic in aim.get("extras", []),
        })
    return schedule


def generate_adaptive_plan(profile: dict, stats: dict | None, recent_activity: list[dict],
                           task_counts: dict | None = None,
                           leetcode_delta: int | None = None) -> tuple[str, dict]:
    """Company-targeted adaptive plan. Pure + deterministic: same inputs,
    same plan. Returns (plan_text, meta); meta carries the DB row fields
    (year / languages / focus areas) the router stores.
    """
    stats = stats or {}
    raw_year = profile.get("year_of_study")
    if raw_year is None:
        raw_year = profile.get("year")
    year = max(1, _coerce_year(raw_year))

    field = profile.get("target_job_field") or profile.get("target_field") or "SWE"
    aim_name = (profile.get("aim_company") or "TCS Ninja").strip()
    aim = COMPANY_TIERS.get(aim_name)
    if aim is None:
        aim_name, aim = "TCS Ninja", COMPANY_TIERS["TCS Ninja"]

    # Live stats rows use leetcode_* columns; accept the frontend aliases too.
    current_total = int(stats.get("leetcode_total_solved", stats.get("total_solved", 0)) or 0)
    easy = int(stats.get("leetcode_easy", stats.get("easy_solved", 0)) or 0)
    medium = int(stats.get("leetcode_medium", stats.get("medium_solved", 0)) or 0)
    hard = int(stats.get("leetcode_hard", stats.get("hard_solved", 0)) or 0)
    target_total = aim["target"]
    gap_label, gap_remaining = compute_gap(current_total, target_total)
    weeks_total = weeks_until_placement(year)

    recent_activity = recent_activity or []
    active_days = len([a for a in recent_activity if (a.get("problems_solved", 0) or 0) > 0 or (a.get("tasks_completed", 0) or 0) > 0])
    completion_pct = (len([a for a in recent_activity if (a.get("tasks_completed", 0) or 0) >= 3]) / max(1, len(recent_activity))) * 100
    gap_ratio = current_total / target_total if target_total else 0
    status = compute_status(completion_pct, active_days, gap_ratio)
    days_left = weeks_total * 7
    effort = assess_effort(recent_activity, task_counts, leetcode_delta, year, days_left)
    company = company_profile(aim_name)
    coding = True if company is None else company.get("coding_round") is not False
    analysis = analyse_student(
        year, aim_name, aim, company,
        {"total": current_total, "easy": easy, "medium": medium, "hard": hard},
        weeks_total, stats=stats, effort=effort,
    )
    student_name = (profile.get("full_name") or "").strip()

    schedule = build_schedule(weeks_total, year, aim, status, aim_name=aim_name, effort=effort,
                              required_pace=analysis["required_pace"], process=analysis["process"])
    pace = schedule[0]["daily_pace"] if schedule else _ADAPTIVE_YEAR_PACE.get(year, 4)

    lines = []
    lines.append(f"# Your {aim_name} Placement Plan — {TIER_LABEL[aim['tier']]} Tier")
    lines.append(f"**Aim:** {aim_name}  •  **Year:** {year}  •  **Weeks left:** {weeks_total}")
    lines.append(f"**Status:** {status}  •  **Gap:** {gap_label} ({gap_remaining} problems to go)")
    lines.append(f"**Target:** {target_total} total  (Easy {aim['easy']} · Med {aim['med']} · Hard {aim['hard']})")
    lines.append(f"**Current:** {current_total} total (Easy {easy} · Med {medium} · Hard {hard})\n")
    # --- The analysis: this student's year + chosen company + real
    # numbers. This is what makes the plan unique to them. ---
    who = f"{student_name}, this" if student_name else "This"
    lines.append("## Your analysis")
    lines.append(f"{who} plan was built for a Year {year} student aiming at {aim_name}"
                 + (f" ({analysis['role']})" if analysis["role"] else "") + ".")
    lines.append(f"- **Your year:** {analysis['year_label']} — {analysis['year_focus']}")
    if coding:
        lines.append(f"- **Your gap to {aim_name}:** {analysis['gap']} problems "
                     f"(Easy {analysis['gap_easy']} · Medium {analysis['gap_medium']} · Hard {analysis['gap_hard']}) "
                     f"in {weeks_total} weeks.")
        if analysis["gap"] == 0:
            lines.append("- **Your pace:** target reached — revision and mocks keep you sharp.")
        elif analysis["pace_feasible"]:
            lines.append(f"- **Your pace:** {analysis['required_pace']} problem{'s' if analysis['required_pace'] != 1 else ''}/day closes your gap in time; "
                         f"this plan runs at {pace}/day.")
        else:
            lines.append(f"- **Your pace:** closing the full gap needs {analysis['required_pace']}/day, "
                         f"above the safe cap — this plan runs at {pace}/day and prioritises "
                         f"{aim_name}'s top topics first, so every problem counts double.")
    if analysis["top_topics"]:
        lines.append(f"- **{aim_name}'s top topics for you:** {', '.join(analysis['top_topics'])} — these come first and repeat harder.")
    if coding:
        lines.append(f"- **Your level:** {analysis['level']} — {analysis['readiness_pct']}% of {aim_name}'s {target_total}-problem bar."
                     + (f" Your lagging difficulty is **{analysis['lagging_difficulty']}** — the plan weights it heavier." if analysis["lagging_difficulty"] else ""))
        if analysis["strongest_language"]:
            lines.append(f"- **Your language:** you solve mostly in {analysis['strongest_language']} — keep it as your interview language and go deep, not wide.")
        lines.append(f"- **Your consistency:** {analysis['consistency']}")
        if analysis["gap"] and pace:
            weeks_to_close = -(-analysis["gap"] // (pace * 6))
            close_date = today_ist() + datetime.timedelta(weeks=weeks_to_close)
            lines.append(f"- **Your milestones:** at {pace}/day you close the gap in ~{weeks_to_close} weeks "
                         f"(around {close_date.strftime('%d %b %Y')}); checkpoints at "
                         f"{current_total + analysis['gap'] // 4}, {current_total + analysis['gap'] // 2} and "
                         f"{current_total + 3 * analysis['gap'] // 4} problems.")
        for risk in analysis["risks"]:
            lines.append(f"- **Watch out:** {risk}")
    if analysis["other_skills"]:
        lines.append(f"- **Beyond problems:** {', '.join(analysis['other_skills'][:3])}.")
    if analysis["process"]:
        lines.append(f"- **{aim_name}'s hiring rounds:** {' → '.join(analysis['process'])}. "
                     f"Your final weeks prepare for these rounds by name.")
    lines.append("")

    # --- Progress update: performance trend vs remaining time. This is
    # the daily re-analysis — the plan the student sees is always the
    # updated one, built from how they actually performed. ---
    progress = analyse_progress(recent_activity, analysis["gap"], weeks_total)
    if progress:
        lines.append("## Progress update")
        lines.append(f"- **Last 7 days:** {progress['last7']['problems']} problems, "
                     f"{progress['last7']['tasks']} tasks done, {progress['last7']['active_days']} active days "
                     f"(previous week: {progress['prev7']['problems']} problems) — trend **{progress['trend']}**.")
        if progress["verdict"] == "ahead":
            lines.append(f"- **Projection:** at your current rate (~{progress['weekly_rate']}/week) you close the gap "
                         f"in ~{progress['projected_weeks']} weeks, well inside your {weeks_total} weeks left. Ahead of schedule.")
        elif progress["verdict"] == "on-track":
            lines.append(f"- **Projection:** at your current rate (~{progress['weekly_rate']}/week) you close the gap "
                         f"in ~{progress['projected_weeks']} weeks — inside your {weeks_total} weeks left, but with little slack. Stay consistent.")
        elif progress["verdict"] == "behind":
            lines.append(f"- **Projection:** at your current rate (~{progress['weekly_rate']}/week) the gap needs "
                         f"~{progress['projected_weeks']} weeks but only {weeks_total} are left — so this updated plan "
                         f"raises the pace to {pace}/day and puts {aim_name}'s top topics first.")
        lines.append("- This plan was re-analysed today from your performance, remaining time and skills — it is the updated version, not the old one.")
        lines.append("")
    lines.append(f"## What {aim_name} looks for")
    lines.append(f"Package: {aim['package']}  •  Difficulty: {aim['difficulty']}")
    lines.append(f"Skills: {', '.join(aim['skills'])}")
    lines.append(f"Beyond code: {', '.join(aim['extras_list'])}")
    lines.append(f"{aim['chance']}\n")
    if gap_label == "READY":
        lines.append("Target reached — this plan keeps you sharp with revision and mocks until placements.\n")
    if effort["mode"] == "strong":
        lines.append(f"Strong week — pace raised to {pace} problems/day with stretch problems from {aim_name}'s top topics. Keep it going!\n")
    elif effort["mode"] == "weak":
        lines.append(f"Lighter week ahead — pace eased to {pace} problems/day, weak topics repeat with a gentle catch-up. Small steps still count.\n")
    elif status == "AHEAD":
        lines.append(f"You're ahead of your plan — pace raised to {pace} problems/day.\n")
    if status == "BEHIND" and effort["mode"] != "weak":
        lines.append("You're behind — this week is revision & catch-up, and unfinished tasks carry forward.\n")
    if not coding:
        lines.append(f"{aim_name} has no coding round for this role — this plan builds aptitude, case and communication skills instead of LeetCode.\n")
    lines.append("## Your schedule until 4th-year placements")
    for s in schedule:
        lines.append(f"**Week {s['week']}: {s['topic']}**  _({s['phase']})_")
        if coding:
            lines.append(f"- Daily pace: {s['daily_pace']} problems/day, 6 days/week → {s['weekly_target']}/week · Difficulty: {s['difficulty']}")
        else:
            lines.append(f"- Daily pace: {s['daily_pace']} practice sets/day, 6 days/week → {s['weekly_target']}/week")
        if s.get("focus"):
            lines.append(f"- Focus area for {aim_name}: {s['topic']}")
        lines.append("")
    lines.append("## Your exact schedule")
    lines.append("- Morning: 45 min theory of the week's topic.")
    if coding:
        lines.append(f"- Afternoon: Solve {pace} LeetCode problems in your core language.")
    else:
        lines.append(f"- Afternoon: {pace} aptitude/case practice sets, timed.")
    lines.append("- Evening: Review mistakes + mark today's tasks done.")
    lines.append("- Weekend: 1 mock interview / revision of the week.")
    lines.append("\n_Plan re-checks itself every day from your real progress. Keep showing up._")

    meta = {
        "status": status, "gap_label": gap_label, "gap_remaining": gap_remaining,
        "target": target_total, "current": current_total,
        "weeks_left": weeks_total, "tier": aim["tier"], "aim": aim_name,
        "year": year, "daily_pace": pace,
        "effort_mode": effort["mode"], "effort_reason": effort["reason"],
        "active_days_7": effort["active_days"], "streak_days": effort["streak"],
        "coding_round": coding,
        "required_pace": analysis["required_pace"],
        "pace_feasible": analysis["pace_feasible"],
        "year_label": analysis["year_label"],
        "gap_easy": analysis["gap_easy"], "gap_medium": analysis["gap_medium"],
        "gap_hard": analysis["gap_hard"],
        "level": analysis["level"], "readiness_pct": analysis["readiness_pct"],
        "lagging_difficulty": analysis["lagging_difficulty"],
        "strongest_language": analysis["strongest_language"],
        "progress": progress,
        "ranked_topics": [t["topic"] for t in (company or {}).get("ranked_topics", [])],
        "recommended_languages": FIELD_CORE_LANGUAGES.get(field, FIELD_CORE_LANGUAGES["SWE"]),
        "focus_areas": list(aim.get("skills", [])[:3]),
    }
    return "\n".join(lines), meta


def analyse_progress(activity: list[dict], gap: int, weeks_total: int,
                     today: datetime.date | None = None) -> dict | None:
    """Performance-over-time analysis (owner concept, 2026-12-22): as
    days go on, the AI re-reads the student's performance, remaining
    time and skills, and updates the plan from the trend — not just
    today's snapshot. Returns None until there is real history."""
    activity = activity or []
    if len(activity) < 3:
        return None
    today = today or today_ist()

    def window(days_ago_start: int, days_ago_end: int) -> dict:
        rows = []
        for a in activity:
            d = _activity_date(a)
            if d is None:
                continue
            age = (today - d).days
            if days_ago_end <= age < days_ago_start:
                rows.append(a)
        return {
            "problems": sum(int(a.get("problems_solved") or 0) for a in rows),
            "tasks": sum(int(a.get("tasks_completed") or 0) for a in rows),
            "active_days": len([a for a in rows if _is_active(a)]),
        }

    last7 = window(7, 0)
    prev7 = window(14, 7)
    last14 = window(14, 0)
    # Weekly solving rate from real problems; fall back to tasks done.
    weekly_rate = last14["problems"] / 2 if last14["problems"] else last14["tasks"] / 2
    if last7["problems"] > prev7["problems"] * 1.2 and last7["problems"] >= 5:
        trend = "rising"
    elif prev7["problems"] > 0 and last7["problems"] < prev7["problems"] * 0.6:
        trend = "falling"
    else:
        trend = "steady"
    projected_weeks = None
    verdict = None
    if gap > 0 and weekly_rate > 0:
        projected_weeks = -(-gap // max(1, round(weekly_rate)))
        if projected_weeks <= weeks_total * 0.8:
            verdict = "ahead"
        elif projected_weeks <= weeks_total:
            verdict = "on-track"
        else:
            verdict = "behind"
    elif gap == 0:
        verdict = "ahead"
    return {
        "last7": last7, "prev7": prev7, "trend": trend,
        "weekly_rate": round(weekly_rate, 1),
        "projected_weeks": projected_weeks, "verdict": verdict,
        "weeks_total": weeks_total,
    }


def week_topic_for(plan_text: str, current_week: int) -> tuple[int, str]:
    """(week, topic) for current_week, parsed from the stored plan text.

    Finds the '**Week N: topic**' line for current_week; falls back to
    week 1's line when the plan has no line for it yet.
    """
    topic = FOUNDATION_TOPICS[0]
    week = 1
    for line in plan_text.split("\n"):
        if line.startswith("**Week "):
            try:
                w = int(line.split(":")[0].replace("**Week ", "").strip())
                t = line.split(":", 1)[1].split("**")[0].strip()
            except (ValueError, IndexError):
                continue
            if w == current_week:
                return w, t
            if w == 1:
                week, topic = 1, t  # fallback: first week in the text
    return week, topic


def get_daily_tasks_for_today(plan_text: str, aim: dict, year: int, current_week: int,
                              effort: dict | None = None, aim_name: str | None = None,
                              weak_topic: str | None = None) -> list[dict]:
    """Today's tasks for the CURRENT week of the plan (not week 1).

    Effort-aware: STRONG adds a stretch task from the aim company's top
    focus topic; WEAK lightens the load, repeats the weak topic and adds
    one gentle catch-up task. Non-coding companies get aptitude/case
    tasks — LeetCode is never forced on them.
    """
    week, topic = week_topic_for(plan_text, current_week)
    effort = effort or {}
    mode = effort.get("mode", "steady")
    base_pace = _ADAPTIVE_YEAR_PACE.get(year, 4)
    if mode == "strong":
        pace = min(8, base_pace + 1)
    elif mode == "weak":
        pace = max(effort.get("pace_floor", 2), base_pace - 2)
    else:
        pace = base_pace
    profile = company_profile(aim_name) if aim_name else None
    coding = True if profile is None else profile.get("coding_round") is not False
    if not coding:
        tasks = [
            {"week": week, "topic": topic, "task_description": f"{pace} timed aptitude/case practice sets ({topic})"},
            {"week": week, "topic": topic, "task_description": f"45-min study: {topic}"},
        ]
        if mode == "weak":
            tasks.append({"week": week, "topic": topic,
                          "task_description": "Gentle catch-up: redo one set you found hard — small steps count"})
        elif mode == "strong":
            tasks.append({"week": week, "topic": topic,
                          "task_description": "Stretch: one full mock case/aptitude test, timed"})
        return tasks
    tasks = [
        {"week": week, "topic": topic, "task_description": f"Solve {pace} {topic} problems on LeetCode"},
        {"week": week, "topic": topic, "task_description": f"45-min theory revision of {topic}"},
    ]
    ranked = [t["topic"] for t in (profile or {}).get("ranked_topics", [])]
    if mode == "strong" and ranked:
        stretch = ranked[0] if ranked[0] != topic else (ranked[1] if len(ranked) > 1 else ranked[0])
        tasks.append({"week": week, "topic": stretch,
                      "task_description": f"Stretch: 1 harder {stretch} problem (top topic for {aim_name})"})
    elif mode == "weak":
        repeat = weak_topic or topic
        tasks.append({"week": week, "topic": repeat,
                      "task_description": f"Gentle catch-up: revisit {repeat} basics — small steps count"})
    elif topic in aim.get("extras", []) or topic in ranked[:3]:
        tasks.append({"week": week, "topic": topic, "task_description": f"Deep-dive: {topic} (key for {aim_name or aim.get('aim', 'your aim company')})"})
    return tasks


# ---------------------------------------------------------------------------
# Researched company profiles + effort adaptation + reminders.
# company_profiles.json is the single source of truth for the 50 aim
# companies (researched, sourced; "not confirmed" where unverified).
# The frontend copy (src/companyProfiles.js) is generated from it by
# scripts/sync_company_profiles.py — never edit the generated file.
# ---------------------------------------------------------------------------

_BANK_TOPICS = FOUNDATION_TOPICS + INTERMEDIATE_TOPICS + ADVANCED_TOPICS
_DIFFICULTY_STEPS = ["Easy", "Medium", "Hard"]
_company_profiles_cache: dict | None = None


def _load_company_profiles() -> dict:
    global _company_profiles_cache
    if _company_profiles_cache is None:
        path = os.path.join(os.path.dirname(__file__), "company_profiles.json")
        try:
            with open(path, encoding="utf-8") as fh:
                data = json.load(fh)
            _company_profiles_cache = {c["short"]: c for c in data.get("companies", [])}
        except Exception:
            _company_profiles_cache = {}
    return _company_profiles_cache


# Aim names that are tracks of a researched company share its profile.
_PROFILE_ALIASES = {"TCS Ninja": "TCS", "TCS Digital": "TCS", "Infosys PP": "Infosys"}


def company_profile(aim_name: str | None) -> dict | None:
    if not aim_name:
        return None
    profiles = _load_company_profiles()
    return profiles.get(aim_name) or profiles.get(_PROFILE_ALIASES.get(aim_name, ""))


def ordered_topics(aim_name: str | None) -> list[str]:
    """Week topic order: aim company's ranked topics first, then the
    remaining bank topics in Foundation -> Intermediate -> Advanced
    order. Every bank topic appears exactly once per cycle."""
    profile = company_profile(aim_name)
    ranked = []
    for t in (profile or {}).get("ranked_topics", []):
        name = t.get("topic")
        if name in _BANK_TOPICS and name not in ranked:
            ranked.append(name)
    return ranked + [t for t in _BANK_TOPICS if t not in ranked]


def topic_difficulty(aim_name: str | None, topic: str) -> str:
    profile = company_profile(aim_name)
    for t in (profile or {}).get("ranked_topics", []):
        if t.get("topic") == topic and t.get("difficulty") in _DIFFICULTY_STEPS:
            return t["difficulty"]
    if topic in FOUNDATION_TOPICS:
        return "Easy"
    if topic in INTERMEDIATE_TOPICS:
        return "Medium"
    return "Hard"


def shift_difficulty(base: str, steps: int) -> str:
    idx = _DIFFICULTY_STEPS.index(base) if base in _DIFFICULTY_STEPS else 1
    return _DIFFICULTY_STEPS[max(0, min(2, idx + steps))]


def non_coding_topics(profile: dict | None) -> list[str]:
    """Plan topics for companies with no coding round (aptitude/case)."""
    topics = ["Aptitude & Reasoning", "Case Practice", "Communication", "Business Awareness"]
    for skill in (profile or {}).get("other_skills", []):
        label = str(skill).strip()
        if label and label not in topics and len(label) <= 40:
            topics.append(label)
    return topics


def _activity_date(row: dict) -> datetime.date | None:
    raw = row.get("date")
    if isinstance(raw, datetime.date):
        return raw
    try:
        return datetime.date.fromisoformat(str(raw)[:10])
    except (TypeError, ValueError):
        return None


def _is_active(row: dict) -> bool:
    return bool((row.get("tasks_completed") or 0) > 0
                or (row.get("problems_solved") or 0) > 0
                or (row.get("login_count") or 0) > 0)


def active_streak(activity: list[dict], today: datetime.date | None = None) -> int:
    """Consecutive active days ending today or yesterday (IST dates)."""
    today = today or today_ist()
    active = {_activity_date(a) for a in activity if _is_active(a)}
    active.discard(None)
    streak = 0
    day = today if today in active else today - datetime.timedelta(days=1)
    while day in active:
        streak += 1
        day -= datetime.timedelta(days=1)
    return streak


def missed_day_streak(activity: list[dict], today: datetime.date | None = None) -> int:
    """Whole days with no activity before today (0 = active yesterday)."""
    today = today or today_ist()
    active = {_activity_date(a) for a in activity if _is_active(a)}
    active.discard(None)
    if not active:
        return 0  # no history yet — never nag a brand-new student
    missed = 0
    day = today - datetime.timedelta(days=1)
    while day not in active and missed < 30:
        missed += 1
        day -= datetime.timedelta(days=1)
    return missed


def assess_effort(activity: list[dict], task_counts: dict | None,
                  leetcode_delta: int | None, year: int, days_left: int,
                  today: datetime.date | None = None) -> dict:
    """Effort mode from the last 7 days. Exact rules: top of file."""
    activity = activity or []
    task_counts = task_counts or {}
    done = int(task_counts.get("done") or 0)
    missed = int(task_counts.get("missed") or 0)
    active_days = len([a for a in activity if _is_active(a)])
    streak = active_streak(activity, today)
    pace = _ADAPTIVE_YEAR_PACE.get(year, 4)
    pace_floor = 4 if year >= 4 else 2
    has_history = bool(activity) or (done + missed) > 0
    completion = done / (done + missed) if (done + missed) > 0 else None
    if not has_history:
        mode, reason = "steady", "New plan — starting at the normal pace."
    elif (completion is not None and completion >= 0.8 and active_days >= 5) or \
            (leetcode_delta is not None and leetcode_delta >= pace * 5):
        mode, reason = "strong", "Strong week — harder problems and a stretch task added."
    elif (completion is not None and completion < 0.4) or active_days <= 2:
        mode, reason = "weak", "Lighter week — smaller load, weak topic repeats, gentle catch-up."
    else:
        mode, reason = "steady", "Steady week — normal pace."
    return {
        "mode": mode, "reason": reason, "active_days": active_days,
        "streak": streak, "completion_rate": completion,
        "pace_floor": pace_floor, "days_left": days_left,
    }


def evaluate_yesterday(tasks: list[dict], yesterday: datetime.date) -> dict:
    """Done / missed / partial for yesterday's plan tasks.

    tasks: plan_tasks rows (created_at ISO strings, is_completed,
    completed_at). A task counts for yesterday when it was created on
    or before yesterday and not completed before yesterday.
    """
    done = missed = 0
    weak_topics: list[str] = []
    for t in tasks or []:
        created = str(t.get("created_at") or "")[:10]
        if not created or created > yesterday.isoformat():
            continue
        completed_at = str(t.get("completed_at") or "")[:10]
        if t.get("is_completed") and completed_at == yesterday.isoformat():
            done += 1
        elif not t.get("is_completed"):
            missed += 1
            if t.get("topic") and t["topic"] not in weak_topics:
                weak_topics.append(t["topic"])
    if done and missed:
        verdict = "partial"
    elif done:
        verdict = "done"
    elif missed:
        verdict = "missed"
    else:
        verdict = "none"
    return {"done": done, "missed": missed, "verdict": verdict,
            "weak_topic": weak_topics[0] if weak_topics else None}


def reminder_nudge(tasks_left: int, tasks_total: int, missed_days: int,
                   yesterday_verdict: str | None = None) -> dict:
    """Gentle in-app reminder from real data only. Escalates at 1/3/7
    missed days; tone always encouraging, never shaming."""
    if tasks_total > 0 and tasks_left <= 0:
        return {"level": "done", "message": "All today's tasks are done — great work! 🎉"}
    if missed_days >= 7:
        level = "day7"
        message = "It's been a week — no pressure. Today's plan is light, just start with one small task."
    elif missed_days >= 3:
        level = "day3"
        message = "A few days away is okay. Here's a lighter catch-up to ease back in."
    elif missed_days >= 1 or yesterday_verdict in ("missed", "partial"):
        level = "day1"
        message = "You missed yesterday, so here is a lighter catch-up. One task at a time."
    else:
        level = "today"
        message = f"{tasks_left} of {tasks_total} tasks left today — you've got this."
    if level != "today" and tasks_total > 0:
        message += f" ({tasks_left} of {tasks_total} tasks left today.)"
    return {"level": level, "message": message}
