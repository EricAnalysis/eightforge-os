import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import type { QualificationEvidenceIdentity, QualificationEvidenceRef } from '@/lib/server/qualificationEvidenceRef';

/**
 * Locates the bytes a qualification_evidence_ref_v1 reference names, from the
 * places engineering evidence already lives. It stores nothing and keeps no
 * catalogue of its own: a reference is content-addressed, so the resolver
 * only looks in fixed, configured locations and returns bytes whose identity
 * the caller then verifies (`inspectControlledEngineeringEvidence`). It never
 * decides access, never returns bytes for a reference it cannot place
 * exactly, and never follows a model-chosen path.
 *
 * Locations (all optional; an unset location is reported as unavailable):
 * - acceptance_report: `git cat-file` of `<commitSha>:<path>` in the
 *   configured read-only repository checkout, for the configured repository
 *   slug, under an allowlisted path prefix, and only when the commit's tree
 *   names exactly the referenced blob;
 * - qualification_manifest: the frozen qualification manifests tracked at
 *   the checkout's HEAD in the fixed manifest directory, matched by SHA-256;
 * - run_artifact: `<runRoot>/<runId>/<fileName>` under the configured run
 *   artifact root, with the real path confined to that root and no links.
 * qualification_case and verifier_assertion name parts of other artifacts;
 * the investigation derives or corroborates them from verified bytes.
 */

export const ENGINEERING_ARTIFACT_MAX_BYTES = 1_048_576;
export const ENGINEERING_REPORT_PATH_PREFIXES = Object.freeze(['docs/audits/', 'docs/releases/', 'scripts/evaluation/']);
export const ENGINEERING_MANIFEST_DIRECTORY = 'scripts/evaluation/ai-provider-campaign/frozen/';
export const DEFAULT_ENGINEERING_REPOSITORY = 'EricAnalysis/eightforge-os';

export type EngineeringArtifactConfig = Readonly<{
  repositoryRoot: string | null;
  repository: string;
  runArtifactRoot: string | null;
}>;

export function readEngineeringArtifactConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): EngineeringArtifactConfig {
  const absolute = (value: string | undefined) => {
    const trimmed = value?.trim();
    return trimmed && path.isAbsolute(trimmed) && !trimmed.includes('\0') ? trimmed : null;
  };
  return Object.freeze({
    repositoryRoot: absolute(env.FORGEWING_ENGINEERING_REPOSITORY_ROOT),
    repository: env.FORGEWING_ENGINEERING_REPOSITORY?.trim() || DEFAULT_ENGINEERING_REPOSITORY,
    runArtifactRoot: absolute(env.FORGEWING_ENGINEERING_RUN_ARTIFACT_ROOT),
  });
}

export type ArtifactProvenance =
  | Readonly<{ source: 'repository_object'; repository: string; commitSha: string; path: string; blobSha: string }>
  | Readonly<{ source: 'run_artifact_root'; runId: string; fileName: string }>;

export type ArtifactResolution =
  | Readonly<{ status: 'located'; bytes: Uint8Array; provenance: ArtifactProvenance }>
  | Readonly<{ status: 'derived_kind' }>
  | Readonly<{ status: 'unavailable'; reason: ArtifactUnavailableReason }>;

export type ArtifactUnavailableReason =
  | 'repository_not_configured' | 'repository_mismatch' | 'path_not_allowlisted' | 'object_missing'
  | 'blob_mismatch' | 'run_root_not_configured' | 'artifact_missing' | 'artifact_not_regular_file'
  | 'artifact_outside_root' | 'artifact_too_large' | 'manifest_not_found' | 'read_failed';

function gitEnv(): NodeJS.ProcessEnv {
  return <NodeJS.ProcessEnv><unknown>{
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_'))),
    GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
  };
}

function git(root: string, args: readonly string[]): Buffer {
  return execFileSync('git', ['--no-pager', '-c', 'core.fsmonitor=false', '-C', root, ...args], {
    env: gitEnv(), timeout: 10_000, maxBuffer: ENGINEERING_ARTIFACT_MAX_BYTES + 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function resolveAcceptanceReport(
  identity: QualificationEvidenceIdentity<'acceptance_report'>, config: EngineeringArtifactConfig,
): ArtifactResolution {
  if (!config.repositoryRoot) return { status: 'unavailable', reason: 'repository_not_configured' };
  if (identity.repository !== config.repository) return { status: 'unavailable', reason: 'repository_mismatch' };
  if (!ENGINEERING_REPORT_PATH_PREFIXES.some((prefix) => identity.path.startsWith(prefix))) {
    return { status: 'unavailable', reason: 'path_not_allowlisted' };
  }
  let named: string;
  try {
    named = git(config.repositoryRoot, ['rev-parse', '--verify', '--quiet', `${identity.commitSha}^{commit}:${identity.path}`])
      .toString('utf8').trim();
  } catch {
    return { status: 'unavailable', reason: 'object_missing' };
  }
  if (named !== identity.blobSha) return { status: 'unavailable', reason: 'blob_mismatch' };
  try {
    const size = Number(git(config.repositoryRoot, ['cat-file', '-s', named]).toString('utf8').trim());
    if (!Number.isFinite(size) || size > ENGINEERING_ARTIFACT_MAX_BYTES) return { status: 'unavailable', reason: 'artifact_too_large' };
    const bytes = git(config.repositoryRoot, ['cat-file', 'blob', named]);
    return { status: 'located', bytes, provenance: { source: 'repository_object', repository: config.repository,
      commitSha: identity.commitSha, path: identity.path, blobSha: named } };
  } catch {
    return { status: 'unavailable', reason: 'read_failed' };
  }
}

function resolveManifest(
  identity: QualificationEvidenceIdentity<'qualification_manifest'>, config: EngineeringArtifactConfig,
): ArtifactResolution {
  if (!config.repositoryRoot) return { status: 'unavailable', reason: 'repository_not_configured' };
  try {
    const head = git(config.repositoryRoot, ['rev-parse', '--verify', 'HEAD^{commit}']).toString('utf8').trim();
    const listing = git(config.repositoryRoot, ['ls-tree', '-z', head, '--', ENGINEERING_MANIFEST_DIRECTORY]).toString('utf8');
    for (const entry of listing.split('\0')) {
      const match = /^100644 blob ([a-f0-9]{40,64})\t(.+)$/u.exec(entry);
      if (!match || !match[2]!.endsWith('.manifest.json')) continue;
      const size = Number(git(config.repositoryRoot, ['cat-file', '-s', match[1]!]).toString('utf8').trim());
      if (!Number.isFinite(size) || size > ENGINEERING_ARTIFACT_MAX_BYTES) continue;
      const bytes = git(config.repositoryRoot, ['cat-file', 'blob', match[1]!]);
      if (createHash('sha256').update(bytes).digest('hex') === identity.manifestSha256) {
        return { status: 'located', bytes, provenance: { source: 'repository_object', repository: config.repository,
          commitSha: head, path: match[2]!, blobSha: match[1]! } };
      }
    }
    return { status: 'unavailable', reason: 'manifest_not_found' };
  } catch {
    return { status: 'unavailable', reason: 'read_failed' };
  }
}

function resolveRunArtifact(
  identity: QualificationEvidenceIdentity<'run_artifact'>, config: EngineeringArtifactConfig,
): ArtifactResolution {
  if (!config.runArtifactRoot) return { status: 'unavailable', reason: 'run_root_not_configured' };
  // The identity schema already refuses separators, NUL and dot segments; check again here.
  if (/[\\/\0]/u.test(identity.runId) || /[\\/\0]/u.test(identity.fileName)
    || ['.', '..'].includes(identity.runId) || ['.', '..'].includes(identity.fileName)) {
    return { status: 'unavailable', reason: 'artifact_outside_root' };
  }
  let root: string;
  let real: string;
  try {
    root = realpathSync(config.runArtifactRoot);
    const candidate = path.join(root, identity.runId, identity.fileName);
    const stat = lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return { status: 'unavailable', reason: 'artifact_not_regular_file' };
    if (stat.size > ENGINEERING_ARTIFACT_MAX_BYTES) return { status: 'unavailable', reason: 'artifact_too_large' };
    real = realpathSync(candidate);
  } catch {
    return { status: 'unavailable', reason: 'artifact_missing' };
  }
  const relative = path.relative(root, real);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)
    || relative.split(path.sep).length !== 2) {
    return { status: 'unavailable', reason: 'artifact_outside_root' };
  }
  try {
    return { status: 'located', bytes: readFileSync(real),
      provenance: { source: 'run_artifact_root', runId: identity.runId, fileName: identity.fileName } };
  } catch {
    return { status: 'unavailable', reason: 'read_failed' };
  }
}

/** Locate bytes for a verified reference. The caller verifies them against the identity. */
export function resolveEngineeringArtifact(
  ref: QualificationEvidenceRef, config: EngineeringArtifactConfig,
): ArtifactResolution {
  switch (ref.kind) {
    case 'acceptance_report':
      return resolveAcceptanceReport(ref.identity as QualificationEvidenceIdentity<'acceptance_report'>, config);
    case 'qualification_manifest':
      return resolveManifest(ref.identity as QualificationEvidenceIdentity<'qualification_manifest'>, config);
    case 'run_artifact':
      return resolveRunArtifact(ref.identity as QualificationEvidenceIdentity<'run_artifact'>, config);
    case 'qualification_case':
    case 'verifier_assertion':
      return { status: 'derived_kind' };
    default:
      return { status: 'unavailable', reason: 'read_failed' };
  }
}
