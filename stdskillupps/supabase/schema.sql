-- stdskillupps — Supabase schema
-- Run in the SQL editor (or via psql) against your Supabase project.
-- Requires: pgcrypto (for gen_random_uuid) — enabled by default on Supabase.

-- ============================================================
-- Extensions & grants
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

-- ============================================================
-- Helper: is_lecturer()
-- SECURITY DEFINER to avoid infinite recursion on profiles policies.
-- ============================================================
CREATE OR REPLACE FUNCTION public.is_lecturer()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'lecturer'
  );
$$;

-- ============================================================
-- Tables
-- ============================================================
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('student', 'lecturer')),
  full_name text,
  email text,
  avatar_path text,
  year int CHECK (year BETWEEN 1 AND 4),
  target_field text,
  aim_company text,
  leetcode_username text,
  codechef_username text,
  github_username text,
  gfg_username text,
  campustrack_username text,
  campustrack_score numeric,
  onboarded boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_path text;

CREATE TABLE IF NOT EXISTS public.placements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company text NOT NULL,
  role text NOT NULL,
  job_field text NOT NULL,
  languages text[] DEFAULT '{}',
  skills text[] DEFAULT '{}',
  notes text,
  package_lpa numeric,
  location text,
  drive_date date,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.student_stats (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  leetcode_total_solved int DEFAULT 0,
  leetcode_easy int DEFAULT 0,
  leetcode_medium int DEFAULT 0,
  leetcode_hard int DEFAULT 0,
  language_stats jsonb DEFAULT '{}',
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  year int,
  recommended_languages text[] DEFAULT '{}',
  focus_areas text[] DEFAULT '{}',
  plan text,
  created_at timestamptz DEFAULT now()
);

-- Daily tasks from the adaptive planner (one row per task; the
-- dashboard "Today's Map" card reads the unfinished ones).
CREATE TABLE IF NOT EXISTS public.plan_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  week int NOT NULL,
  topic text NOT NULL,
  task_description text NOT NULL,
  is_completed boolean DEFAULT false,
  completed_at timestamptz,
  created_at timestamptz DEFAULT now()
);

-- One snapshot row per student per day, so the planner can observe
-- daily development (tasks finished, problems solved, logins).
CREATE TABLE IF NOT EXISTS public.daily_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  date date NOT NULL,
  problems_solved int DEFAULT 0,
  tasks_completed int DEFAULT 0,
  login_count int DEFAULT 0,
  UNIQUE(profile_id, date)
);

-- Sign-in timestamps, for the dashboard streak. Live in the DB since
-- 2026-11; previously missing from this file (schema drift). The
-- backend /me/login-history endpoint reads logged_in_at exactly.
CREATE TABLE IF NOT EXISTS public.login_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  role text,
  logged_in_at timestamptz DEFAULT now(),
  ip_address text
);

-- Helpful indexes
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);
CREATE INDEX IF NOT EXISTS idx_placements_job_field ON public.placements(job_field);
CREATE INDEX IF NOT EXISTS idx_recommendations_profile ON public.recommendations(profile_id);
CREATE INDEX IF NOT EXISTS idx_plan_tasks_profile ON public.plan_tasks(profile_id);
CREATE INDEX IF NOT EXISTS idx_daily_activity_profile ON public.daily_activity(profile_id);

-- ============================================================
-- Row Level Security
-- ============================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.placements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plan_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_activity ENABLE ROW LEVEL SECURITY;

-- ---------------- profiles ----------------
-- Role escalation guard (verified live in the DB 2026-12-18; previously
-- missing from this file — schema drift). Only a lecturer can change a
-- profile's role, on INSERT as well as UPDATE: without the INSERT arm a
-- student could create their own row with role='lecturer' directly
-- through PostgREST. The backend (service role, auth.uid() NULL) is
-- unaffected, so profile creation still works.
CREATE OR REPLACE FUNCTION public.prevent_role_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  -- Only a lecturer can set a profile's role to 'lecturer'. This arm
  -- covers INSERT (a student creating their own row) as well as UPDATE.
  -- Setting role='student' is always allowed, so self sign-up works.
BEGIN
  IF NEW.role = 'lecturer'
     AND auth.uid() IS NOT NULL
     AND NOT public.is_lecturer() THEN
    RAISE EXCEPTION 'Only a lecturer can change a profile role';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_prevent_role_escalation ON public.profiles;
CREATE TRIGGER profiles_prevent_role_escalation
  BEFORE INSERT OR UPDATE OF role ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_role_escalation();

-- Students: read/update their own row. Lecturers: full access.
CREATE POLICY "profiles_select_own_or_lecturer"
  ON public.profiles FOR SELECT
  USING (id = auth.uid() OR public.is_lecturer());

CREATE POLICY "profiles_update_own_or_lecturer"
  ON public.profiles FOR UPDATE
  USING (id = auth.uid() OR public.is_lecturer())
  WITH CHECK (id = auth.uid() OR public.is_lecturer());

CREATE POLICY "profiles_insert_own_or_lecturer"
  ON public.profiles FOR INSERT
  WITH CHECK (id = auth.uid() OR public.is_lecturer());

CREATE POLICY "profiles_delete_lecturer"
  ON public.profiles FOR DELETE
  USING (public.is_lecturer());

-- ---------------- placements ----------------
-- Any authenticated user can read. Only lecturers can write.
CREATE POLICY "placements_select_authenticated"
  ON public.placements FOR SELECT
  USING (auth.role() = 'authenticated');

CREATE POLICY "placements_lecturer_insert"
  ON public.placements FOR INSERT
  WITH CHECK (public.is_lecturer());

CREATE POLICY "placements_lecturer_update"
  ON public.placements FOR UPDATE
  USING (public.is_lecturer())
  WITH CHECK (public.is_lecturer());

CREATE POLICY "placements_lecturer_delete"
  ON public.placements FOR DELETE
  USING (public.is_lecturer());

-- ---------------- student_stats ----------------
-- Students: read/update their own. Lecturers: full access.
CREATE POLICY "student_stats_select_own_or_lecturer"
  ON public.student_stats FOR SELECT
  USING (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "student_stats_upsert_own_or_lecturer"
  ON public.student_stats FOR INSERT
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "student_stats_update_own_or_lecturer"
  ON public.student_stats FOR UPDATE
  USING (profile_id = auth.uid() OR public.is_lecturer())
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "student_stats_delete_lecturer"
  ON public.student_stats FOR DELETE
  USING (public.is_lecturer());

-- ---------------- recommendations ----------------
-- Students: read their own. Lecturers: full access.
CREATE POLICY "recommendations_select_own_or_lecturer"
  ON public.recommendations FOR SELECT
  USING (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "recommendations_lecturer_insert"
  ON public.recommendations FOR INSERT
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "recommendations_lecturer_delete"
  ON public.recommendations FOR DELETE
  USING (public.is_lecturer());

-- ---------------- plan_tasks ----------------
-- Students: read/update their own tasks. Lecturers: full access.
CREATE POLICY "plan_tasks_select_own_or_lecturer"
  ON public.plan_tasks FOR SELECT
  USING (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "plan_tasks_upsert_own_or_lecturer"
  ON public.plan_tasks FOR INSERT
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "plan_tasks_update_own_or_lecturer"
  ON public.plan_tasks FOR UPDATE
  USING (profile_id = auth.uid() OR public.is_lecturer())
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "plan_tasks_delete_lecturer"
  ON public.plan_tasks FOR DELETE
  USING (public.is_lecturer());

-- ---------------- daily_activity ----------------
-- Students: read their own snapshots. Lecturers: full access.
CREATE POLICY "daily_activity_select_own_or_lecturer"
  ON public.daily_activity FOR SELECT
  USING (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "daily_activity_upsert_own_or_lecturer"
  ON public.daily_activity FOR INSERT
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

CREATE POLICY "daily_activity_update_own_or_lecturer"
  ON public.daily_activity FOR UPDATE
  USING (profile_id = auth.uid() OR public.is_lecturer())
  WITH CHECK (profile_id = auth.uid() OR public.is_lecturer());

-- ---------------- login_history ----------------
-- Sign-in timestamps: each user reads only their own rows.
ALTER TABLE public.login_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY "login_history_select_own_or_lecturer"
  ON public.login_history FOR SELECT
  USING (user_id = auth.uid() OR public.is_lecturer());

-- Lecturer-assigned tasks (2026-12-24)
create table if not exists public.lecturer_tasks (
  id uuid primary key default gen_random_uuid(),
  lecturer_id uuid references public.profiles(id) on delete set null,
  student_id uuid not null references public.profiles(id) on delete cascade,
  title text not null, description text, topic text, due_date date,
  is_completed boolean not null default false, completed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.lecturer_tasks enable row level security;
