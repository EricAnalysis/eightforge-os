-- Disposable acceptance for operator improvement intake (f25f308). Not for any shared database.
\set ON_ERROR_STOP 0
SET client_min_messages = notice;

-- Two tenants. Org A: owner, admin, member. Org B: owner. Synthetic ids only.
INSERT INTO auth.users(id) VALUES
 ('a0000000-0000-4000-8000-0000000000a1'), ('a0000000-0000-4000-8000-0000000000a2'),
 ('a0000000-0000-4000-8000-0000000000a3'), ('b0000000-0000-4000-8000-0000000000b1');
INSERT INTO public.organizations(id, name) VALUES
 ('a0000000-0000-4000-8000-000000000001', 'acceptance org A'),
 ('b0000000-0000-4000-8000-000000000001', 'acceptance org B');
INSERT INTO public.user_profiles(id, organization_id, role) VALUES
 ('a0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', 'owner'),
 ('a0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-000000000001', 'admin'),
 ('a0000000-0000-4000-8000-0000000000a3', 'a0000000-0000-4000-8000-000000000001', 'member'),
 ('b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-000000000001', 'owner');
INSERT INTO public.projects(id, organization_id, name) VALUES
 ('a0000000-0000-4000-8000-000000000301', 'a0000000-0000-4000-8000-000000000001', 'org A project'),
 ('b0000000-0000-4000-8000-000000000301', 'b0000000-0000-4000-8000-000000000001', 'org B project');
-- Stand-in for the contract the investigator failed on (inv-02). Metadata only, no content.
INSERT INTO public.documents(id, organization_id, project_id, name, storage_path, document_type, created_at) VALUES
 ('a0000000-0000-4000-8000-000000000101', 'a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000301',
  'contract.pdf', 'acceptance/contract.pdf', 'contract', now());

CREATE SCHEMA acc;
-- Same projection the service builds (buildOperatorImprovementPayload); the RPC re-derives and compares it.
CREATE FUNCTION acc.payload(req uuid, kind text, stmt text, docs uuid[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('schemaVersion','operator_improvement_v1','signalKind','operator_reported_improvement',
    'code','operator_reported_improvement','requestId',req::text,'requestKind',kind,
    'statementDigestSha256', encode(extensions.digest(convert_to(stmt,'UTF8'),'sha256'),'hex'),
    'evidenceRefs', coalesce((SELECT jsonb_agg('sha256:'||encode(extensions.digest(convert_to(d::text,'UTF8'),'sha256'),'hex') ORDER BY d) FROM unnest(docs) d),'[]'::jsonb));
$$;
