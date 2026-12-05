-- Model-aware monetary controls on the EXISTING ForgeWing reservation ledger.
--
-- Call counts do not see that models differ in price. A reservation now also
-- records the model and a conservative cost estimate, the provider-call
-- observation records the actual cost when usage is known, and one function
-- refuses a reservation that would pass the organization's trailing-24-hour
-- spend cap. There is no second ledger. Historical rows keep NULL cost and are
-- neither rewritten nor counted. The count-only function is unchanged and the
-- per-workflow count cap still applies. Costs are integer micro-dollars.
-- Also: a lost provider connection is its own observation outcome.

BEGIN;

ALTER TABLE public.forgewing_provider_call_reservations
  ADD COLUMN model text CHECK (model IS NULL OR length(btrim(model)) BETWEEN 1 AND 200),
  ADD COLUMN reserved_cost_usd_micros bigint
    CHECK (reserved_cost_usd_micros IS NULL OR reserved_cost_usd_micros >= 0);

ALTER TABLE public.forgewing_provider_call_observations
  ADD COLUMN cost_usd_micros bigint CHECK (cost_usd_micros IS NULL OR cost_usd_micros >= 0);

ALTER TABLE public.forgewing_provider_call_observations
  DROP CONSTRAINT forgewing_provider_call_observations_outcome_check;
ALTER TABLE public.forgewing_provider_call_observations
  ADD CONSTRAINT forgewing_provider_call_observations_outcome_check CHECK (outcome IN (
    'succeeded', 'provider_failed', 'provider_timeout', 'output_truncated', 'output_invalid',
    'provider_connection_failed'));

CREATE INDEX forgewing_provider_call_observations_reservation_idx
  ON public.forgewing_provider_call_observations (reservation_id)
  WHERE reservation_id IS NOT NULL;
CREATE INDEX forgewing_provider_call_reservations_spend_idx
  ON public.forgewing_provider_call_reservations (organization_id, reserved_at DESC)
  WHERE reserved_cost_usd_micros IS NOT NULL;

CREATE FUNCTION public.reserve_forgewing_provider_spend(
  p_organization_id uuid,
  p_recovery_type text,
  p_request_digest_sha256 text,
  p_reserved_by uuid,
  p_daily_cap integer,
  p_model text,
  p_reserved_cost_usd_micros bigint,
  p_daily_spend_cap_usd_micros bigint
) RETURNS TABLE(reserved boolean, reservation_id uuid, used_in_window integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_used integer;
  v_spent bigint;
  v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
  END IF;
  IF p_daily_cap IS NULL OR p_daily_cap < 0 OR p_daily_cap > 1000 THEN
    RAISE EXCEPTION 'invalid daily cap' USING ERRCODE = '22023';
  END IF;
  IF p_request_digest_sha256 IS NULL OR p_request_digest_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid request digest' USING ERRCODE = '22023';
  END IF;
  IF p_reserved_cost_usd_micros IS NULL OR p_reserved_cost_usd_micros < 0
     OR p_daily_spend_cap_usd_micros IS NULL OR p_daily_spend_cap_usd_micros < 0 THEN
    RAISE EXCEPTION 'invalid spend bounds' USING ERRCODE = '22023';
  END IF;
  -- Spend is organization-wide, so it is serialized per organization first,
  -- then the count per type exactly as the count-only function does.
  PERFORM pg_advisory_xact_lock(hashtextextended('forgewing_spend:' || p_organization_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'forgewing_call_budget:' || p_organization_id::text || ':' || coalesce(p_recovery_type, ''), 0));
  SELECT count(*)::integer INTO v_used
    FROM public.forgewing_provider_call_reservations r
    WHERE r.organization_id = p_organization_id
      AND r.recovery_type = p_recovery_type
      AND r.reserved_at > clock_timestamp() - interval '24 hours';
  -- Settled actual cost where recorded, otherwise the reserved estimate.
  SELECT coalesce(sum(coalesce(
      (SELECT sum(o.cost_usd_micros) FROM public.forgewing_provider_call_observations o
        WHERE o.reservation_id = r.id),
      r.reserved_cost_usd_micros)), 0)::bigint INTO v_spent
    FROM public.forgewing_provider_call_reservations r
    WHERE r.organization_id = p_organization_id
      AND r.reserved_cost_usd_micros IS NOT NULL
      AND r.reserved_at > clock_timestamp() - interval '24 hours';
  IF v_used >= p_daily_cap OR v_spent + p_reserved_cost_usd_micros > p_daily_spend_cap_usd_micros THEN
    RETURN QUERY SELECT false, NULL::uuid, v_used;
    RETURN;
  END IF;
  INSERT INTO public.forgewing_provider_call_reservations(
    organization_id, recovery_type, request_digest_sha256, reserved_by, model, reserved_cost_usd_micros)
  VALUES (p_organization_id, p_recovery_type, p_request_digest_sha256, p_reserved_by,
    NULLIF(btrim(p_model), ''), p_reserved_cost_usd_micros)
  RETURNING id INTO v_id;
  RETURN QUERY SELECT true, v_id, v_used + 1;
END $$;

REVOKE ALL ON FUNCTION public.reserve_forgewing_provider_spend(uuid, text, text, uuid, integer, text, bigint, bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_forgewing_provider_spend(uuid, text, text, uuid, integer, text, bigint, bigint)
  TO service_role;

COMMIT;
