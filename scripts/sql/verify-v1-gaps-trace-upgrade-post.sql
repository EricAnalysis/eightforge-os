-- V1 remaining acceptance gaps: the intelligence_trace source stamp backfill,
-- part 2 of 2. Run after the pre part and the migrations through 20261117310000.
-- TB1 a trace whose document has one source history is stamped with that source;
-- TB2 a trace whose document has more than one source history stays unstamped
--     (which source wrote it is unknown: held until reprocessing);
-- TB3 a sourceless document's trace stays unstamped;
-- TB4 an existing stamp is left as written; a document without a trace gets none;
-- TB5 the rest of each trace is unchanged.
\set ON_ERROR_STOP 1
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT id FROM public.tb_fixture WHERE k = p $$;
CREATE FUNCTION pg_temp.trace(p text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT intelligence_trace FROM public.documents WHERE id = pg_temp.id(p) $$;
DO $$ BEGIN
  IF pg_temp.trace('single')->'source_identity' IS DISTINCT FROM
       jsonb_build_object('version', 'trace_source_identity_v1', 'source_sha256', repeat('a', 64)) THEN
    RAISE EXCEPTION 'TB1 single-history trace: %', pg_temp.trace('single');
  END IF;
  RAISE NOTICE 'TB1_SINGLE_SOURCE_HISTORY_STAMPED=PASS';
  IF pg_temp.trace('multi') ? 'source_identity' THEN RAISE EXCEPTION 'TB2 multi-history trace stamped: %', pg_temp.trace('multi'); END IF;
  RAISE NOTICE 'TB2_MULTI_SOURCE_HISTORY_UNSTAMPED=PASS';
  IF pg_temp.trace('sourceless') ? 'source_identity' THEN RAISE EXCEPTION 'TB3 sourceless trace stamped'; END IF;
  RAISE NOTICE 'TB3_SOURCELESS_UNSTAMPED=PASS';
  IF pg_temp.trace('prestamped')->'source_identity'->>'source_sha256' IS DISTINCT FROM repeat('f', 64)
     OR pg_temp.trace('notrace') IS NOT NULL THEN
    RAISE EXCEPTION 'TB4 existing stamp or missing trace changed';
  END IF;
  RAISE NOTICE 'TB4_EXISTING_STAMP_AND_NULL_TRACE_UNTOUCHED=PASS';
  IF pg_temp.trace('single') - 'source_identity' IS DISTINCT FROM jsonb_build_object('facts', jsonb_build_object('nte_amount', 61700))
     OR pg_temp.trace('multi') IS DISTINCT FROM jsonb_build_object('facts', jsonb_build_object('nte_amount', 61700)) THEN
    RAISE EXCEPTION 'TB5 trace content changed';
  END IF;
  RAISE NOTICE 'TB5_TRACE_CONTENT_UNCHANGED=PASS';
END $$;
