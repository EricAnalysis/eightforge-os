-- DISPOSABLE DATABASES ONLY. Puts a throwaway, fully migrated database into the
-- authoritative mode so the qualified A1/A2 authority tests exercise their
-- path under its explicit activation requirement. This is not an activation
-- procedure and must never be run against a shared or production database.
\set ON_ERROR_STOP 1
UPDATE extraction_authority_private.canonical_authority_mode
  SET mode = 'authoritative', reason = 'disposable authoritative-path test', changed_at = now();
