-- Bounded lock wait. This migration locks documents and document_extractions (SHARE locks for two index builds and the guard trigger). A wait longer than
-- this means another transaction holds a conflicting lock: fail the deploy
-- and retry after drain instead of queueing all traffic behind the request.
-- SET/RESET (not SET LOCAL) works whether or not the runner wraps the file
-- in one transaction. Measured lock hold: under 2 s at ~170x prod volume.
SET lock_timeout = '10s';

-- A1 source authority only. This does not publish or reconcile canonical facts.
-- The application remains the sole evaluator of blob usability. The database
-- verifies the complete ordered candidate identity and serializes publication.

CREATE SCHEMA IF NOT EXISTS extraction_authority_private;
REVOKE ALL ON SCHEMA extraction_authority_private FROM PUBLIC, anon, authenticated, service_role;

CREATE UNIQUE INDEX IF NOT EXISTS documents_id_organization_authority_key
  ON public.documents(id, organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS document_extractions_document_id_id_authority_key
  ON public.document_extractions(document_id, id);

CREATE TABLE public.document_extraction_authority (
  document_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  preferred_extraction_id uuid,
  authority_version bigint NOT NULL DEFAULT 0 CHECK (authority_version >= 0),
  CONSTRAINT document_extraction_authority_document_fk
    FOREIGN KEY (document_id, organization_id)
    REFERENCES public.documents(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT document_extraction_authority_preferred_fk
    FOREIGN KEY (document_id, preferred_extraction_id)
    REFERENCES public.document_extractions(document_id, id)
    DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE public.document_extraction_authority ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.document_extraction_authority FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.document_extraction_authority TO service_role;

-- Durable reservations bridge two PostgREST requests. Neither this table nor
-- the mutation guard is exposed to Data API callers. Expired reservations are
-- removed opportunistically by the next reservation for the same document.
CREATE TABLE extraction_authority_private.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('insert', 'update')),
  candidate_id uuid NOT NULL,
  candidate_created_at timestamptz,
  proposed_data jsonb NOT NULL,
  base_data jsonb,
  expected_version bigint NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '15 minutes')
);
CREATE INDEX reservations_document_expiry_idx
  ON extraction_authority_private.reservations(document_id, expires_at);
REVOKE ALL ON extraction_authority_private.reservations FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE extraction_authority_private.mutation_guards (
  transaction_id bigint NOT NULL,
  document_id uuid NOT NULL,
  extraction_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  PRIMARY KEY (transaction_id, document_id, extraction_id, operation)
);
REVOKE ALL ON extraction_authority_private.mutation_guards FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION extraction_authority_private.guard_blob_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_document_id uuid;
  v_extraction_id uuid;
BEGIN
  -- Fact rows share this table. This foundation protects only blob candidates.
  IF TG_OP = 'INSERT' THEN
    IF NEW.field_key IS NOT NULL THEN RETURN NEW; END IF;
    v_document_id := NEW.document_id;
    v_extraction_id := NEW.id;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.field_key IS NOT NULL AND NEW.field_key IS NOT NULL THEN RETURN NEW; END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.document_id IS DISTINCT FROM OLD.document_id
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.field_key IS DISTINCT FROM OLD.field_key
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'blob extraction identity is immutable' USING ERRCODE = '23514';
    END IF;
    v_document_id := OLD.document_id;
    v_extraction_id := OLD.id;
  ELSE
    IF OLD.field_key IS NOT NULL THEN RETURN OLD; END IF;
    -- Document or organization deletion cascades to blob rows. Depending on
    -- FK trigger order, the document may still exist during an organization
    -- cascade; the organization itself is already absent. A standalone child
    -- deletion has both parents and remains guarded.
    IF NOT EXISTS (SELECT 1 FROM public.documents WHERE id = OLD.document_id)
       OR (OLD.organization_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.organizations WHERE id = OLD.organization_id
       )) THEN
      RETURN OLD;
    END IF;
    v_document_id := OLD.document_id;
    v_extraction_id := OLD.id;
  END IF;

  IF v_document_id IS NULL OR v_extraction_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM extraction_authority_private.mutation_guards g
    WHERE g.transaction_id = txid_current()
      AND g.document_id = v_document_id
      AND g.extraction_id = v_extraction_id
      AND g.operation = TG_OP
  ) THEN
    RAISE EXCEPTION 'blob extraction mutation requires atomic authority publication'
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION extraction_authority_private.guard_blob_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER document_extractions_authority_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.document_extractions
FOR EACH ROW EXECUTE FUNCTION extraction_authority_private.guard_blob_mutation();

-- TRUNCATE does not fire row triggers and is never part of blob publication.
REVOKE TRUNCATE ON public.document_extractions FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.reserve_blob_extraction_publication(
  p_document_id uuid,
  p_organization_id uuid,
  p_operation text,
  p_candidate_data jsonb,
  p_target_extraction_id uuid DEFAULT NULL,
  p_expected_target_data jsonb DEFAULT NULL
) RETURNS TABLE (
  reservation_id uuid,
  candidate_id uuid,
  candidate_created_at timestamptz,
  authority_version bigint,
  candidate_rank integer
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_authority public.document_extraction_authority%ROWTYPE;
  v_target public.document_extractions%ROWTYPE;
  v_candidate_id uuid;
  v_candidate_at timestamptz;
  v_rank integer;
  v_reservation_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_document_id IS NULL OR p_organization_id IS NULL
     OR p_candidate_data IS NULL OR jsonb_typeof(p_candidate_data) <> 'object'
     OR p_operation NOT IN ('insert', 'update') THEN
    RAISE EXCEPTION 'invalid blob publication reservation' USING ERRCODE = '22023';
  END IF;

  -- All publication and backfill transactions take this parent lock first.
  PERFORM 1 FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.document_extractions e
             WHERE e.document_id = p_document_id AND e.field_key IS NULL
               AND e.organization_id IS NOT NULL
               AND e.organization_id <> p_organization_id) THEN
    RAISE EXCEPTION 'blob candidate organization mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_authority FROM public.document_extraction_authority a
    WHERE a.document_id = p_document_id FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.document_extractions e
               WHERE e.document_id = p_document_id AND e.field_key IS NULL) THEN
      RAISE EXCEPTION 'blob authority requires initial backfill' USING ERRCODE = '55000';
    END IF;
    -- A reservation is staging only. The first authority row is inserted by
    -- publish in the same transaction as the first blob, never by reserve.
    v_authority.document_id := p_document_id;
    v_authority.organization_id := p_organization_id;
    v_authority.authority_version := 0;
  END IF;
  IF v_authority.organization_id IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'blob authority organization mismatch' USING ERRCODE = '42501';
  END IF;

  IF p_operation = 'insert' THEN
    IF p_target_extraction_id IS NOT NULL OR p_expected_target_data IS NOT NULL THEN
      RAISE EXCEPTION 'insert reservation cannot name an existing extraction' USING ERRCODE = '22023';
    END IF;
    v_candidate_id := gen_random_uuid();
    v_candidate_at := clock_timestamp();
  ELSE
    IF p_target_extraction_id IS NULL OR p_expected_target_data IS NULL THEN
      RAISE EXCEPTION 'update reservation requires target and base data' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_target FROM public.document_extractions e
      WHERE e.id = p_target_extraction_id
        AND e.document_id = p_document_id
        AND (e.organization_id = p_organization_id OR e.organization_id IS NULL)
        AND e.field_key IS NULL FOR UPDATE;
    IF NOT FOUND OR v_target.data IS DISTINCT FROM p_expected_target_data THEN
      RAISE EXCEPTION 'blob update base is stale' USING ERRCODE = '55000';
    END IF;
    v_candidate_id := v_target.id;
    v_candidate_at := v_target.created_at;
  END IF;

  -- DESC places NULL timestamps first in PostgreSQL. The rank is computed by
  -- the database so the client never needs to compare sub-millisecond times.
  SELECT count(*)::integer INTO v_rank FROM public.document_extractions e
  WHERE e.document_id = p_document_id AND e.field_key IS NULL
    AND e.id <> v_candidate_id
    AND (
      (v_candidate_at IS NOT NULL AND e.created_at IS NULL)
      OR (v_candidate_at IS NULL AND e.created_at IS NULL AND e.id > v_candidate_id)
      OR (v_candidate_at IS NOT NULL AND e.created_at > v_candidate_at)
      OR (e.created_at = v_candidate_at AND e.id > v_candidate_id)
    );

  DELETE FROM extraction_authority_private.reservations r
    WHERE r.document_id = p_document_id AND r.expires_at <= clock_timestamp();
  INSERT INTO extraction_authority_private.reservations(
    document_id, organization_id, operation, candidate_id,
    candidate_created_at, proposed_data, base_data, expected_version
  ) VALUES (
    p_document_id, p_organization_id, p_operation, v_candidate_id,
    v_candidate_at, p_candidate_data, p_expected_target_data,
    v_authority.authority_version
  ) RETURNING id INTO v_reservation_id;

  RETURN QUERY SELECT v_reservation_id, v_candidate_id, v_candidate_at,
                      v_authority.authority_version, v_rank;
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_blob_extraction_publication(uuid,uuid,text,jsonb,uuid,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_blob_extraction_publication(uuid,uuid,text,jsonb,uuid,jsonb)
  TO service_role;

CREATE FUNCTION public.publish_blob_extraction_reservation(
  p_reservation_id uuid,
  p_expected_version bigint,
  p_candidate_ids uuid[],
  p_preferred_extraction_id uuid
) RETURNS TABLE (
  extraction_id uuid,
  preferred_extraction_id uuid,
  authority_version bigint,
  created_at timestamptz
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reservation extraction_authority_private.reservations%ROWTYPE;
  v_authority public.document_extraction_authority%ROWTYPE;
  v_current public.document_extractions%ROWTYPE;
  v_expected_ids uuid[];
  v_authority_missing boolean;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_reservation FROM extraction_authority_private.reservations r
    WHERE r.id = p_reservation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown blob publication reservation' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.documents d
    WHERE d.id = v_reservation.document_id
      AND d.organization_id = v_reservation.organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.document_extractions e
             WHERE e.document_id = v_reservation.document_id AND e.field_key IS NULL
               AND e.organization_id IS NOT NULL
               AND e.organization_id <> v_reservation.organization_id) THEN
    RAISE EXCEPTION 'blob candidate organization mismatch' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_reservation FROM extraction_authority_private.reservations r
    WHERE r.id = p_reservation_id FOR UPDATE;
  IF NOT FOUND OR v_reservation.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'blob publication reservation expired or consumed' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_authority FROM public.document_extraction_authority a
    WHERE a.document_id = v_reservation.document_id FOR UPDATE;
  v_authority_missing := NOT FOUND;
  IF v_authority_missing THEN
    IF v_reservation.operation <> 'insert' OR p_expected_version IS DISTINCT FROM 0
       OR EXISTS (SELECT 1 FROM public.document_extractions e
                  WHERE e.document_id = v_reservation.document_id AND e.field_key IS NULL) THEN
      RAISE EXCEPTION 'uninitialized blob authority requires initial backfill'
        USING ERRCODE = '55000';
    END IF;
    v_authority.organization_id := v_reservation.organization_id;
    v_authority.authority_version := 0;
  END IF;
  IF v_authority.organization_id IS DISTINCT FROM v_reservation.organization_id
     OR v_authority.authority_version IS DISTINCT FROM p_expected_version
     OR v_reservation.expected_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'stale blob authority version' USING ERRCODE = '55000';
  END IF;

  IF v_reservation.operation = 'update' THEN
    SELECT * INTO v_current FROM public.document_extractions e
      WHERE e.id = v_reservation.candidate_id
        AND e.document_id = v_reservation.document_id
        AND (e.organization_id = v_reservation.organization_id OR e.organization_id IS NULL)
        AND e.field_key IS NULL FOR UPDATE;
    IF NOT FOUND OR v_current.data IS DISTINCT FROM v_reservation.base_data
       OR v_current.created_at IS DISTINCT FROM v_reservation.candidate_created_at THEN
      RAISE EXCEPTION 'blob update base is stale' USING ERRCODE = '55000';
    END IF;
  END IF;

  SELECT coalesce(array_agg(x.id ORDER BY x.created_at DESC NULLS FIRST, x.id DESC), '{}'::uuid[])
    INTO v_expected_ids FROM (
      SELECT e.id, e.created_at FROM public.document_extractions e
        WHERE e.document_id = v_reservation.document_id AND e.field_key IS NULL
          AND (v_reservation.operation <> 'update' OR e.id <> v_reservation.candidate_id)
      UNION ALL
      SELECT v_reservation.candidate_id, v_reservation.candidate_created_at
    ) x;
  IF p_candidate_ids IS DISTINCT FROM v_expected_ids
     OR p_preferred_extraction_id IS NULL
     OR NOT (p_preferred_extraction_id = ANY(v_expected_ids)) THEN
    RAISE EXCEPTION 'incomplete or invalid blob candidate selection' USING ERRCODE = '55000';
  END IF;

  INSERT INTO extraction_authority_private.mutation_guards(
    transaction_id, document_id, extraction_id, operation
  ) VALUES (txid_current(), v_reservation.document_id, v_reservation.candidate_id,
            upper(v_reservation.operation));
  IF v_reservation.operation = 'insert' THEN
    INSERT INTO public.document_extractions(
      id, document_id, organization_id, field_key, data, created_at
    ) VALUES (
      v_reservation.candidate_id, v_reservation.document_id,
      v_reservation.organization_id, NULL, v_reservation.proposed_data,
      v_reservation.candidate_created_at
    );
  ELSE
    UPDATE public.document_extractions e SET data = v_reservation.proposed_data
      WHERE e.id = v_reservation.candidate_id
        AND e.document_id = v_reservation.document_id;
  END IF;
  DELETE FROM extraction_authority_private.mutation_guards g
    WHERE g.transaction_id = txid_current()
      AND g.document_id = v_reservation.document_id
      AND g.extraction_id = v_reservation.candidate_id
      AND g.operation = upper(v_reservation.operation);

  IF v_authority_missing THEN
    INSERT INTO public.document_extraction_authority(
      document_id, organization_id, preferred_extraction_id, authority_version
    ) VALUES (
      v_reservation.document_id, v_reservation.organization_id,
      p_preferred_extraction_id, 1
    ) RETURNING * INTO v_authority;
  ELSE
    UPDATE public.document_extraction_authority a
      SET preferred_extraction_id = p_preferred_extraction_id,
          authority_version = a.authority_version + 1
      WHERE a.document_id = v_reservation.document_id
      RETURNING * INTO v_authority;
  END IF;
  DELETE FROM extraction_authority_private.reservations r WHERE r.id = p_reservation_id;
  RETURN QUERY SELECT v_reservation.candidate_id, v_authority.preferred_extraction_id,
                      v_authority.authority_version, v_reservation.candidate_created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_blob_extraction_reservation(uuid,bigint,uuid[],uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_blob_extraction_reservation(uuid,bigint,uuid[],uuid)
  TO service_role;

CREATE FUNCTION public.backfill_blob_extraction_authority(
  p_document_id uuid,
  p_organization_id uuid,
  p_expected_candidate_ids uuid[],
  p_preferred_extraction_id uuid
) RETURNS TABLE (
  preferred_extraction_id uuid,
  authority_version bigint,
  changed boolean
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_authority public.document_extraction_authority%ROWTYPE;
  v_expected_ids uuid[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.documents d
    WHERE d.id = p_document_id AND d.organization_id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source document outside organization' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.document_extractions e
             WHERE e.document_id = p_document_id AND e.field_key IS NULL
               AND e.organization_id IS NOT NULL
               AND e.organization_id <> p_organization_id) THEN
    RAISE EXCEPTION 'blob candidate organization mismatch' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(array_agg(e.id ORDER BY e.created_at DESC NULLS FIRST, e.id DESC), '{}'::uuid[])
    INTO v_expected_ids FROM public.document_extractions e
    WHERE e.document_id = p_document_id AND e.field_key IS NULL;
  IF p_expected_candidate_ids IS DISTINCT FROM v_expected_ids
     OR (cardinality(v_expected_ids) = 0 AND p_preferred_extraction_id IS NOT NULL)
     OR (cardinality(v_expected_ids) > 0 AND
         (p_preferred_extraction_id IS NULL OR
          NOT (p_preferred_extraction_id = ANY(v_expected_ids)))) THEN
    RAISE EXCEPTION 'incomplete or invalid backfill candidates' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_authority FROM public.document_extraction_authority a
    WHERE a.document_id = p_document_id FOR UPDATE;
  IF FOUND THEN
    IF v_authority.organization_id IS DISTINCT FROM p_organization_id
       OR v_authority.preferred_extraction_id IS DISTINCT FROM p_preferred_extraction_id THEN
      RAISE EXCEPTION 'existing blob authority differs from backfill' USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_authority.preferred_extraction_id,
                        v_authority.authority_version, false;
    RETURN;
  END IF;
  INSERT INTO public.document_extraction_authority(
    document_id, organization_id, preferred_extraction_id, authority_version
  ) VALUES (
    p_document_id, p_organization_id, p_preferred_extraction_id,
    CASE WHEN cardinality(v_expected_ids) = 0 THEN 0 ELSE 1 END
  ) RETURNING * INTO v_authority;
  RETURN QUERY SELECT v_authority.preferred_extraction_id,
                      v_authority.authority_version, true;
END;
$$;
REVOKE ALL ON FUNCTION public.backfill_blob_extraction_authority(uuid,uuid,uuid[],uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_blob_extraction_authority(uuid,uuid,uuid[],uuid)
  TO service_role;

RESET lock_timeout;
