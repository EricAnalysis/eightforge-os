
-- ── 6. Upgrade: revoke verified generations the shared predicate now holds ─
-- Same statement as 20261127041951 (append-only; history and candidates are
-- retained). Nothing previously withheld or revoked is restored here.
@@REVOCATION@@

RESET lock_timeout;
