\set ON_ERROR_STOP on

-- PostgREST retries a request whose transaction fails with SQLSTATE 40001
-- (serialization_failure) or 40P01 (deadlock_detected), indefinitely. A
-- function that raises either as a deliberate refusal therefore hangs its
-- supabase-js caller and pins a pooled connection (20261109120000). Business
-- refusals use a final SQLSTATE such as 55000 instead. This guard runs over
-- every function after the full replay, so a new or re-created function
-- cannot reintroduce the pattern.
DO $$
DECLARE
  offenders text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO offenders
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosrc ~* $re$errcode\s*=\s*'(serialization_failure|deadlock_detected|40001|40P01)'$re$;
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'functions raise a PostgREST-retried SQLSTATE (use a final one such as 55000): %', offenders;
  END IF;
END $$;

\echo 'RPC REFUSALS NOT RETRYABLE: PASS'
