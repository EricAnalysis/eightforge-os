-- Gate 3 FLAG-OFF shadow isolation.
--
-- Gate 3 seals every blob and fact write in document_extractions behind A1/A2.
-- With guarded serving off, that made production lose facts: A1 advanced the
-- authority pointer, its trigger superseded the existing active facts, and A2
-- rarely reached a complete generation to replace them.
--
-- This migration adds one database-held mode:
--   shadow         (seeded) Gate 3 never moves authority. The single sealed
--                  shadow writer reproduces the existing production write
--                  (insert blob; replace the document's active facts with the
--                  normalizer output, or leave them when told to) and records
--                  A2 candidate diagnostics beside it as non-authoritative.
--   authoritative  Required, by the database, for any A1 authority row
--                  change, any owner='normalization' generation, and any fact
--                  carrying a source generation. Not set by this migration.
-- A missing or unknown mode satisfies neither, so every write path fails closed.
-- Activation (changing the mode) is out of scope and needs owner SQL.
SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- Mode
-- ---------------------------------------------------------------------------
CREATE TABLE extraction_authority_private.canonical_authority_mode (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL CHECK (mode IN ('shadow', 'authoritative')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  changed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON extraction_authority_private.canonical_authority_mode
  FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO extraction_authority_private.canonical_authority_mode(mode, reason)
VALUES ('shadow', 'Gate 3 deployed non-authoritative (FLAG-OFF shadow isolation)');

CREATE FUNCTION extraction_authority_private.current_authority_mode()
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT m.mode FROM extraction_authority_private.canonical_authority_mode m WHERE m.singleton
$$;
CREATE FUNCTION extraction_authority_private.require_authoritative_mode()
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative' THEN
    RAISE EXCEPTION 'canonical extraction authority is not active (mode %)',
      coalesce(extraction_authority_private.current_authority_mode(), 'unset')
      USING ERRCODE = '55000';
  END IF;
END;
$$;
CREATE FUNCTION extraction_authority_private.require_shadow_mode()
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'shadow' THEN
    RAISE EXCEPTION 'shadow extraction write refused (mode %)',
      coalesce(extraction_authority_private.current_authority_mode(), 'unset')
      USING ERRCODE = '55000';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.current_authority_mode(),
  extraction_authority_private.require_authoritative_mode(),
  extraction_authority_private.require_shadow_mode()
  FROM PUBLIC, anon, authenticated, service_role;

-- The application reads the mode to choose a path; the database re-checks it
-- inside every write, so a stale read can only cause a refusal.
CREATE FUNCTION public.read_canonical_authority_mode()
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  RETURN extraction_authority_private.current_authority_mode();
END;
$$;
REVOKE ALL ON FUNCTION public.read_canonical_authority_mode() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_canonical_authority_mode() TO service_role;

-- ---------------------------------------------------------------------------
-- Database-enforced activation requirements
-- ---------------------------------------------------------------------------
CREATE FUNCTION extraction_authority_private.require_authoritative_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM extraction_authority_private.require_authoritative_mode();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.require_authoritative_write()
  FROM PUBLIC, anon, authenticated, service_role;

-- 1. No A1 authority row is created or moved while shadow-only. This also
--    keeps the A1-advance trigger, which supersedes active facts, from firing.
CREATE TRIGGER a1_authority_requires_authoritative_mode
  BEFORE INSERT OR UPDATE ON public.document_extraction_authority
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.require_authoritative_write();

-- 1b. No A1 reservation either, so the A1 path refuses at its first step and
--     leaves nothing behind.
CREATE TRIGGER a1_reservation_requires_authoritative_mode
  BEFORE INSERT ON extraction_authority_private.reservations
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.require_authoritative_write();

-- 2. No authoritative A2 generation (promotion, retry, failure record).
CREATE TRIGGER a2_generation_requires_authoritative_mode
  BEFORE INSERT ON public.source_output_generations
  FOR EACH ROW WHEN (NEW.owner = 'normalization')
  EXECUTE FUNCTION extraction_authority_private.require_authoritative_write();

-- 3. A fact row can carry a source generation only from an authoritative A2
--    generation, and only in authoritative mode. Shadow generations never
--    produce facts.
CREATE FUNCTION extraction_authority_private.guard_fact_source_generation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.source_generation_id IS NULL THEN RETURN NEW; END IF;
  PERFORM extraction_authority_private.require_authoritative_mode();
  IF NOT EXISTS (SELECT 1 FROM public.source_output_generations g
    WHERE g.id = NEW.source_generation_id AND g.owner = 'normalization'
      AND g.document_id = NEW.document_id) THEN
    RAISE EXCEPTION 'fact source generation is not an authoritative A2 generation'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.guard_fact_source_generation()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER document_extractions_fact_source_generation_guard
  BEFORE INSERT OR UPDATE OF source_generation_id ON public.document_extractions
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_fact_source_generation();

-- ---------------------------------------------------------------------------
-- Shadow ledger: one immutable row per shadow write
-- ---------------------------------------------------------------------------
ALTER TABLE public.source_output_generations
  ADD CONSTRAINT source_output_generation_shadow_has_no_publication
  CHECK (owner <> 'normalization_shadow' OR publication_id IS NULL);

CREATE TABLE public.document_extraction_shadow_writes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  document_id uuid NOT NULL,
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  request_digest_sha256 text NOT NULL CHECK (request_digest_sha256 ~ '^[0-9a-f]{64}$'),
  operation text NOT NULL CHECK (operation IN ('insert', 'update')),
  extraction_id uuid NOT NULL,
  source_artifact_id uuid REFERENCES public.extraction_source_artifacts(id),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  replace_facts boolean NOT NULL,
  facts_replaced integer NOT NULL CHECK (facts_replaced >= 0),
  generation_id uuid REFERENCES public.source_output_generations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT document_extraction_shadow_writes_document_fk
    FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT document_extraction_shadow_writes_extraction_fk
    FOREIGN KEY (document_id, extraction_id)
    REFERENCES public.document_extractions(document_id, id) ON DELETE CASCADE,
  CONSTRAINT document_extraction_shadow_writes_request UNIQUE (organization_id, request_digest_sha256)
);
CREATE INDEX document_extraction_shadow_writes_generation_idx
  ON public.document_extraction_shadow_writes(generation_id) WHERE generation_id IS NOT NULL;
CREATE INDEX document_extraction_shadow_writes_document_idx
  ON public.document_extraction_shadow_writes(document_id, created_at DESC);
ALTER TABLE public.document_extraction_shadow_writes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_extraction_shadow_writes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.document_extraction_shadow_writes TO service_role;
CREATE FUNCTION extraction_authority_private.reject_shadow_write_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.documents d WHERE d.id = OLD.document_id) THEN
    RETURN OLD; -- parent deletion cascade
  END IF;
  RAISE EXCEPTION 'shadow extraction history is immutable' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.reject_shadow_write_mutation()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER document_extraction_shadow_writes_immutable
  BEFORE UPDATE OR DELETE ON public.document_extraction_shadow_writes
  FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.reject_shadow_write_mutation();

-- ---------------------------------------------------------------------------
-- Shared A2 evaluation (moved unchanged out of the promotion function)
-- ---------------------------------------------------------------------------
-- One inventory check for authoritative promotion and shadow diagnostics.
CREATE FUNCTION extraction_authority_private.a2_check_inventory(
  p_snapshot jsonb, p_candidates jsonb
) RETURNS integer LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_expected integer;
BEGIN
  SELECT count(*) INTO v_expected FROM extraction_authority_private.a2_expected_paths(
    p_snapshot);
  IF v_expected <> jsonb_array_length(p_candidates) THEN
    RAISE EXCEPTION 'incomplete A2 candidate inventory' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM extraction_authority_private.a2_expected_paths(
      p_snapshot) ep
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) AS c(value)
      WHERE c.value->'source_path' = ep.path)) THEN
    RAISE EXCEPTION 'A2 candidate source path missing' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_candidates) AS c(value)
    GROUP BY c.value->'source_path' HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'duplicate A2 candidate source path' USING ERRCODE = '55000';
  END IF;
  RETURN v_expected;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_check_inventory(jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- One candidate classifier for authoritative promotion and shadow diagnostics:
-- duplicate keys (P-1), evidence family (P-2), exact PDF form observation.
-- Returns the number of verified candidates.
CREATE FUNCTION extraction_authority_private.a2_record_candidates(
  p_generation uuid, p_snapshot jsonb, p_document_id uuid,
  p_source_artifact_id uuid, p_candidates jsonb
) RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_item jsonb;
  v_fact jsonb;
  v_path jsonb;
  v_source_path text[];
  v_evidence jsonb;
  v_source_value text;
  v_ref text;
  v_verdict text;
  v_reason text;
  v_ordinal integer := 0;
  v_eligible integer := 0;
  v_duplicates jsonb;
BEGIN
  -- P-1: a field_key claimed by more than one source path. The values are
  -- compared exactly as the candidate typed them (type plus the four value
  -- columns); no family outranks another.
  SELECT coalesce(jsonb_object_agg(d.field_key, CASE WHEN d.shapes = 1
      THEN 'duplicate_field_key_unresolved' ELSE 'duplicate_field_key_conflict' END), '{}'::jsonb)
    INTO v_duplicates
    FROM (SELECT c.value #>> '{fact,field_key}' AS field_key,
            count(DISTINCT jsonb_build_array(c.value #> '{fact,field_type}',
              c.value #> '{fact,field_value_text}', c.value #> '{fact,field_value_number}',
              c.value #> '{fact,field_value_date}', c.value #> '{fact,field_value_boolean}')) AS shapes
          FROM jsonb_array_elements(p_candidates) AS c(value)
          WHERE nullif(c.value #>> '{fact,field_key}', '') IS NOT NULL
          GROUP BY 1 HAVING count(*) > 1) d;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_candidates) LOOP
    v_fact := v_item->'fact'; v_path := v_item->'source_path';
    IF jsonb_typeof(v_fact) IS DISTINCT FROM 'object'
       OR jsonb_typeof(v_path) IS DISTINCT FROM 'array'
       OR nullif(v_fact->>'field_key','') IS NULL
       OR (v_fact->>'field_type') NOT IN ('text','number','date','boolean')
       OR v_fact ?| ARRAY['status','document_id','organization_id','source_generation_id'] THEN
      RAISE EXCEPTION 'invalid A2 candidate fact' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(value ORDER BY ordinality) INTO STRICT v_source_path
      FROM jsonb_array_elements_text(v_path) WITH ORDINALITY AS p(value, ordinality);
    v_source_value := p_snapshot #>> v_source_path;
    v_ref := nullif(v_item->>'evidence_ref','');
    v_verdict := 'pending'; v_reason := 'claim_evidence_missing';
    IF v_duplicates ? (v_fact->>'field_key') THEN
      -- P-1: retained with its own path and reference; never authoritative.
      v_verdict := 'unsupported'; v_reason := v_duplicates->>(v_fact->>'field_key');
    ELSIF v_ref IS NOT NULL AND NOT (jsonb_array_length(v_path) = 3
        AND v_source_path[1:2] = ARRAY['fields','typed_fields']) THEN
      -- P-2: a form observation proves only a typed-field claim.
      v_verdict := 'unsupported'; v_reason := 'evidence_family_unsupported';
    ELSIF v_ref IS NOT NULL THEN
      -- Exact PDF form observation is the narrow initially supported proof.
      -- It must be from this source artifact, on a located page, with a matching
      -- field label and exact value. Other claim types remain retained/withheld.
      SELECT e.value INTO v_evidence FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(p_snapshot #> '{extraction,content_layers_v1,pdf,evidence}') = 'array'
        THEN p_snapshot #> '{extraction,content_layers_v1,pdf,evidence}'
        ELSE '[]'::jsonb END) AS e(value) WHERE e.value->>'id' = v_ref LIMIT 1;
      IF v_evidence IS NOT NULL AND v_evidence->>'kind' = 'form_field'
         AND v_evidence->>'source_document_id' = p_document_id::text
         AND v_evidence->>'source_artifact_id' = p_source_artifact_id::text
         AND (v_evidence #>> '{location,page}') ~ '^[1-9][0-9]*$'
         AND v_evidence->>'weak' = 'false'
         AND lower(regexp_replace(v_evidence #>> '{location,label}', '[^a-zA-Z0-9]+', '_', 'g')) = lower(v_fact->>'field_key')
         AND v_source_value = coalesce(v_fact->>'field_value_text',
             v_fact->>'field_value_number',v_fact->>'field_value_date',
             v_fact->>'field_value_boolean')
         AND v_evidence->>'value' = coalesce(v_fact->>'field_value_text',
             v_fact->>'field_value_number',v_fact->>'field_value_date',
             v_fact->>'field_value_boolean') THEN
        v_verdict := 'verified'; v_reason := NULL; v_eligible := v_eligible + 1;
      ELSE
        v_verdict := 'unsupported'; v_reason := 'evidence_reference_invalid';
      END IF;
    END IF;
    INSERT INTO public.source_output_generation_candidates(
      generation_id,candidate_ordinal,candidate_id,source_path,fact,evidence_ref,
      evidence_verdict,withholding_reason)
    VALUES (p_generation,v_ordinal,
      encode(sha256(convert_to(v_ordinal::text || ':' || v_path::text || ':' || v_fact::text,'UTF8')),'hex'),
      v_path,v_fact,v_ref,v_verdict,v_reason);
    v_ordinal := v_ordinal + 1;
  END LOOP;
  RETURN v_eligible;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.a2_record_candidates(uuid,jsonb,uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Claim-binding trigger from 20261116124000. Shadow candidates bind to their
-- shadow ledger payload; everything else is unchanged.
CREATE OR REPLACE FUNCTION extraction_authority_private.validate_a2_claim_candidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_path text[];
  v_key text;
  v_source text;
  v_confidence numeric;
  v_type text;
  v_value_key text;
  v_value jsonb;
  v_source_json jsonb;
  v_source_text text;
  v_evidence jsonb;
  v_evidence_count integer;
  v_evidence_rows jsonb;
  v_owner text;
  v_snapshot jsonb;
  v_doc uuid;
  v_artifact uuid;
BEGIN
  SELECT g.owner INTO v_owner FROM public.source_output_generations g
    WHERE g.id = NEW.generation_id;
  IF v_owner = 'normalization_shadow' THEN
    -- Shadow diagnostics bind to the exact payload the shadow writer stored,
    -- never to an A1 publication (none exists while shadow-only).
    SELECT s.data, s.document_id, s.source_artifact_id INTO v_snapshot, v_doc, v_artifact
    FROM public.document_extraction_shadow_writes s
    JOIN public.source_output_generations g ON g.id = s.generation_id
      AND g.organization_id = s.organization_id AND g.document_id = s.document_id
      AND g.source_extraction_id = s.extraction_id
    WHERE s.generation_id = NEW.generation_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A2 shadow candidate has no shadow source' USING ERRCODE = '55000';
    END IF;
  ELSE
    SELECT p.* INTO v_publication
    FROM public.source_output_generations g
    JOIN public.document_extraction_publications p ON p.id = g.publication_id
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE g.id = NEW.generation_id AND g.owner = 'normalization'
      AND g.organization_id = p.organization_id AND g.document_id = p.document_id
      AND a.document_id = p.document_id AND a.organization_id = p.organization_id
      AND a.authority_version = p.authority_version
      AND a.preferred_extraction_id = p.preferred_extraction_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'A2 candidate has no current source-bound publication' USING ERRCODE = '55000';
    END IF;
    v_snapshot := v_publication.preferred_payload_snapshot;
    v_doc := v_publication.document_id;
    v_artifact := v_publication.source_artifact_id;
  END IF;
  IF jsonb_typeof(NEW.source_path) IS DISTINCT FROM 'array'
     OR jsonb_array_length(NEW.source_path) NOT IN (2, 3, 4)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.source_path) x
       WHERE jsonb_typeof(x.value) IS DISTINCT FROM 'string') THEN
    RAISE EXCEPTION 'invalid A2 source path' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(x.value ORDER BY x.ordinality) INTO v_path
  FROM jsonb_array_elements_text(NEW.source_path) WITH ORDINALITY x(value, ordinality);

  IF v_path[1:2] = ARRAY['fields','typed_fields'] AND array_length(v_path, 1) = 3 THEN
    v_key := v_path[3]; v_source := 'heuristic_extraction'; v_confidence := 0.7;
  ELSIF v_path[1:2] = ARRAY['extraction','evidence_v1']
    AND v_path[3] IN ('structured_fields','section_signals') AND array_length(v_path, 1) = 4 THEN
    v_key := v_path[4]; v_source := 'evidence_v1'; v_confidence := 0.85;
  ELSIF NEW.source_path IN ('["fields","detected_document_type"]'::jsonb,
                           '["extraction","detected_document_type"]'::jsonb) THEN
    v_key := 'document_type'; v_source := 'heuristic_extraction'; v_confidence := 0.8;
  ELSIF NEW.source_path = '["fields","rate_mentions"]'::jsonb THEN
    v_key := 'has_rate_mentions'; v_source := 'heuristic_extraction'; v_confidence := NULL;
  ELSIF NEW.source_path = '["fields","compliance_mentions"]'::jsonb THEN
    v_key := 'has_compliance_mentions'; v_source := 'heuristic_extraction'; v_confidence := NULL;
  ELSE
    RAISE EXCEPTION 'unsupported A2 source path' USING ERRCODE = '55000';
  END IF;

  IF nullif(NEW.fact->'confidence', 'null'::jsonb) IS NOT NULL
     AND jsonb_typeof(NEW.fact->'confidence') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'invalid A2 confidence shape' USING ERRCODE = '22023';
  END IF;
  IF NEW.fact->'confidence' IS NOT NULL
     AND jsonb_typeof(NEW.fact->'confidence') NOT IN ('number', 'null') THEN
    RAISE EXCEPTION 'invalid A2 confidence shape' USING ERRCODE = '22023';
  END IF;
  IF nullif(v_key, '') IS NULL OR NEW.fact->>'field_key' IS DISTINCT FROM v_key
     OR NEW.fact->>'source' IS DISTINCT FROM v_source
     OR (NEW.fact->>'confidence')::numeric IS DISTINCT FROM v_confidence
     OR nullif(NEW.fact->'data', 'null'::jsonb) IS NOT NULL
     OR nullif(NEW.fact->'created_by', 'null'::jsonb) IS NOT NULL
     OR NEW.fact ?| ARRAY['status','document_id','organization_id','source_generation_id'] THEN
    RAISE EXCEPTION 'A2 fact identity or metadata differs from source path' USING ERRCODE = '55000';
  END IF;
  v_type := NEW.fact->>'field_type';
  v_value_key := CASE v_type
    WHEN 'text' THEN 'field_value_text'
    WHEN 'number' THEN 'field_value_number'
    WHEN 'date' THEN 'field_value_date'
    WHEN 'boolean' THEN 'field_value_boolean'
    ELSE NULL END;
  IF v_value_key IS NULL THEN
    RAISE EXCEPTION 'invalid A2 typed value' USING ERRCODE = '22023';
  END IF;
  v_value := nullif(NEW.fact->v_value_key, 'null'::jsonb);
  IF v_value IS NULL OR jsonb_typeof(v_value) IS DISTINCT FROM (CASE v_type
      WHEN 'number' THEN 'number' WHEN 'boolean' THEN 'boolean' ELSE 'string' END)
     OR EXISTS (SELECT 1 FROM unnest(ARRAY['field_value_text','field_value_number',
                    'field_value_date','field_value_boolean']) k
       WHERE k <> v_value_key AND nullif(NEW.fact->k, 'null'::jsonb) IS NOT NULL) THEN
    RAISE EXCEPTION 'A2 fact has conflicting typed value columns' USING ERRCODE = '55000';
  END IF;

  -- Unsupported candidates remain diagnostic. Only verified candidates can
  -- become active facts; verify their source value and observation again here.
  IF NEW.evidence_verdict = 'verified' THEN
    IF v_path[1:2] IS DISTINCT FROM ARRAY['fields','typed_fields'] THEN
      RAISE EXCEPTION 'A2 verified observation is not bound to a typed field' USING ERRCODE = '55000';
    END IF;
    v_source_json := v_snapshot #> v_path;
    v_source_text := v_snapshot #>> v_path;
    IF v_source_json IS NULL OR v_source_json = 'null'::jsonb
       OR v_source_text IS DISTINCT FROM NEW.fact->>v_value_key THEN
      RAISE EXCEPTION 'A2 typed value differs from published source' USING ERRCODE = '55000';
    END IF;
    -- The existing normalizer treats JSON numbers and booleans as their own
    -- types. For strings, only unambiguous text, decimal, and exact ISO
    -- calendar-date forms are admitted; other coercions stay outside the
    -- qualified evidence family (P-3, P-4).
    IF (v_type = 'boolean' AND jsonb_typeof(v_source_json) <> 'boolean')
       OR (v_type = 'number' AND jsonb_typeof(v_source_json) NOT IN ('number','string'))
       OR (v_type = 'text' AND jsonb_typeof(v_source_json) <> 'string')
       OR (v_type = 'date' AND (jsonb_typeof(v_source_json) <> 'string'
         OR NOT extraction_authority_private.a2_is_iso_calendar_date(v_source_text))) THEN
      RAISE EXCEPTION 'A2 typed value is not supported by source shape' USING ERRCODE = '55000';
    END IF;
    IF (v_type = 'number' AND jsonb_typeof(v_source_json) = 'string'
          AND v_source_text !~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$')
       OR (v_type = 'text' AND (v_source_text ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$'
          OR extraction_authority_private.a2_is_iso_calendar_date(v_source_text))) THEN
      RAISE EXCEPTION 'A2 field type differs from source normalization' USING ERRCODE = '55000';
    END IF;
    v_evidence_rows := v_snapshot #> '{extraction,content_layers_v1,pdf,evidence}';
    IF jsonb_typeof(v_evidence_rows) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'A2 form observation missing' USING ERRCODE = '55000';
    END IF;
    SELECT count(*), (jsonb_agg(e.value)->0) INTO v_evidence_count, v_evidence
      FROM jsonb_array_elements(v_evidence_rows) e(value)
      WHERE e.value->>'id' = NEW.evidence_ref;
    IF v_evidence_count <> 1 OR v_evidence->>'kind' IS DISTINCT FROM 'form_field'
       OR v_evidence->>'source_document_id' IS DISTINCT FROM v_doc::text
       OR v_evidence->>'source_artifact_id' IS DISTINCT FROM v_artifact::text
       OR v_evidence->>'weak' IS DISTINCT FROM 'false'
       OR (v_evidence #>> '{location,page}') !~ '^[1-9][0-9]*$'
       OR lower(regexp_replace(v_evidence #>> '{location,label}', '[^a-zA-Z0-9]+', '_', 'g'))
          IS DISTINCT FROM lower(v_key)
       OR v_evidence->>'value' IS DISTINCT FROM NEW.fact->>v_value_key THEN
      RAISE EXCEPTION 'A2 verified observation does not match source claim' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.validate_a2_claim_candidate()
  FROM PUBLIC, anon, authenticated, service_role;

-- Promotion from 20261116124000, now calling the shared inventory check and
-- classifier, plus an explicit authoritative-mode requirement.
CREATE OR REPLACE FUNCTION public.promote_evidence_qualified_normalization(
  p_organization_id uuid, p_document_id uuid, p_publication_id uuid,
  p_request_key text, p_candidates jsonb
) RETURNS TABLE(generation_id uuid, inserted boolean, authority_version bigint,
                output_digest_sha256 text, generation_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_publication public.document_extraction_publications%ROWTYPE;
  v_replay public.source_output_generations%ROWTYPE;
  v_eligible integer := 0;
  v_expected integer;
  v_digest text;
  v_generation uuid;
  v_status text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_publication_id IS NULL
     OR length(coalesce(p_request_key,'')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidates) > 900 THEN
    RAISE EXCEPTION 'invalid A2 candidate request' USING ERRCODE = '22023';
  END IF;
  v_digest := encode(sha256(convert_to(p_candidates::text, 'UTF8')), 'hex');
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v_replay FROM public.source_output_generations g
    WHERE g.organization_id = p_organization_id AND g.request_key = p_request_key FOR UPDATE;
  IF FOUND THEN
    IF v_replay.document_id IS DISTINCT FROM p_document_id
       OR v_replay.publication_id IS DISTINCT FROM p_publication_id
       OR v_replay.request_payload IS DISTINCT FROM p_candidates THEN
      RAISE EXCEPTION 'changed A2 replay' USING ERRCODE = '23505';
    END IF;
    RETURN QUERY SELECT v_replay.id, false, v_replay.authority_version,
      v_replay.output_digest_sha256, v_replay.status;
    RETURN;
  END IF;
  SELECT p.* INTO v_publication FROM public.document_extraction_publications p
    JOIN public.document_extraction_authority a ON a.current_publication_id = p.id
    WHERE p.id = p_publication_id AND p.document_id = p_document_id
      AND p.organization_id = p_organization_id
      AND a.document_id = p_document_id AND a.organization_id = p_organization_id
      AND a.authority_version = p.authority_version
      AND a.preferred_extraction_id = p.preferred_extraction_id;
  IF NOT FOUND OR v_publication.preferred_extraction_id IS NULL
     OR v_publication.source_artifact_id IS NULL THEN
    RAISE EXCEPTION 'stale or unbound A1 publication' USING ERRCODE = '55000';
  END IF;
  -- Unreachable while shadow-only (no current A1 publication exists); the
  -- activation requirement is still stated explicitly.
  PERFORM extraction_authority_private.require_authoritative_mode();
  v_expected := extraction_authority_private.a2_check_inventory(
    v_publication.preferred_payload_snapshot, p_candidates);
  INSERT INTO public.source_output_generations(
    organization_id,document_id,source_family,source_identity,source_extraction_id,
    authority_version,owner,status,output_digest_sha256,request_key,request_payload,
    publication_id,candidate_count,eligible_count,candidate_digest_sha256)
  VALUES (p_organization_id,p_document_id,'blob_extraction',
    v_publication.preferred_extraction_id::text,v_publication.preferred_extraction_id,
    v_publication.authority_version,'normalization','pending_evidence_review',
    v_digest,p_request_key,p_candidates,p_publication_id,v_expected,0,v_digest)
  RETURNING id INTO v_generation;
  v_eligible := extraction_authority_private.a2_record_candidates(
    v_generation, v_publication.preferred_payload_snapshot, p_document_id,
    v_publication.source_artifact_id, p_candidates);
  v_status := CASE WHEN v_expected > 0 AND v_eligible = v_expected THEN 'complete'
    WHEN v_eligible > 0 THEN 'evidence_qualified_partial'
    ELSE 'pending_evidence_review' END;
  UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible
    WHERE g.id = v_generation;
  IF v_status = 'complete' THEN
    INSERT INTO extraction_authority_private.fact_mutation_guards(transaction_id,document_id)
      VALUES(txid_current(),p_document_id) ON CONFLICT DO NOTHING;
    INSERT INTO public.document_extractions(
      document_id,organization_id,field_key,field_type,field_value_text,
      field_value_number,field_value_date,field_value_boolean,source,confidence,
      data,created_by,status,source_generation_id,source_extraction_id,source_authority_version)
    SELECT p_document_id,p_organization_id,c.fact->>'field_key',c.fact->>'field_type',
      c.fact->>'field_value_text',(c.fact->>'field_value_number')::numeric,
      (c.fact->>'field_value_date')::date,(c.fact->>'field_value_boolean')::boolean,
      c.fact->>'source',(c.fact->>'confidence')::numeric,c.fact->'data',
      (c.fact->>'created_by')::uuid,'active',v_generation,
      v_publication.preferred_extraction_id,v_publication.authority_version
    FROM public.source_output_generation_candidates c WHERE c.generation_id = v_generation;
    DELETE FROM extraction_authority_private.fact_mutation_guards g
      WHERE g.transaction_id = txid_current() AND g.document_id = p_document_id;
  END IF;
  RETURN QUERY SELECT v_generation,true,v_publication.authority_version,v_digest,v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.promote_evidence_qualified_normalization(uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.promote_evidence_qualified_normalization(uuid,uuid,uuid,text,jsonb)
  TO service_role;

-- Guarded reader from 20261116123000: anything but authoritative mode is the
-- explicit nonserving state 'shadow', never an apparently empty fact set.
CREATE OR REPLACE FUNCTION public.read_a2_current_document_facts(
  p_organization_id uuid,p_document_id uuid
) RETURNS TABLE (
  publication_status text,publication_id uuid,generation_id uuid,fact_id uuid,
  field_key text,field_type text,field_value_text text,field_value_number numeric,
  field_value_date date,field_value_boolean boolean,source text,confidence numeric,
  data jsonb,created_by uuid,fact_created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH owned AS (
    SELECT d.id FROM public.documents d WHERE d.id = p_document_id
      AND d.organization_id = p_organization_id AND auth.role() = 'service_role'
  ), current_a1 AS (
    SELECT a.current_publication_id AS id,
      (p.id IS NOT NULL AND a.authority_version = p.authority_version
       AND a.preferred_extraction_id = p.preferred_extraction_id) AS consistent
    FROM public.document_extraction_authority a
    JOIN owned d ON d.id = a.document_id
    LEFT JOIN public.document_extraction_publications p
      ON p.id = a.current_publication_id AND p.document_id = a.document_id
       AND p.organization_id = a.organization_id
    WHERE a.organization_id = p_organization_id
  ), current_a2 AS (
    SELECT g.id,g.status FROM public.source_output_generations g
      JOIN current_a1 a ON a.id = g.publication_id AND a.consistent
      WHERE g.organization_id = p_organization_id AND g.document_id = p_document_id
        AND g.owner = 'normalization' ORDER BY g.attempt_ordinal DESC LIMIT 1
  ), state AS (
    SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owned) THEN 'not_found'
      WHEN extraction_authority_private.current_authority_mode() IS DISTINCT FROM 'authoritative'
        THEN 'shadow'
      WHEN NOT EXISTS(SELECT 1 FROM current_a1) THEN 'uninitialized'
      WHEN (SELECT id FROM current_a1) IS NULL THEN 'pending'
      WHEN NOT coalesce((SELECT consistent FROM current_a1),false) THEN 'stale'
      WHEN EXISTS(SELECT 1 FROM current_a2) THEN (SELECT status FROM current_a2)
      WHEN EXISTS(SELECT 1 FROM public.source_output_generations g
        WHERE g.organization_id=p_organization_id AND g.document_id=p_document_id
          AND g.owner='normalization') THEN 'stale'
      ELSE 'pending' END AS status
  )
  SELECT s.status,(SELECT id FROM current_a1),(SELECT id FROM current_a2),
    e.id,e.field_key,e.field_type,e.field_value_text,e.field_value_number,
    e.field_value_date,e.field_value_boolean,e.source,e.confidence,e.data,e.created_by,e.created_at
  FROM state s LEFT JOIN public.document_extractions e ON s.status = 'complete'
    AND e.document_id = p_document_id AND e.organization_id = p_organization_id
    AND e.source_generation_id = (SELECT id FROM current_a2)
    AND e.status = 'active' AND e.field_key IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.read_a2_current_document_facts(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_a2_current_document_facts(uuid,uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Shadow writers (the only blob/fact writers while shadow-only)
-- ---------------------------------------------------------------------------
-- The existing production fact replacement (upsertManyExtractionFacts):
-- with at least one fact, supersede every active fact row of the document and
-- insert the new set; with none, change nothing. Callers hold the document lock.
CREATE FUNCTION extraction_authority_private.shadow_replace_legacy_facts(
  p_organization_id uuid, p_document_id uuid, p_legacy_facts jsonb
) RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_facts integer := 0;
BEGIN
  IF jsonb_array_length(p_legacy_facts) > 0 THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_legacy_facts) c(value)
      WHERE jsonb_typeof(c.value) IS DISTINCT FROM 'object'
         OR nullif(c.value->>'field_key', '') IS NULL
         OR (c.value->>'field_type') IS NULL
         OR (c.value->>'field_type') NOT IN ('text','number','date','boolean')
         OR c.value ?| ARRAY['status','document_id','organization_id','source_generation_id',
              'source_extraction_id','source_authority_version']) THEN
      RAISE EXCEPTION 'invalid shadow fact' USING ERRCODE = '22023';
    END IF;
    INSERT INTO extraction_authority_private.fact_mutation_guards(transaction_id, document_id)
      VALUES (txid_current(), p_document_id) ON CONFLICT DO NOTHING;
    UPDATE public.document_extractions e SET status = 'superseded'
      WHERE e.document_id = p_document_id AND e.status = 'active' AND e.field_key IS NOT NULL;
    INSERT INTO public.document_extractions(
      document_id, organization_id, field_key, field_type, field_value_text,
      field_value_number, field_value_date, field_value_boolean, source, confidence,
      data, created_by, status)
    SELECT p_document_id, p_organization_id, c.value->>'field_key', c.value->>'field_type',
      c.value->>'field_value_text', (c.value->>'field_value_number')::numeric,
      (c.value->>'field_value_date')::date, (c.value->>'field_value_boolean')::boolean,
      c.value->>'source', (c.value->>'confidence')::numeric,
      nullif(c.value->'data', 'null'::jsonb), (c.value->>'created_by')::uuid, 'active'
    FROM jsonb_array_elements(p_legacy_facts) WITH ORDINALITY c(value, n) ORDER BY c.n;
    GET DIAGNOSTICS v_facts = ROW_COUNT;
    DELETE FROM extraction_authority_private.fact_mutation_guards g
      WHERE g.transaction_id = txid_current() AND g.document_id = p_document_id;
  END IF;

  RETURN v_facts;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.shadow_replace_legacy_facts(uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- Reproduces the pre-Gate-3 production write exactly:
--   * processDocument: insert the blob, then, when the normalizer produced at
--     least one fact, supersede every active fact row of the document and
--     insert the new set (upsertManyExtractionFacts). p_replace_facts = true.
--   * job route: insert the blob only. p_replace_facts = false.
-- p_legacy_facts is the existing normalizer's output for the payload the
-- production writer normalized (processDocument normalized the full payload,
-- before spreadsheet compaction). p_candidates is the same normalizer's
-- candidate set for the stored payload p_data, used only for diagnostics.
-- A2 diagnostics are then computed against the stored payload with the same
-- inventory check and classifier as authoritative promotion, in a
-- subtransaction: a diagnostic failure is recorded and never blocks the write.
CREATE FUNCTION public.publish_shadow_blob_extraction(
  p_organization_id uuid, p_document_id uuid, p_request_id text, p_data jsonb,
  p_source_artifact_id uuid, p_replace_facts boolean, p_legacy_facts jsonb, p_candidates jsonb
) RETURNS TABLE(extraction_id uuid, created_at timestamptz, replayed boolean,
                facts_replaced integer, shadow_generation_id uuid, shadow_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
  v_existing public.document_extraction_shadow_writes%ROWTYPE;
  v_extraction uuid := gen_random_uuid();
  v_created timestamptz;
  v_facts integer := 0;
  v_candidates_digest text;
  v_generation uuid;
  v_status text;
  v_expected integer;
  v_eligible integer;
  v_state text;
  v_message text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_replace_facts IS NULL
     OR length(coalesce(p_request_id, '')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_data) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_candidates) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_candidates) > 900
     OR jsonb_typeof(p_legacy_facts) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_legacy_facts) > 5000 THEN
    RAISE EXCEPTION 'invalid shadow extraction request' USING ERRCODE = '22023';
  END IF;
  PERFORM extraction_authority_private.require_shadow_mode();
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  -- A document that already has canonical authority is never written in
  -- shadow: that would be a second current-authority path for it.
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority a WHERE a.document_id = p_document_id) THEN
    RAISE EXCEPTION 'document has canonical extraction authority; shadow write refused'
      USING ERRCODE = '55000';
  END IF;
  IF p_source_artifact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.extraction_source_artifacts s
    WHERE s.id = p_source_artifact_id AND s.organization_id = p_organization_id
      AND s.source_document_id = p_document_id) THEN
    RAISE EXCEPTION 'source artifact outside document' USING ERRCODE = '42501';
  END IF;

  v_digest := encode(sha256(convert_to(jsonb_build_array('insert', p_document_id, p_request_id,
    p_data, p_source_artifact_id, p_replace_facts, p_legacy_facts, p_candidates)::text, 'UTF8')), 'hex');
  SELECT * INTO v_existing FROM public.document_extraction_shadow_writes s
    WHERE s.organization_id = p_organization_id AND s.request_digest_sha256 = v_digest;
  IF FOUND THEN
    -- Exact retry of the same request: return the original write, change nothing.
    RETURN QUERY SELECT v_existing.extraction_id,
      (SELECT e.created_at FROM public.document_extractions e WHERE e.id = v_existing.extraction_id),
      true, v_existing.facts_replaced, v_existing.generation_id,
      (SELECT g.status FROM public.source_output_generations g WHERE g.id = v_existing.generation_id);
    RETURN;
  END IF;

  -- The existing production blob insert (sealed: guard row in this transaction).
  INSERT INTO extraction_authority_private.mutation_guards(transaction_id, document_id, extraction_id, operation)
    VALUES (txid_current(), p_document_id, v_extraction, 'INSERT');
  INSERT INTO public.document_extractions(id, document_id, organization_id, data)
    VALUES (v_extraction, p_document_id, p_organization_id, p_data)
    RETURNING document_extractions.created_at INTO v_created;
  DELETE FROM extraction_authority_private.mutation_guards g
    WHERE g.transaction_id = txid_current() AND g.document_id = p_document_id AND g.extraction_id = v_extraction;

  -- The existing production fact replacement (processDocument only).
  IF p_replace_facts THEN
    v_facts := extraction_authority_private.shadow_replace_legacy_facts(
      p_organization_id, p_document_id, p_legacy_facts);
  END IF;

  -- Non-authoritative A2 diagnostics against exactly the stored payload.
  v_candidates_digest := encode(sha256(convert_to(p_candidates::text, 'UTF8')), 'hex');
  BEGIN
    v_expected := extraction_authority_private.a2_check_inventory(p_data, p_candidates);
    INSERT INTO public.source_output_generations(
      organization_id, document_id, source_family, source_identity, source_extraction_id,
      authority_version, owner, status, output_digest_sha256, request_key, request_payload,
      publication_id, candidate_count, eligible_count, candidate_digest_sha256)
    VALUES (p_organization_id, p_document_id, 'blob_extraction', v_extraction::text, v_extraction,
      0, 'normalization_shadow', 'pending_evidence_review', v_candidates_digest,
      'shadow:' || v_digest, p_candidates, NULL, v_expected, 0, v_candidates_digest)
    RETURNING id INTO v_generation;
    INSERT INTO public.document_extraction_shadow_writes(organization_id, document_id, request_id,
      request_digest_sha256, operation, extraction_id, source_artifact_id, data, replace_facts,
      facts_replaced, generation_id)
    VALUES (p_organization_id, p_document_id, p_request_id, v_digest, 'insert', v_extraction,
      p_source_artifact_id, p_data, p_replace_facts, v_facts, v_generation);
    v_eligible := extraction_authority_private.a2_record_candidates(
      v_generation, p_data, p_document_id, p_source_artifact_id, p_candidates);
    v_status := CASE WHEN v_expected > 0 AND v_eligible = v_expected THEN 'complete'
      WHEN v_eligible > 0 THEN 'evidence_qualified_partial'
      ELSE 'pending_evidence_review' END;
    UPDATE public.source_output_generations g SET status = v_status, eligible_count = v_eligible
      WHERE g.id = v_generation;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    INSERT INTO public.source_output_generations(
      organization_id, document_id, source_family, source_identity, source_extraction_id,
      authority_version, owner, status, output_digest_sha256, request_key, request_payload,
      publication_id, candidate_count, eligible_count, candidate_digest_sha256,
      failure_code, failure_reason)
    VALUES (p_organization_id, p_document_id, 'blob_extraction', v_extraction::text, v_extraction,
      0, 'normalization_shadow', 'failed', v_candidates_digest, 'shadow:' || v_digest, p_candidates,
      NULL, jsonb_array_length(p_candidates), 0, v_candidates_digest,
      left(v_state, 16), left(coalesce(nullif(v_message, ''), 'shadow diagnostics failed'), 500))
    RETURNING id INTO v_generation;
    INSERT INTO public.document_extraction_shadow_writes(organization_id, document_id, request_id,
      request_digest_sha256, operation, extraction_id, source_artifact_id, data, replace_facts,
      facts_replaced, generation_id)
    VALUES (p_organization_id, p_document_id, p_request_id, v_digest, 'insert', v_extraction,
      p_source_artifact_id, p_data, p_replace_facts, v_facts, v_generation);
    v_status := 'failed';
  END;

  RETURN QUERY SELECT v_extraction, v_created, false, v_facts, v_generation, v_status;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_shadow_blob_extraction(uuid,uuid,text,jsonb,uuid,boolean,jsonb,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_shadow_blob_extraction(uuid,uuid,text,jsonb,uuid,boolean,jsonb,jsonb)
  TO service_role;

-- A spreadsheet transaction-data document writes no blob, but the existing
-- production pipeline still normalized its payload into facts.
CREATE FUNCTION public.replace_shadow_legacy_facts(
  p_organization_id uuid, p_document_id uuid, p_legacy_facts jsonb
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL
     OR jsonb_typeof(p_legacy_facts) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_legacy_facts) > 5000 THEN
    RAISE EXCEPTION 'invalid shadow fact request' USING ERRCODE = '22023';
  END IF;
  PERFORM extraction_authority_private.require_shadow_mode();
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority a WHERE a.document_id = p_document_id) THEN
    RAISE EXCEPTION 'document has canonical extraction authority; shadow write refused'
      USING ERRCODE = '55000';
  END IF;
  RETURN extraction_authority_private.shadow_replace_legacy_facts(
    p_organization_id, p_document_id, p_legacy_facts);
END;
$$;
REVOKE ALL ON FUNCTION public.replace_shadow_legacy_facts(uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.replace_shadow_legacy_facts(uuid,uuid,jsonb) TO service_role;

-- The existing production diagnostics write: replace one blob's data, nothing
-- else (no fact change, no renormalization). Recorded in the shadow ledger.
CREATE FUNCTION public.update_shadow_blob_extraction(
  p_organization_id uuid, p_document_id uuid, p_extraction_id uuid, p_request_id text, p_data jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_digest text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_organization_id IS NULL OR p_document_id IS NULL OR p_extraction_id IS NULL
     OR length(coalesce(p_request_id, '')) NOT BETWEEN 1 AND 128
     OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid shadow extraction update' USING ERRCODE = '22023';
  END IF;
  PERFORM extraction_authority_private.require_shadow_mode();
  PERFORM 1 FROM public.documents d WHERE d.id = p_document_id
    AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'document outside organization' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.document_extraction_authority a WHERE a.document_id = p_document_id) THEN
    RAISE EXCEPTION 'document has canonical extraction authority; shadow write refused'
      USING ERRCODE = '55000';
  END IF;
  PERFORM 1 FROM public.document_extractions e WHERE e.id = p_extraction_id
    AND e.document_id = p_document_id AND e.organization_id = p_organization_id
    AND e.field_key IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'extraction outside document' USING ERRCODE = '42501'; END IF;
  INSERT INTO extraction_authority_private.mutation_guards(transaction_id, document_id, extraction_id, operation)
    VALUES (txid_current(), p_document_id, p_extraction_id, 'UPDATE') ON CONFLICT DO NOTHING;
  UPDATE public.document_extractions e SET data = p_data WHERE e.id = p_extraction_id;
  DELETE FROM extraction_authority_private.mutation_guards g
    WHERE g.transaction_id = txid_current() AND g.document_id = p_document_id
      AND g.extraction_id = p_extraction_id;
  v_digest := encode(sha256(convert_to(jsonb_build_array('update', p_document_id, p_extraction_id,
    p_request_id, p_data)::text, 'UTF8')), 'hex');
  INSERT INTO public.document_extraction_shadow_writes(organization_id, document_id, request_id,
    request_digest_sha256, operation, extraction_id, source_artifact_id, data, replace_facts,
    facts_replaced, generation_id)
  VALUES (p_organization_id, p_document_id, p_request_id, v_digest, 'update', p_extraction_id,
    NULL, p_data, false, 0, NULL)
  ON CONFLICT (organization_id, request_digest_sha256) DO NOTHING;
END;
$$;
REVOKE ALL ON FUNCTION public.update_shadow_blob_extraction(uuid,uuid,uuid,text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_shadow_blob_extraction(uuid,uuid,uuid,text,jsonb)
  TO service_role;

RESET lock_timeout;
