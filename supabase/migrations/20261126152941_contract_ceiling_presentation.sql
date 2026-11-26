-- Read-only presentation over the current A1/A2 source. Withheld fact rows
-- retain their existing shape and never expose values through fact readers.
SET lock_timeout = '10s';

CREATE FUNCTION public.read_contract_ceiling_presentation(
  p_organization_id uuid, p_project_id uuid, p_document_id uuid
) RETURNS TABLE (
  kind text, stated_amount numeric, amount_page integer, condition text,
  publication_id uuid, generation_id uuid
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH candidates AS MATERIALIZED (
    SELECT r.fact_scope, r.withholding_reason, c.fact, c.source_path, c.evidence_ref,
           p.preferred_payload_snapshot AS snapshot, r.publication_id, r.generation_id
      FROM public.read_a2_scoped_project_facts(p_organization_id, p_project_id) r
      JOIN public.document_extraction_publications p ON p.id = r.publication_id
        AND p.organization_id = p_organization_id AND p.document_id = p_document_id
      JOIN public.source_output_generation_candidates c ON c.generation_id = r.generation_id
        AND c.fact->>'field_key' = 'nte_amount'
      WHERE r.document_id = p_document_id AND r.duplicate_of_document_id IS NULL
        AND r.field_key = 'nte_amount'
        AND ((r.fact_scope = 'withheld' AND r.candidate_ordinal = c.candidate_ordinal
              AND r.withholding_reason IN ('claim_authorization_conditional', 'claim_role_unproven'))
          OR (r.fact_scope IN ('governing', 'verified_scoped') AND c.evidence_verdict = 'verified'
              AND r.field_value_number = (c.fact->>'field_value_number')::numeric))
        AND (SELECT count(*) FROM public.source_output_generation_candidates other
          WHERE other.generation_id = r.generation_id AND other.fact->>'field_key' = 'nte_amount') = 1
        AND NOT EXISTS (
          SELECT 1 FROM public.document_fact_overrides o
          WHERE o.organization_id = p_organization_id AND o.document_id = p_document_id
            AND o.is_active AND o.field_key IN ('nte_amount', 'contract_ceiling')
            AND o.reviewed_source_sha256 = p.source_sha256)
  ), sole_candidate AS (
    SELECT c.* FROM candidates c WHERE (SELECT count(*) FROM candidates) = 1
  )
  SELECT CASE WHEN c.fact_scope = 'withheld' THEN 'authorization_conditional' ELSE 'future_increase' END,
         CASE WHEN c.fact_scope = 'withheld' THEN (c.fact->>'field_value_number')::numeric END,
         span.page_number, notice.sentence, c.publication_id, c.generation_id
    FROM sole_candidate c
    CROSS JOIN LATERAL extraction_authority_private.a2_final_claim_span(c.snapshot, c.evidence_ref) span
    CROSS JOIN LATERAL (
      SELECT s.sentence
      FROM extraction_authority_private.a2_final_document_sentences(c.snapshot)
        WITH ORDINALITY AS s(sentence, ord)
      WHERE s.sentence !~* '\y(propos[[:alpha:]]*|request[[:alpha:]]*|draft|would|contemplat[[:alpha:]]*)\y'
        AND CASE WHEN c.fact_scope = 'withheld' THEN
          extraction_authority_private.a2_final_conditioned_ceiling(s.sentence)
          OR EXISTS (
            SELECT 1 FROM extraction_authority_private.a2_final_clauses(s.sentence, false) AS part(clause)
            WHERE strpos(part.clause, substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0
              AND strpos(span.page_text, part.clause) > 0
              AND extraction_authority_private.a2_final_condition_precedent(part.clause)
              AND NOT extraction_authority_private.a2_final_modification(part.clause))
        ELSE EXISTS (
            SELECT 1 FROM extraction_authority_private.a2_final_clauses(s.sentence, false) AS part(clause)
            CROSS JOIN LATERAL (SELECT
              strpos(part.clause, substr(span.page_text, span.kw + 1, span.ce - span.kw)) > 0
                AND strpos(span.page_text, part.clause) > 0 AS contains_claim,
              part.clause ~* '\y(unless|without)[[:space:]]+((both|the)[[:space:]]+)?parties[[:space:]]+agree\y' AS written_agreement
            ) AS context
            WHERE (context.contains_claim AND context.written_agreement
                   AND part.clause ~* '\yin[[:space:]]+writing\y')
              OR (extraction_authority_private.a2_final_modification(part.clause)
                AND part.clause ~* '\y(increas[[:alpha:]]*|rais[[:alpha:]]*|exceed[[:alpha:]]*|additional[[:space:]]+funding)\y'
                AND (extraction_authority_private.a2_final_ceiling_reference(part.clause)
                  OR context.contains_claim
                  OR (part.clause ~* '\yadditional[[:space:]]+funding\y'
                    AND part.clause ~* '\y(contractual[[:space:]]+approval|(this|the)[[:space:]]+(agreement|contract))\y'
                    AND EXISTS (
                      SELECT 1 FROM extraction_authority_private.a2_final_adjacent_sentences(c.snapshot, c.evidence_ref) a
                      WHERE a.sentence = s.sentence)))
                AND (extraction_authority_private.a2_final_condition_precedent(part.clause)
                  OR context.written_agreement
                  OR part.clause ~* '\ywithout[[:space:]]+[^.;]{0,80}\y(approval|authorization|amendment|consent)\y')))
        END
      ORDER BY s.ord
      LIMIT 1
    ) notice
    WHERE span.page_number > 0 AND span.source_key = 'nte_amount'
      AND (c.fact->>'field_value_number')::numeric > 0
      -- Some direct conditions are recorded under the older, broader role
      -- hold. Require the same monetary and scope proof plus the actual
      -- conditional clause before presenting one of those observations.
      AND (c.withholding_reason IS DISTINCT FROM 'claim_role_unproven' OR (
        extraction_authority_private.a2_claim_span_proves_formal(c.snapshot, c.source_path, c.evidence_ref, c.fact)
        AND extraction_authority_private.a2_monetary_claim_withholding(c.snapshot, c.evidence_ref, c.fact) IS NULL
        AND extraction_authority_private.a2_final_monetary_token_withholding(c.snapshot, c.evidence_ref) IS NULL
        AND extraction_authority_private.a2_final_competing_ceiling_withholding(c.snapshot, c.evidence_ref, c.fact) IS NULL
        AND NOT extraction_authority_private.a2_nte_sentence_disqualified(span.page_text, span.kw, span.cs, span.ce)
        AND NOT extraction_authority_private.a2_heading_marked(span.page_text,
          span.kw - length(extraction_authority_private.a2_nte_long_pre(span.page_text, span.kw)))
        AND NOT extraction_authority_private.a2_nte_prospective_change(span.page_text, span.kw, span.ce)
      ));
$$;

REVOKE ALL ON FUNCTION public.read_contract_ceiling_presentation(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_contract_ceiling_presentation(uuid, uuid, uuid) TO service_role;
RESET lock_timeout;
