"""Generate the V1 equal-access migration from the CURRENT definitions of the five
customer-facing SQL functions, replacing only the organization-role predicate.
Usage: python -I gen_equal_access.py <migrations dir> <output file>"""
import re
import sys
from pathlib import Path

MIG = Path(sys.argv[1])
OUT = Path(sys.argv[2])


def extract(file_name: str, header_regex: str) -> str:
    text = (MIG / file_name).read_text(encoding="utf-8").replace("\r\n", "\n")
    m = re.search(header_regex, text)
    assert m, (file_name, header_regex)
    start = m.start()
    as_m = re.compile(r"AS (\$[A-Za-z_]*\$)").search(text, start)
    tag = as_m.group(1)
    body_end = text.index(tag, as_m.end())
    end = text.index(";", body_end) + 1
    return text[start:end]


def swap(definition: str, old: str, new: str) -> str:
    assert definition.count(old) == 1, (old, definition.count(old))
    return definition.replace(old, new)


G4 = "20261203220000_operator_improvement_identity_lineage.sql"
ROLE_G4 = "AND u.organization_id = p_organization_id AND lower(btrim(u.role)) IN ('owner','admin'))"
MEMBER_G4 = "AND u.organization_id = p_organization_id)"

submit = swap(extract(G4, r"CREATE FUNCTION public\.submit_operator_improvement_request\("), ROLE_G4, MEMBER_G4)
approve = swap(extract(G4, r"CREATE FUNCTION public\.approve_operator_improvement_disclosure\("), ROLE_G4, MEMBER_G4)
replace = swap(extract(G4, r"CREATE FUNCTION public\.replace_operator_improvement_disclosure\("), ROLE_G4, MEMBER_G4)
submit, approve, replace = (d.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1) for d in (submit, approve, replace))

RPC = "20261109120000_rpc_refusals_not_retryable.sql"
ROLE_HM = "AND organization_id=p_organization_id AND role IN ('owner','admin') FOR SHARE;"
MEMBER_HM = "AND organization_id=p_organization_id FOR SHARE;"
header_approve = swap(extract(RPC, r"CREATE OR REPLACE FUNCTION public\.approve_customer_header_mapping\("), ROLE_HM, MEMBER_HM)
header_transition = swap(extract(RPC, r"CREATE OR REPLACE FUNCTION public\.transition_customer_header_mapping\("), ROLE_HM, MEMBER_HM)
MSG_OLD = "same-organization owner/admin required"
MSG_NEW = "same-organization member required"
header_approve = swap(header_approve, MSG_OLD, MSG_NEW)
header_transition = swap(header_transition, MSG_OLD, MSG_NEW)

SS = "20261110220125_spreadsheet_source_contribution_authority.sql"
operator_actor = extract(SS, r"CREATE FUNCTION spreadsheet_authority_private\.operator_actor\(\)")
operator_actor = swap(operator_actor, """    WHERE p.id = v_actor AND p.organization_id IS NOT NULL
      AND lower(btrim(p.role)) IN ('owner', 'admin') FOR SHARE) THEN
    RAISE EXCEPTION 'project administrator required' USING ERRCODE = '42501';""",
                      """    WHERE p.id = v_actor AND p.organization_id IS NOT NULL FOR SHARE) THEN
    RAISE EXCEPTION 'organization member required' USING ERRCODE = '42501';""")
operator_actor = operator_actor.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1)

for name, d in [("submit", submit), ("approve", approve), ("replace", replace), ("header_approve", header_approve),
                ("header_transition", header_transition), ("operator_actor", operator_actor)]:
    assert "'owner'" not in d and "'admin'" not in d and "owner/admin" not in d, name

OUT.write_text("""-- V1 user access policy (owner decision, 2026-12-03): EightForge has no
-- product RBAC yet. Every authenticated user of an organization has equal
-- access to customer-facing functionality within that organization and its
-- projects. This forward-only migration removes the customer-facing
-- organization-role predicate (owner/admin) from the five SQL writers that
-- still carried it, and nothing else:
--   1. submit_operator_improvement_request            (improvement submission)
--   2. approve_operator_improvement_disclosure        (explicit proposal approval)
--   3. replace_operator_improvement_disclosure        (explicit proposal revision)
--   4. approve_customer_header_mapping / transition_customer_header_mapping
--   5. spreadsheet_authority_private.operator_actor() (spreadsheet source and
--      contribution decisions)
-- Each body is the current definition copied verbatim with only the role
-- predicate removed. Kept unchanged: authentication (service_role or the
-- verified JWT), same-organization membership, project/document/request
-- scope, digest re-derivation, explicit-approval and confirmation contracts,
-- idempotency, append-only history, actor identity recorded on every row, and
-- every platform-owner, worker and service-role boundary. user_profiles.role
-- is still stored for a future, separately authorized RBAC phase; it simply
-- no longer gates customer-facing actions.

""" + "\n\n".join([submit, approve, replace, header_approve, header_transition, operator_actor]) + "\n", encoding="utf-8", newline="\n")
print("written", OUT)
