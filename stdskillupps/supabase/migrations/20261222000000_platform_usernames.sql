-- CodeChef / GitHub / GeeksforGeeks profile linking, same configuration
-- as leetcode_username (owner request 2026-12-22). Idempotent.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS codechef_username text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS github_username text;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS gfg_username text;
