-- Preserve full-intent receipts and replay core-only legacy receipts only
-- when the original optional intent can be established from durable evidence.
CREATE OR REPLACE FUNCTION extraction_authority_private.relationship_decision_receipt(
  p_organization_id uuid, p_request_id text, p_action text, p_relationship jsonb, p_digest text, p_core_digest text
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_receipt public.authority_decision_receipts%ROWTYPE;
  v_journal jsonb;
  v_journal_count bigint;
  v_reason text := nullif(btrim(coalesce(p_relationship->>'reason', '')), '');
  v_evidence text := nullif(btrim(coalesce(p_relationship->>'evidence_reference', '')), '');
  v_proposal text := nullif(btrim(coalesce(p_relationship->>'forgewing_proposal_id', '')), '');
BEGIN
  SELECT * INTO v_receipt FROM public.authority_decision_receipts r
   WHERE r.organization_id = p_organization_id AND r.request_id = p_request_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_receipt.decision_kind <> 'relationship' THEN
    RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
  END IF;

  -- Some receipts marked format 1 already contain a full-intent digest,
  -- because the previous application started sending it before format 2.
  IF v_receipt.intent_format = 2 OR v_receipt.request_digest IS DISTINCT FROM p_core_digest THEN
    IF v_receipt.request_digest = p_digest THEN RETURN v_receipt.result; END IF;
    RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
  END IF;
  IF p_relationship - (CASE p_action WHEN 'link' THEN
       ARRAY['source_document_id','target_document_id','relationship_type','reason','evidence_reference','forgewing_proposal_id']
       ELSE ARRAY['id','reason','evidence_reference'] END) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'legacy decision receipt intent unverifiable' USING ERRCODE = '55000';
  END IF;

  SELECT count(*), jsonb_agg(e.new_value)->0 INTO v_journal_count, v_journal
    FROM public.activity_events e
   WHERE e.organization_id = v_receipt.organization_id AND e.project_id = v_receipt.project_id
     AND e.changed_by = v_receipt.actor_id AND e.entity_type = 'document'
     AND e.new_value->>'request_id' = v_receipt.request_id
     AND e.new_value->>'relationship_id' = v_receipt.result->>'relationship_id'
     AND e.event_type = CASE p_action WHEN 'link' THEN 'document_relationship_created'
                                     ELSE 'document_relationship_changed' END;
  IF v_journal_count <> 1
     OR coalesce(jsonb_typeof(v_journal->'reason'), '') NOT IN ('string', 'null')
     OR coalesce(jsonb_typeof(v_journal->'evidence_reference'), '') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'legacy decision receipt intent unverifiable' USING ERRCODE = '55000';
  END IF;
  IF nullif(btrim(coalesce(v_journal->>'reason', '')), '') IS DISTINCT FROM v_reason
     OR nullif(btrim(coalesce(v_journal->>'evidence_reference', '')), '') IS DISTINCT FROM v_evidence THEN
    RAISE EXCEPTION 'decision request identity changed' USING ERRCODE = '55000';
  END IF;

  -- The old relationship journal carries no proposal ID. A final review on
  -- the same edge could have come from a separate decision. A matching proposal
  -- that already existed when the receipt was recorded also prevents proving
  -- that the original request omitted the proposal. This ledger is append-only.
  IF v_proposal IS NOT NULL OR (p_action = 'link' AND p_relationship->>'relationship_type' = 'amends' AND EXISTS (
    SELECT 1 FROM public.forgewing_relationship_proposals p
     WHERE p.organization_id = v_receipt.organization_id AND p.project_id = v_receipt.project_id
       AND p.source_document_id = (p_relationship->>'source_document_id')::uuid
       AND p.target_document_id = (p_relationship->>'target_document_id')::uuid
       AND p.relationship_type = p_relationship->>'relationship_type'
       AND p.created_at <= v_receipt.created_at
  )) THEN
    RAISE EXCEPTION 'legacy decision receipt intent unverifiable' USING ERRCODE = '55000';
  END IF;
  RETURN v_receipt.result || jsonb_build_object('legacy_receipt', true);
END;
$$;
