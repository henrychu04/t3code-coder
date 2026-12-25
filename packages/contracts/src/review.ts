import * as Schema from "effect/Schema";
import {
  GitRefName,
  NonBlankString,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { GitCommandError } from "./git.ts";
import { VcsError } from "./vcs.ts";

// An object id or HEAD, never an option-looking ref, since it is passed to git as a revision.
const ReviewMergeBase = Schema.String.check(
  Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64}|HEAD)$/),
);

export const ReviewDiffChangeType = Schema.Literals([
  "change",
  "rename-pure",
  "rename-changed",
  "new",
  "deleted",
]);
export type ReviewDiffChangeType = typeof ReviewDiffChangeType.Type;

const ReviewDiffFileInput = Schema.Struct({
  path: Schema.NonEmptyString,
  previousPath: Schema.NullOr(Schema.NonEmptyString),
  sourceKind: Schema.Literals(["working-tree", "branch-range", "commit"]),
  // The preview's change type; the server still confirms a tracked path before relying on it.
  changeType: Schema.optionalKey(ReviewDiffChangeType),
});
export type ReviewDiffFileInput = typeof ReviewDiffFileInput.Type;

export const REVIEW_FILE_GROUP_LIMIT = 32;

export const ReviewDiffPreviewInput = Schema.Struct({
  cwd: NonBlankString,
  baseRef: Schema.optional(GitRefName),
  // A branch-range file read reuses its preview's merge base instead of resolving it again.
  mergeBase: Schema.optionalKey(ReviewMergeBase),
  commitSha: Schema.optional(TrimmedNonEmptyString),
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
  sourceKind: Schema.optionalKey(Schema.Literals(["working-tree", "branch-range"])),
  trackedOnly: Schema.optionalKey(Schema.Boolean),
  /** From a trackedOnly result, so the complete read adds only the untracked files. */
  completionToken: Schema.optionalKey(Schema.String),
  /** Opt into delta completion responses instead of resending tracked files. */
  completionDelta: Schema.optionalKey(Schema.Boolean),
  /** Attach per-file content fingerprints so patch caches survive unchanged refreshes. */
  includeFileFingerprints: Schema.optionalKey(Schema.Boolean),
  metadataOnly: Schema.optionalKey(Schema.Boolean),
  file: Schema.optionalKey(ReviewDiffFileInput),
  /**
   * Files of one comparison, answered with one source each. A file with no source in the answer
   * needs a read of its own. Send it only to a server with the `reviewFileGroups` capability:
   * others ignore it and diff everything.
   */
  files: Schema.optionalKey(
    Schema.Array(ReviewDiffFileInput).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(REVIEW_FILE_GROUP_LIMIT),
    ),
  ),
});
export type ReviewDiffPreviewInput = typeof ReviewDiffPreviewInput.Type;

export const ReviewBranchCommitsInput = Schema.Struct({
  cwd: NonBlankString,
  baseRef: Schema.optional(GitRefName),
});
export type ReviewBranchCommitsInput = typeof ReviewBranchCommitsInput.Type;

export const ReviewBranchCommitsResult = Schema.Struct({
  commits: Schema.Array(
    Schema.Struct({
      sha: Schema.String,
      subject: Schema.String,
      committedAt: Schema.String,
    }),
  ),
  truncated: Schema.Boolean,
});
export type ReviewBranchCommitsResult = typeof ReviewBranchCommitsResult.Type;

export const ReviewDiffPreviewSourceKind = Schema.Literals([
  "working-tree",
  "branch-range",
  "commit",
]);
export type ReviewDiffPreviewSourceKind = typeof ReviewDiffPreviewSourceKind.Type;

export const ReviewDiffFileStat = Schema.Struct({
  path: Schema.String,
  previousPath: Schema.NullOr(Schema.String),
  // Older servers omit it.
  changeType: Schema.optionalKey(ReviewDiffChangeType),
  additions: Schema.Number,
  deletions: Schema.Number,
  // Content identity for patch cache invalidation; present only when requested.
  fingerprint: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ReviewDiffFileStat = typeof ReviewDiffFileStat.Type;

export const ReviewDiffPreviewSource = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ReviewDiffPreviewSourceKind,
  title: TrimmedNonEmptyString,
  commitSubject: Schema.optionalKey(TrimmedNonEmptyString),
  baseRef: Schema.NullOr(GitRefName),
  headRef: Schema.NullOr(GitRefName),
  // Branch-range only; older servers omit it.
  mergeBase: Schema.optionalKey(ReviewMergeBase),
  diff: Schema.String,
  diffHash: TrimmedNonEmptyString,
  truncated: Schema.Boolean,
  patchesDeferred: Schema.optionalKey(Schema.Boolean),
  files: Schema.optionalKey(Schema.Array(ReviewDiffFileStat)),
});
export type ReviewDiffPreviewSource = typeof ReviewDiffPreviewSource.Type;

export const ReviewDiffFileContentsInput = Schema.Struct({
  cwd: NonBlankString,
  sourceKind: ReviewDiffPreviewSourceKind,
  changeType: ReviewDiffChangeType,
  baseRef: Schema.NullOr(GitRefName),
  headRef: Schema.NullOr(GitRefName),
  oldPath: Schema.NonEmptyString,
  newPath: Schema.NonEmptyString,
});
export type ReviewDiffFileContentsInput = typeof ReviewDiffFileContentsInput.Type;

export const ReviewDiffFileContentsResult = Schema.Struct({
  oldContents: Schema.String,
  newContents: Schema.String,
});
export type ReviewDiffFileContentsResult = typeof ReviewDiffFileContentsResult.Type;

// Coder: expanded review files travel as immutable snapshots read in bounded, optionally gzipped
// chunks so no stdio frame approaches the gateway's 8 MiB limit.
export const MAX_REVIEW_DIFF_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_REVIEW_DIFF_FILE_CHUNK_BYTES = 512 * 1024;

export class ReviewDiffFileTooLargeError extends Schema.TaggedError<ReviewDiffFileTooLargeError>()(
  "ReviewDiffFileTooLargeError",
  {
    path: Schema.NonEmptyString,
    maxBytes: PositiveInt,
  },
) {
  override get message(): string {
    return `Review file ${this.path} exceeds the ${this.maxBytes}-byte expansion limit.`;
  }
}

export const ReviewDiffFileSnapshotReference = Schema.Struct({
  snapshotId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  totalBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_REVIEW_DIFF_FILE_BYTES)),
  contentHash: TrimmedNonEmptyString,
});
export type ReviewDiffFileSnapshotReference = typeof ReviewDiffFileSnapshotReference.Type;

export const ReviewDiffFileSnapshotResult = Schema.Union([
  Schema.TaggedStruct("opened", {
    oldFile: Schema.NullOr(ReviewDiffFileSnapshotReference),
    newFile: Schema.NullOr(ReviewDiffFileSnapshotReference),
  }),
  Schema.TaggedStruct("tooLarge", {
    path: Schema.NonEmptyString,
    maxBytes: PositiveInt,
  }),
]);
export type ReviewDiffFileSnapshotResult = typeof ReviewDiffFileSnapshotResult.Type;

export const ReviewDiffFileChunkInput = Schema.Struct({
  snapshotId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  offset: NonNegativeInt,
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(MAX_REVIEW_DIFF_FILE_CHUNK_BYTES)),
});
export type ReviewDiffFileChunkInput = typeof ReviewDiffFileChunkInput.Type;

export const ReviewDiffFileChunkResult = Schema.Struct({
  snapshotId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  offset: NonNegativeInt,
  totalBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_REVIEW_DIFF_FILE_BYTES)),
  encoding: Schema.Literals(["base64", "gzip-base64"]),
  decodedBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_REVIEW_DIFF_FILE_CHUNK_BYTES)),
  dataBase64: Schema.String,
  nextOffset: Schema.NullOr(NonNegativeInt),
});
export type ReviewDiffFileChunkResult = typeof ReviewDiffFileChunkResult.Type;

export const ReviewDiffPreviewResult = Schema.Struct({
  cwd: NonBlankString,
  generatedAt: Schema.DateTimeUtc,
  sources: Schema.Array(ReviewDiffPreviewSource),
  incomplete: Schema.optionalKey(Schema.Boolean),
  completionToken: Schema.optionalKey(Schema.String),
  completionMode: Schema.optionalKey(Schema.Literals(["unchanged", "append-files"])),
});
export type ReviewDiffPreviewResult = typeof ReviewDiffPreviewResult.Type;

export const ReviewDiffPreviewError = Schema.Union([VcsError, GitCommandError]);
export type ReviewDiffPreviewError = typeof ReviewDiffPreviewError.Type;

export const ReviewDiffFileError = Schema.Union([
  VcsError,
  GitCommandError,
  ReviewDiffFileTooLargeError,
]);
export type ReviewDiffFileError = typeof ReviewDiffFileError.Type;

export const ReviewDiffFileSnapshotError = Schema.Union([VcsError, GitCommandError]);
export type ReviewDiffFileSnapshotError = typeof ReviewDiffFileSnapshotError.Type;
