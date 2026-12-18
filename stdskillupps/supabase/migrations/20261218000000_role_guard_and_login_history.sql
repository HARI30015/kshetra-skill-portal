-- Fix audit jobs 2 (2026-12-18): role-escalation guard + login_history.
-- Idempotent: safe to re-run. The guard function + trigger and the
-- login_history table already exist in the live DB; this brings the
-- repo SQL in line and closes the INSERT arm of the role guard.
CREATE OR REPLACE FUNCTION public.prevent_role_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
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

CREATE TABLE IF NOT EXISTS public.login_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  role text,
  logged_in_at timestamptz DEFAULT now(),
  ip_address text
);

ALTER TABLE public.login_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "login_history_select_own_or_lecturer" ON public.login_history;
CREATE POLICY "login_history_select_own_or_lecturer"
  ON public.login_history FOR SELECT
  USING (user_id = auth.uid() OR public.is_lecturer());
