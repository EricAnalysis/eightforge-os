\set ON_ERROR_STOP on

-- Workflow Assessment claim lifecycle integrity (20261108120000, enforced by 20261108130000).
-- Disposable fixtures only; the replay job drops the database. Elapsed time is
-- simulated by backdating a fixture's lease with the lifecycle trigger briefly
-- disabled, as the table owner; nothing in the product can do that.

INSERT INTO public.organizations (id, name) VALUES
  ('9a110000-0000-4000-8000-0000000000a1', 'Claim fencing org one'),
  ('9a110000-0000-4000-8000-0000000000a2', 'Claim fencing org two');

INSERT INTO public.workflow_intake_submissions (
  id, workflow_description, documents_involved, manual_checks,
  frequency_and_volume, exceptions, human_decisions, submitted_at, organization_id
) VALUES
  ('9a110000-0000-4000-8000-000000000001','success','docs','checks','daily','none','review',now() - interval '60 minutes','9a110000-0000-4000-8000-0000000000a1'),
  ('9a110000-0000-4000-8000-000000000002','failure','docs','checks','daily','none','review',now() - interval '59 minutes','9a110000-0000-4000-8000-0000000000a1'),
  ('9a110000-0000-4000-8000-000000000003','abandoned with call','docs','checks','daily','none','review',now() - interval '58 minutes','9a110000-0000-4000-8000-0000000000a1'),
  ('9a110000-0000-4000-8000-000000000004','abandoned pre dispatch','docs','checks','daily','none','review',now() - interval '57 minutes','9a110000-0000-4000-8000-0000000000a1'),
  ('9a110000-0000-4000-8000-000000000005','legacy','docs','checks','daily','none','review',now() - interval '56 minutes','9a110000-0000-4000-8000-0000000000a1'),
  ('9a110000-0000-4000-8000-000000000006','other org','docs','checks','daily','none','review',now() - interval '55 minutes','9a110000-0000-4000-8000-0000000000a2'),
  ('9a110000-0000-4000-8000-000000000007','legacy abandoned','docs','checks','daily','none','review',now() - interval '54 minutes','9a110000-0000-4000-8000-0000000000a1'),
  ('9a110000-0000-4000-8000-000000000008','short lease','docs','checks','daily','none','review',now() - interval '53 minutes','9a110000-0000-4000-8000-0000000000a1');

-- A canonical-shaped assessment payload for a submission (structure only).
CREATE FUNCTION pg_temp.wa_payload(p_submission uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'schemaVersion', 'workflow_assessment_v1', 'assessmentId', 'forgewing-workflow-assessment-fixture',
    'sourceSubmissionId', p_submission::text, 'authority', 'non_authoritative', 'requiresHumanReview', true,
    'workflowSteps', jsonb_build_array(
      jsonb_build_object('stepId', 'step-01-check', 'classification', 'RULE'),
      jsonb_build_object('stepId', 'step-02-decide', 'classification', 'HUMAN')))
$$;

-- Owner-only time travel for a fixture claim.
CREATE FUNCTION pg_temp.wa_expire(p_attempt uuid, p_ago interval) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET CONSTRAINTS public.workflow_assessment_attempts_success_requires_assessment IMMEDIATE;
  ALTER TABLE public.workflow_assessment_attempts DISABLE TRIGGER workflow_assessment_attempts_lifecycle;
  UPDATE public.workflow_assessment_attempts
  SET lease_expires_at = clock_timestamp() - p_ago,
      claimed_at = clock_timestamp() - p_ago - public.workflow_assessment_claim_lease()
  WHERE id = p_attempt;
  ALTER TABLE public.workflow_assessment_attempts ENABLE TRIGGER workflow_assessment_attempts_lifecycle;
  SET CONSTRAINTS public.workflow_assessment_attempts_success_requires_assessment DEFERRED;
END $$;

CREATE TEMP TABLE wa_claims (label text PRIMARY KEY, attempt_id uuid, token uuid, call_a uuid, call_b uuid);
GRANT ALL ON wa_claims TO service_role;

-- 1. Grants: the browser roles reach none of the lifecycle functions; the
--    internal helpers are not exposed to the application either.
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.claim_fenced_workflow_assessment_attempt(integer, uuid, uuid[], uuid[], integer)',
    'public.begin_workflow_assessment_provider_call(uuid, uuid, text, integer, text, text, integer)',
    'public.record_workflow_assessment_provider_call_result(uuid, uuid, uuid, text, text, text, text, integer, integer, integer)',
    'public.succeed_workflow_assessment_attempt(uuid, uuid, jsonb, text, text, text, text)',
    'public.fail_workflow_assessment_attempt(uuid, uuid, text)',
    'public.recover_abandoned_workflow_assessment_attempts(integer, text)',
    'public.read_workflow_assessment_attempt_health(integer)',
    'public.read_pending_workflow_assessments(integer)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE')
       OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'claim fencing grant wrong for %', f;
    END IF;
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.workflow_assessment_claim_core(integer, uuid, uuid[], uuid[], integer, text)',
    'public.assert_workflow_assessment_claim(uuid, uuid)',
    'public.workflow_assessment_token_digest(uuid)',
    'public.workflow_assessment_payload_problem(jsonb, uuid)',
    'public.record_workflow_assessment_call_observation(public.workflow_assessment_provider_calls, text, text, text, text, integer, integer, integer)'] LOOP
    IF has_function_privilege('service_role', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE')
       OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'internal claim helper exposed: %', f;
    END IF;
  END LOOP;
  IF has_table_privilege('service_role', 'public.workflow_assessment_provider_calls', 'INSERT')
     OR has_table_privilege('service_role', 'public.workflow_assessment_provider_calls', 'UPDATE')
     OR has_table_privilege('service_role', 'public.workflow_assessment_attempts', 'UPDATE')
     OR has_table_privilege('anon', 'public.workflow_assessment_provider_calls', 'SELECT')
     OR has_table_privilege('authenticated', 'public.workflow_assessment_provider_calls', 'SELECT') THEN
    RAISE EXCEPTION 'provider-call ledger table grants are wrong';
  END IF;
END $$;

SET request.jwt.claim.role = 'service_role';
SET ROLE service_role;

-- 2. A fenced claim issues a token whose hash only is stored, with a lease.
DO $$
DECLARE
  c record;
  a public.workflow_assessment_attempts;
BEGIN
  SELECT * INTO c FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000001', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10);
  IF c.attempt_id IS NULL OR c.claim_token IS NULL OR c.reservation_id IS NULL OR c.lease_expires_at IS NULL THEN
    RAISE EXCEPTION 'fenced claim incomplete: %', c;
  END IF;
  SELECT * INTO a FROM public.workflow_assessment_attempts WHERE id = c.attempt_id;
  IF a.claim_protocol <> 'fenced' OR a.claim_token_sha256 IS NULL
     OR a.claim_token_sha256 = c.claim_token::text OR position(c.claim_token::text IN to_jsonb(a)::text) > 0
     OR a.organization_id <> '9a110000-0000-4000-8000-0000000000a1' OR a.reservation_id <> c.reservation_id
     OR a.lease_expires_at - a.claimed_at <> interval '660 seconds' THEN
    RAISE EXCEPTION 'fenced attempt binding wrong: %', a;
  END IF;
  INSERT INTO wa_claims(label, attempt_id, token) VALUES ('success', c.attempt_id, c.claim_token);
END $$;

-- 3. Token-fenced accounting and sequencing.
DO $$
DECLARE
  s wa_claims;
  b record;
  v_status text;
BEGIN
  SELECT * INTO s FROM wa_claims WHERE label = 'success';
  -- Wrong and missing tokens are refused before any write.
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, gen_random_uuid(), 'A', 0,
      'claude-sonnet-4-6', repeat('a', 64), 400000);
    RAISE EXCEPTION 'a wrong token began a provider call';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_claim_token_mismatch' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, NULL, 'A', 0,
      'claude-sonnet-4-6', repeat('a', 64), 400000);
    RAISE EXCEPTION 'a missing token began a provider call';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  -- Stage B cannot precede stage A.
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'B', 0,
      'claude-sonnet-4-6', repeat('b', 64), 200000);
    RAISE EXCEPTION 'stage B began before stage A';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_call_sequence_invalid' THEN RAISE; END IF;
  END;
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_provider_calls WHERE attempt_id = s.attempt_id) THEN
    RAISE EXCEPTION 'a refused begin left an intent row';
  END IF;

  SELECT * INTO b FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'A', 0,
    'claude-sonnet-4-6', repeat('a', 64), 400000);
  UPDATE wa_claims SET call_a = b.call_id WHERE label = 'success';
  IF b.dispatch_deadline_at + interval '30 seconds' > (SELECT lease_expires_at FROM public.workflow_assessment_attempts WHERE id = s.attempt_id) THEN
    RAISE EXCEPTION 'dispatch deadline leaves no margin inside the lease';
  END IF;
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'A', 0,
      'claude-sonnet-4-6', repeat('a', 64), 400000);
    RAISE EXCEPTION 'stage A began twice';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  -- Stage B still waits for stage A to succeed.
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'B', 0,
      'claude-sonnet-4-6', repeat('b', 64), 200000);
    RAISE EXCEPTION 'stage B began while stage A was unresolved';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  -- Success cannot be recorded while a call is unresolved.
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      pg_temp.wa_payload(s.attempt_id), repeat('c', 64), 'claude-sonnet-4-6',
      'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'success with an unresolved call';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  -- Ordinary failure is refused while a dispatched call is unaccounted.
  BEGIN
    PERFORM public.fail_workflow_assessment_attempt(s.attempt_id, s.token, 'provider_failed');
    RAISE EXCEPTION 'failure with an unresolved call';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_call_unresolved' THEN RAISE; END IF;
  END;

  v_status := public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, b.call_id,
    'succeeded', 'claude-sonnet-4-6', 'req_fixture_a', 'end_turn', 14000, 14000, 260000);
  IF v_status <> 'recorded' THEN RAISE EXCEPTION 'first result not recorded: %', v_status; END IF;
  -- Duplicate identical report: idempotent. Conflicting report: refused.
  v_status := public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, b.call_id,
    'succeeded', 'claude-sonnet-4-6', 'req_fixture_a', 'end_turn', 14000, 14000, 260000);
  IF v_status <> 'already_recorded' THEN RAISE EXCEPTION 'duplicate result not idempotent: %', v_status; END IF;
  BEGIN
    PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, b.call_id,
      'provider_failed', NULL, 'req_other', NULL, NULL, NULL, 5);
    RAISE EXCEPTION 'a conflicting result rewrote a resolved call';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_call_result_conflict' THEN RAISE; END IF;
  END;
  -- The owner can never declare an outcome unknown; only recovery can.
  BEGIN
    PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, b.call_id,
      'outcome_unknown', NULL, NULL, NULL, NULL, NULL, 0);
    RAISE EXCEPTION 'the claim owner declared an unknown outcome';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  SELECT * INTO b FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'B', 0,
    'claude-sonnet-4-6', repeat('b', 64), 200000);
  UPDATE wa_claims SET call_b = b.call_id WHERE label = 'success';
  PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, b.call_id,
    'succeeded', 'claude-sonnet-4-6', 'req_fixture_b', 'end_turn', 20000, 4000, 130000);
END $$;

-- 4. One logical call = one call row = one observation, bound to the claim.
DO $$
DECLARE
  s wa_claims;
BEGIN
  SELECT * INTO s FROM wa_claims WHERE label = 'success';
  IF (SELECT count(*) FROM public.workflow_assessment_provider_calls WHERE attempt_id = s.attempt_id) <> 2
     OR (SELECT count(*) FROM public.forgewing_provider_call_observations o
         JOIN public.workflow_assessment_provider_calls c ON c.observation_id = o.id
         WHERE c.attempt_id = s.attempt_id) <> 2 THEN
    RAISE EXCEPTION 'call rows and observations are not one-to-one';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.workflow_assessment_provider_calls c
    JOIN public.workflow_assessment_attempts a ON a.id = c.attempt_id
    JOIN public.forgewing_provider_call_observations o ON o.id = c.observation_id
    WHERE c.attempt_id = s.attempt_id
      AND (c.organization_id <> a.organization_id OR c.reservation_id <> a.reservation_id
        OR c.claim_token_sha256 <> a.claim_token_sha256 OR c.source_submission_id <> a.source_submission_id
        OR o.organization_id <> a.organization_id OR o.reservation_id <> a.reservation_id
        OR o.request_digest_sha256 <> c.request_digest_sha256 OR o.workflow <> 'workflow_assessment'
        OR o.outcome <> c.status OR c.provider <> 'anthropic')) THEN
    RAISE EXCEPTION 'a provider call is not bound to its claim, reservation and organization';
  END IF;
END $$;

-- 5. Atomic success: structure, generation and linkage are checked; the pair commits together.
DO $$
DECLARE
  s wa_claims;
  r record;
BEGIN
  SELECT * INTO s FROM wa_claims WHERE label = 'success';
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000002'), repeat('c', 64), 'claude-sonnet-4-6',
      'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'an assessment for another submission was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000001') - 'workflowSteps', repeat('c', 64),
      'claude-sonnet-4-6', 'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'an assessment without steps was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      jsonb_set(pg_temp.wa_payload('9a110000-0000-4000-8000-000000000001'), '{requiresHumanReview}', 'false'),
      repeat('c', 64), 'claude-sonnet-4-6', 'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'an assessment without mandatory human review was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- The unqualified single-call template can never persist through the fenced path.
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000001'), repeat('c', 64), 'claude-sonnet-4-6',
      'forgewing-workflow-assessment', 'v9');
    RAISE EXCEPTION 'a single-call assessment persisted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, gen_random_uuid(),
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000001'), repeat('c', 64), 'claude-sonnet-4-6',
      'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'success with a wrong token';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.workflow_assessments WHERE source_submission_id = '9a110000-0000-4000-8000-000000000001') THEN
    RAISE EXCEPTION 'a refused success left an assessment';
  END IF;

  SELECT * INTO r FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
    pg_temp.wa_payload('9a110000-0000-4000-8000-000000000001'), repeat('c', 64), 'claude-sonnet-4-6',
    'forgewing-workflow-assessment-decomposed', 'v2');
  IF r.assessment_row_id IS NULL OR r.assessment_version <> 1 THEN RAISE EXCEPTION 'success result wrong: %', r; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.workflow_assessments w JOIN public.workflow_assessment_attempts a ON a.id = w.source_attempt_id
    WHERE w.id = r.assessment_row_id AND a.id = s.attempt_id AND a.status = 'succeeded'
      AND w.organization_id = '9a110000-0000-4000-8000-0000000000a1' AND w.review_status = 'pending_human_review'
      AND w.requires_human_review AND w.authority = 'non_authoritative') THEN
    RAISE EXCEPTION 'success did not commit the linked, review-pending pair';
  END IF;
  -- The token is dead once terminal: every claim-dependent write refuses it.
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000001'), repeat('c', 64), 'claude-sonnet-4-6',
      'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'a duplicate success was accepted';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_claim_terminal' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fail_workflow_assessment_attempt(s.attempt_id, s.token, 'provider_failed');
    RAISE EXCEPTION 'a succeeded attempt was failed';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  BEGIN
    PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, s.call_b,
      'succeeded', 'claude-sonnet-4-6', 'req_fixture_b', 'end_turn', 20000, 4000, 130000);
    RAISE EXCEPTION 'a terminal claim recorded a call result';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
END $$;

-- 6. The application role cannot link or forge assessments directly.
DO $$ BEGIN
  BEGIN
    INSERT INTO public.workflow_assessments (id, source_submission_id, assessment_version, schema_version,
      assessment, assessment_digest_sha256, model, prompt_template_id, prompt_template_version, source_attempt_id)
    SELECT gen_random_uuid(), '9a110000-0000-4000-8000-000000000002', 1, 'workflow_assessment_v1',
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000002'), repeat('d', 64), 'm', 'p', 'v',
      (SELECT attempt_id FROM wa_claims WHERE label = 'success');
    RAISE EXCEPTION 'a direct insert linked an assessment to an attempt';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.workflow_assessments (id, source_submission_id, assessment_version, schema_version,
      assessment, assessment_digest_sha256, model, prompt_template_id, prompt_template_version)
    VALUES (gen_random_uuid(), '9a110000-0000-4000-8000-000000000002', 1, 'workflow_assessment_v1',
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000002'), repeat('d', 64), 'm', 'p', 'v');
    RAISE EXCEPTION 'a direct application insert was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Workflow Assessment telemetry is written only by the fenced call ledger.
  BEGIN
    INSERT INTO public.forgewing_provider_call_observations (workflow, model, outcome, latency_ms)
    VALUES ('workflow_assessment', 'claude-sonnet-4-6', 'succeeded', 1);
    RAISE EXCEPTION 'a direct workflow assessment observation was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Other workflows keep their direct, best-effort telemetry.
  INSERT INTO public.forgewing_provider_call_observations (workflow, model, outcome, latency_ms)
  VALUES ('project_ask', 'claude-sonnet-4-6', 'succeeded', 1);
  BEGIN
    INSERT INTO public.workflow_assessment_provider_calls (attempt_id, organization_id, source_submission_id,
      reservation_id, claim_token_sha256, stage, stage_batch, provider, model, request_digest_sha256, timeout_ms,
      dispatch_deadline_at)
    SELECT a.id, a.organization_id, a.source_submission_id, a.reservation_id, a.claim_token_sha256, 'B', 1,
      'anthropic', 'm', repeat('e', 64), 1000, now()
    FROM public.workflow_assessment_attempts a WHERE a.id = (SELECT attempt_id FROM wa_claims WHERE label = 'success');
    RAISE EXCEPTION 'the application wrote the call ledger directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

-- 7. Ordinary terminal failure is claim-aware and idempotent, and keeps the
--    existing single automatic retry.
DO $$
DECLARE
  c record;
  b record;
  v text;
BEGIN
  SELECT * INTO c FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000002', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10);
  SELECT * INTO b FROM public.begin_workflow_assessment_provider_call(c.attempt_id, c.claim_token, 'A', 0,
    'claude-sonnet-4-6', repeat('a', 64), 400000);
  PERFORM public.record_workflow_assessment_provider_call_result(c.attempt_id, c.claim_token, b.call_id,
    'provider_timeout', 'claude-sonnet-4-6', NULL, NULL, NULL, NULL, 400000);
  BEGIN
    PERFORM public.fail_workflow_assessment_attempt(c.attempt_id, c.claim_token, 'claim_abandoned_pre_dispatch');
    RAISE EXCEPTION 'an owner forged a recovered failure class';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  v := public.fail_workflow_assessment_attempt(c.attempt_id, c.claim_token, 'provider_failed');
  IF v <> 'failed' THEN RAISE EXCEPTION 'failure not recorded: %', v; END IF;
  v := public.fail_workflow_assessment_attempt(c.attempt_id, c.claim_token, 'provider_failed');
  IF v <> 'already_failed' THEN RAISE EXCEPTION 'failure not idempotent: %', v; END IF;
  BEGIN
    PERFORM public.fail_workflow_assessment_attempt(c.attempt_id, gen_random_uuid(), 'provider_failed');
    RAISE EXCEPTION 'a wrong token reached a terminal attempt';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  IF (SELECT recovered_at FROM public.workflow_assessment_attempts WHERE id = c.attempt_id) IS NOT NULL THEN
    RAISE EXCEPTION 'an ordinary failure was marked recovered';
  END IF;
  -- Ordinary failure of attempt 1 leaves exactly one automatic retry.
  SELECT * INTO c FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000002', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10);
  IF c.attempt_number IS DISTINCT FROM 2 THEN RAISE EXCEPTION 'ordinary retry not claimable: %', c; END IF;
  PERFORM public.fail_workflow_assessment_attempt(c.attempt_id, c.claim_token, 'assessment_not_produced');
  IF EXISTS (SELECT 1 FROM public.claim_fenced_workflow_assessment_attempt(2,
      '9a110000-0000-4000-8000-000000000002', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10)) THEN
    RAISE EXCEPTION 'a third attempt was claimed';
  END IF;
END $$;

-- 7b. Delayed dispatch: a call that cannot finish inside the remaining lease
--     (plus the recording margin) is never begun, so it is never dispatched.
DO $$
DECLARE c record;
BEGIN
  SELECT * INTO c FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000008', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10);
  INSERT INTO wa_claims(label, attempt_id, token) VALUES ('short_lease', c.attempt_id, c.claim_token);
END $$;
RESET ROLE;
-- 100 seconds of lease left.
SELECT count(pg_temp.wa_expire(attempt_id, interval '-100 seconds')) AS expired FROM wa_claims WHERE label = 'short_lease';
SET ROLE service_role;
DO $$
DECLARE s wa_claims; b record;
BEGIN
  SELECT * INTO s FROM wa_claims WHERE label = 'short_lease';
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'A', 0,
      'claude-sonnet-4-6', repeat('a', 64), 400000);
    RAISE EXCEPTION 'a call longer than the remaining lease began';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_insufficient_lease' THEN RAISE; END IF;
  END;
  -- 100 s left: 71 s + 30 s margin does not fit, 69 s does.
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'A', 0,
      'claude-sonnet-4-6', repeat('a', 64), 71000);
    RAISE EXCEPTION 'the dispatch margin was not enforced';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT * INTO b FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'A', 0,
    'claude-sonnet-4-6', repeat('a', 64), 60000);
  PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, b.call_id,
    'provider_failed', NULL, NULL, NULL, NULL, NULL, 10);
  PERFORM public.fail_workflow_assessment_attempt(s.attempt_id, s.token, 'insufficient_lease');
END $$;

-- 8. Abandoned claims: an expired token never writes again.
DO $$
DECLARE
  c record;
  b record;
BEGIN
  SELECT * INTO c FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000003', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10);
  SELECT * INTO b FROM public.begin_workflow_assessment_provider_call(c.attempt_id, c.claim_token, 'A', 0,
    'claude-sonnet-4-6', repeat('a', 64), 400000);
  INSERT INTO wa_claims(label, attempt_id, token, call_a) VALUES ('abandoned', c.attempt_id, c.claim_token, b.call_id);
  SELECT * INTO c FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000004', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10);
  INSERT INTO wa_claims(label, attempt_id, token) VALUES ('pre_dispatch', c.attempt_id, c.claim_token);
END $$;

RESET ROLE;
-- The lease has ended but the grace has not: owners are fenced, recovery waits.
SELECT count(pg_temp.wa_expire(attempt_id, interval '60 seconds')) AS expired FROM wa_claims WHERE label IN ('abandoned', 'pre_dispatch');
SET ROLE service_role;

DO $$
DECLARE
  s wa_claims;
BEGIN
  SELECT * INTO s FROM wa_claims WHERE label = 'abandoned';
  BEGIN
    PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, s.call_a,
      'succeeded', 'claude-sonnet-4-6', 'req_late', 'end_turn', 1, 1, 1);
    RAISE EXCEPTION 'an expired claim recorded a result';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_claim_expired' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fail_workflow_assessment_attempt(s.attempt_id, s.token, 'provider_failed');
    RAISE EXCEPTION 'an expired claim finalized';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'workflow_assessment_claim_expired' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM * FROM public.succeed_workflow_assessment_attempt(s.attempt_id, s.token,
      pg_temp.wa_payload('9a110000-0000-4000-8000-000000000003'), repeat('c', 64), 'claude-sonnet-4-6',
      'forgewing-workflow-assessment-decomposed', 'v2');
    RAISE EXCEPTION 'an expired claim persisted an assessment';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  SELECT * INTO s FROM wa_claims WHERE label = 'pre_dispatch';
  BEGIN
    PERFORM * FROM public.begin_workflow_assessment_provider_call(s.attempt_id, s.token, 'A', 0,
      'claude-sonnet-4-6', repeat('a', 64), 1000);
    RAISE EXCEPTION 'an expired claim began a provider call';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.recover_abandoned_workflow_assessment_attempts(10, 'proof')
             WHERE source_submission_id::text LIKE '9a110000-%') THEN
    RAISE EXCEPTION 'recovery ran inside the grace period';
  END IF;
  IF (SELECT lease_state FROM public.read_workflow_assessment_attempt_health(200) WHERE attempt_id = s.attempt_id)
     <> 'expired_awaiting_recovery' THEN
    RAISE EXCEPTION 'health does not show the expired claim awaiting recovery';
  END IF;
END $$;

RESET ROLE;
SELECT count(pg_temp.wa_expire(attempt_id, interval '300 seconds')) AS expired FROM wa_claims WHERE label IN ('abandoned', 'pre_dispatch');
SET ROLE service_role;

-- 8b. The ledger marker is a session setting anyone can set: it is never proof.
--     The open call of the abandoned claim is the strongest forgery target: a
--     forged row may name it and copy its identity, and still cannot commit.
DO $$
DECLARE
  s wa_claims;
  v_call public.workflow_assessment_provider_calls;
  v_before integer;
BEGIN
  SELECT * INTO s FROM wa_claims WHERE label = 'abandoned';
  SELECT * INTO v_call FROM public.workflow_assessment_provider_calls WHERE id = s.call_a;
  IF v_call.status IS DISTINCT FROM 'intent' THEN
    RAISE EXCEPTION 'fixture: the abandoned claim must still have an open call';
  END IF;
  SELECT count(*) INTO v_before FROM public.forgewing_provider_call_observations WHERE workflow = 'workflow_assessment';
  BEGIN
    PERFORM pg_catalog.set_config('eightforge.workflow_assessment_call_ledger', 'spoofed', true);
    INSERT INTO public.forgewing_provider_call_observations (workflow, model, outcome, latency_ms)
    VALUES ('workflow_assessment', 'claude-sonnet-4-6', 'succeeded', 1);
    RAISE EXCEPTION 'a spoofed ledger marker admitted workflow assessment telemetry';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM pg_catalog.set_config('eightforge.workflow_assessment_call_ledger', gen_random_uuid()::text, true);
    INSERT INTO public.forgewing_provider_call_observations (workflow, model, outcome, latency_ms)
    VALUES ('workflow_assessment', 'claude-sonnet-4-6', 'succeeded', 1);
    RAISE EXCEPTION 'a marker naming no call admitted workflow assessment telemetry';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM pg_catalog.set_config('eightforge.workflow_assessment_call_ledger', v_call.id::text, true);
    INSERT INTO public.forgewing_provider_call_observations (workflow, organization_id, reservation_id,
      request_digest_sha256, model, outcome, latency_ms)
    VALUES ('workflow_assessment', v_call.organization_id, v_call.reservation_id, v_call.request_digest_sha256,
      v_call.model, 'succeeded', 1);
    -- Run the commit-time binding now; nothing can link this row to the call.
    SET CONSTRAINTS public.forgewing_provider_call_observations_workflow_assessment_bound IMMEDIATE;
    RAISE EXCEPTION 'an unbound workflow assessment observation passed its commit-time binding';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  SET CONSTRAINTS public.forgewing_provider_call_observations_workflow_assessment_bound DEFERRED;
  PERFORM pg_catalog.set_config('eightforge.workflow_assessment_call_ledger', '', true);
  IF (SELECT count(*) FROM public.forgewing_provider_call_observations WHERE workflow = 'workflow_assessment') <> v_before
     OR (SELECT status FROM public.workflow_assessment_provider_calls WHERE id = v_call.id) <> 'intent' THEN
    RAISE EXCEPTION 'a refused forgery left a trace';
  END IF;
END $$;

-- 9. Recovery: terminal, distinct, idempotent, evidence preserved, no retry.
DO $$
DECLARE
  rec record;
  n integer := 0;
  reservations_before integer;
  observations_before integer;
  s wa_claims;
BEGIN
  SELECT count(*) INTO reservations_before FROM public.forgewing_provider_call_reservations
  WHERE organization_id = '9a110000-0000-4000-8000-0000000000a1';
  SELECT count(*) INTO observations_before FROM public.forgewing_provider_call_observations
  WHERE organization_id = '9a110000-0000-4000-8000-0000000000a1';

  FOR rec IN SELECT * FROM public.recover_abandoned_workflow_assessment_attempts(10, 'proof')
             WHERE source_submission_id::text LIKE '9a110000-%' LOOP
    n := n + 1;
    IF rec.source_submission_id = '9a110000-0000-4000-8000-000000000003'
       AND (rec.failure_class <> 'claim_abandoned_dispatch_unknown' OR rec.unknown_calls <> 1) THEN
      RAISE EXCEPTION 'dispatched abandonment misclassified: %', rec;
    END IF;
    IF rec.source_submission_id = '9a110000-0000-4000-8000-000000000004'
       AND (rec.failure_class <> 'claim_abandoned_pre_dispatch' OR rec.unknown_calls <> 0) THEN
      RAISE EXCEPTION 'pre-dispatch abandonment misclassified: %', rec;
    END IF;
  END LOOP;
  IF n <> 2 THEN RAISE EXCEPTION 'expected two recoveries, got %', n; END IF;

  -- Idempotent: nothing left to recover.
  IF EXISTS (SELECT 1 FROM public.recover_abandoned_workflow_assessment_attempts(10, 'proof')
             WHERE source_submission_id::text LIKE '9a110000-%') THEN
    RAISE EXCEPTION 'recovery was not idempotent';
  END IF;
  -- Reservations untouched; the unknown call became exactly one observation.
  IF (SELECT count(*) FROM public.forgewing_provider_call_reservations
      WHERE organization_id = '9a110000-0000-4000-8000-0000000000a1') <> reservations_before
     OR (SELECT count(*) FROM public.forgewing_provider_call_observations
      WHERE organization_id = '9a110000-0000-4000-8000-0000000000a1') <> observations_before + 1 THEN
    RAISE EXCEPTION 'recovery changed spending or did not account the unknown call once';
  END IF;
  SELECT * INTO s FROM wa_claims WHERE label = 'abandoned';
  IF NOT EXISTS (
    SELECT 1 FROM public.workflow_assessment_provider_calls c
    JOIN public.forgewing_provider_call_observations o ON o.id = c.observation_id
    WHERE c.id = s.call_a AND c.status = 'outcome_unknown' AND c.resolved_by = 'recovery'
      AND o.outcome = 'outcome_unknown' AND o.input_tokens IS NULL AND o.output_tokens IS NULL) THEN
    RAISE EXCEPTION 'the unknown call is not explicitly recorded as unknown';
  END IF;
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_attempts
             WHERE source_submission_id IN ('9a110000-0000-4000-8000-000000000003', '9a110000-0000-4000-8000-000000000004')
               AND (status <> 'failed' OR recovered_at IS NULL OR recovered_by <> 'proof')) THEN
    RAISE EXCEPTION 'recovered attempts are not terminal and distinct';
  END IF;
  -- Late writes after recovery are refused; idempotent failure reports, never rewrites.
  BEGIN
    PERFORM public.record_workflow_assessment_provider_call_result(s.attempt_id, s.token, s.call_a,
      'succeeded', 'claude-sonnet-4-6', 'req_late', 'end_turn', 1, 1, 1);
    RAISE EXCEPTION 'a late response was recorded after recovery';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
  IF public.fail_workflow_assessment_attempt(s.attempt_id, s.token, 'provider_failed') <> 'already_failed'
     OR (SELECT failure_class FROM public.workflow_assessment_attempts WHERE id = s.attempt_id)
        <> 'claim_abandoned_dispatch_unknown' THEN
    RAISE EXCEPTION 'a recovered failure was rewritten';
  END IF;
  -- No automatic retry of a recovered submission, even pre-dispatch.
  IF EXISTS (SELECT 1 FROM public.claim_fenced_workflow_assessment_attempt(2, '9a110000-0000-4000-8000-000000000003',
      NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10))
     OR EXISTS (SELECT 1 FROM public.claim_fenced_workflow_assessment_attempt(2, '9a110000-0000-4000-8000-000000000004',
      NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10)) THEN
    RAISE EXCEPTION 'a recovered submission was claimed again';
  END IF;
  IF EXISTS (SELECT 1 FROM public.read_pending_workflow_assessments(100)
             WHERE submission_id IN ('9a110000-0000-4000-8000-000000000003', '9a110000-0000-4000-8000-000000000004')
               AND claim_state <> 'recovered') THEN
    RAISE EXCEPTION 'pending read presents a recovered submission as pending work';
  END IF;
  IF (SELECT claim_state FROM public.read_pending_workflow_assessments(100)
      WHERE submission_id = '9a110000-0000-4000-8000-000000000002') <> 'exhausted' THEN
    RAISE EXCEPTION 'pending read does not show the exhausted submission';
  END IF;
END $$;

-- The claim made in step 9 (if any) is released so later fixtures stay isolated.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT a.id, a.source_submission_id FROM public.workflow_assessment_attempts a
           WHERE a.status = 'claimed' AND a.source_submission_id::text LIKE '9a110000-%' LOOP
    RAISE EXCEPTION 'unexpected live claim left by the proof: %', c;
  END LOOP;
END $$;

-- 10. Enforcement: the unfenced entry points are gone, and no legacy claim can
--     exist afterwards, not even one written by the table owner. (A legacy
--     claim in flight while enforcement applies makes the migration refuse; it
--     is recovered as claim_abandoned_legacy_unaccounted before a re-run. That
--     staged race is proven against PostgREST outside this replay.)
DO $$ BEGIN
  IF to_regprocedure('public.claim_workflow_assessment_attempt(integer, uuid, uuid[], uuid[], integer)') IS NOT NULL
     OR to_regprocedure('public.finalize_workflow_assessment_attempt(uuid, text, text)') IS NOT NULL
     OR has_table_privilege('service_role', 'public.workflow_assessments', 'INSERT') THEN
    RAISE EXCEPTION 'an unfenced write path survived enforcement';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.workflow_assessment_attempts'::regclass
        AND conname = 'workflow_assessment_attempts_claimed_is_fenced' AND convalidated) THEN
    RAISE EXCEPTION 'enforcement did not make legacy claims structurally impossible';
  END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  BEGIN
    INSERT INTO public.workflow_assessment_attempts (source_submission_id, attempt_number, status, claimed_at, claim_protocol)
    VALUES ('9a110000-0000-4000-8000-000000000007', 1, 'claimed', clock_timestamp() - interval '30 minutes', 'legacy');
    RAISE EXCEPTION 'a legacy claim was accepted after enforcement';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.workflow_assessment_attempts (source_submission_id, attempt_number, status, claimed_at)
    VALUES ('9a110000-0000-4000-8000-000000000007', 1, 'claimed', clock_timestamp() - interval '30 minutes');
    RAISE EXCEPTION 'a protocol-less claim was accepted after enforcement';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
SET ROLE service_role;

-- 11. Organization isolation and budget: another organization's submission is
--     never claimed under this one, and the per-organization cap still binds.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.claim_fenced_workflow_assessment_attempt(2,
      '9a110000-0000-4000-8000-000000000006', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid], 10)) THEN
    RAISE EXCEPTION 'a submission of an ineligible organization was claimed';
  END IF;
  -- Organization one has spent seven reservations today; a cap of 7 refuses org one
  -- but organization two still has its own budget.
  IF EXISTS (SELECT 1 FROM public.claim_fenced_workflow_assessment_attempt(2, NULL, NULL,
      ARRAY['9a110000-0000-4000-8000-0000000000a1'::uuid],
      (SELECT count(*)::integer FROM public.forgewing_provider_call_reservations
       WHERE organization_id = '9a110000-0000-4000-8000-0000000000a1'))) THEN
    RAISE EXCEPTION 'a claim beyond the daily cap succeeded';
  END IF;
END $$;

RESET ROLE;
RESET request.jwt.claim.role;

-- 12. Owner context: the deferred constraint holds even for the table owner.
DO $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.workflow_assessment_attempts
  WHERE source_submission_id = '9a110000-0000-4000-8000-000000000006' LIMIT 1;
  IF v_id IS NOT NULL THEN RAISE EXCEPTION 'unexpected attempt for the other organization'; END IF;
END $$;
BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
CREATE TEMP TABLE wa_owner_claim ON COMMIT DROP AS
  SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000006', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a2'::uuid], 10);
UPDATE public.workflow_assessment_attempts SET status = 'succeeded', completed_at = now()
WHERE id = (SELECT attempt_id FROM wa_owner_claim);
SAVEPOINT owner_success;
DO $$ BEGIN
  SET CONSTRAINTS workflow_assessment_attempts_success_requires_assessment IMMEDIATE;
  RAISE EXCEPTION 'the owner committed a succeeded attempt without an assessment';
EXCEPTION WHEN integrity_constraint_violation THEN NULL;
END $$;
ROLLBACK;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_attempts
             WHERE source_submission_id = '9a110000-0000-4000-8000-000000000006') THEN
    RAISE EXCEPTION 'the rolled-back owner transaction left an attempt';
  END IF;
  -- Every succeeded fixture attempt has exactly one linked assessment.
  IF EXISTS (SELECT 1 FROM public.workflow_assessment_attempts a
             WHERE a.status = 'succeeded' AND a.source_submission_id::text LIKE '9a110000-%'
               AND (SELECT count(*) FROM public.workflow_assessments w WHERE w.source_attempt_id = a.id) <> 1) THEN
    RAISE EXCEPTION 'a succeeded attempt is not linked to exactly one assessment';
  END IF;
END $$;

BEGIN;
SET LOCAL request.jwt.claim.role = 'service_role';
CREATE TEMP TABLE wa_owner_link ON COMMIT DROP AS
  SELECT * FROM public.claim_fenced_workflow_assessment_attempt(2,
    '9a110000-0000-4000-8000-000000000006', NULL, ARRAY['9a110000-0000-4000-8000-0000000000a2'::uuid], 10);
INSERT INTO public.workflow_assessments (id, source_submission_id, assessment_version, schema_version, assessment,
  assessment_digest_sha256, model, prompt_template_id, prompt_template_version, source_attempt_id)
SELECT gen_random_uuid(), '9a110000-0000-4000-8000-000000000006', 1, 'workflow_assessment_v1',
  pg_temp.wa_payload('9a110000-0000-4000-8000-000000000006'), repeat('d', 64), 'm', 'p', 'v', attempt_id
FROM wa_owner_link;
DO $$ BEGIN
  SET CONSTRAINTS public.workflow_assessments_attempt_succeeded IMMEDIATE;
  RAISE EXCEPTION 'an assessment linked to an unsucceeded attempt committed';
EXCEPTION WHEN integrity_constraint_violation THEN NULL;
END $$;
ROLLBACK;

\echo 'WORKFLOW ASSESSMENT CLAIM FENCING: PASS'
