// Coder: review and merge-request files are read as bounded, chunked helper RPCs below the
// gateway's RPC-frame limit, with a bounded browser cache; see docs/internals/coder-only.md.
import { getMessages, msg } from "gt-react";
import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestRef,
} from "@t3tools/contracts/pullRequest";
import type {
  ReviewDiffFileChunkInput,
  ReviewDiffFileChunkResult,
  ReviewDiffFileContentsInput,
  ReviewDiffFileSnapshotReference,
  ReviewDiffFileSnapshotResult,
  ReviewDiffPreviewSourceKind,
} from "@t3tools/contracts/review";
import { MAX_REVIEW_DIFF_FILE_CHUNK_BYTES } from "@t3tools/contracts/review";

import { GIT_IGNORED_WHITESPACE } from "@t3tools/client-runtime/whitespace-changes";

import { resolveFileDiffPath } from "./diffRendering";

interface GitDiffFileContentsSource {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly sourceKind: ReviewDiffPreviewSourceKind;
  readonly baseRef: string | null;
  readonly headRef: string | null;
  readonly cacheKey: string;
}

type OpenDiffFileContents<E> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: ReviewDiffFileContentsInput;
}) => Promise<AtomCommandResult<ReviewDiffFileSnapshotResult, E>>;

type ReadDiffFileChunk<E> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: ReviewDiffFileChunkInput;
}) => Promise<AtomCommandResult<ReviewDiffFileChunkResult, E>>;

type GetPullRequestDiffFileContents<E> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: PullRequestDiffFileContentsInput;
}) => Promise<AtomCommandResult<PullRequestDiffFileContentsResult, E>>;

interface PullRequestDiffFileContentsSource {
  readonly environmentId: EnvironmentId;
  readonly reference: PullRequestRef;
  readonly commit: string | null;
  readonly cacheKey: string;
}

// Bounds the browser memory held by expanded review files across a session.
const DIFF_FILE_CONTENTS_CACHE_BYTES = 64 * 1024 * 1024;
// Caps how many expanded files stay cached, however small each one is.
const DIFF_FILE_CONTENTS_CACHE_ENTRIES = 128;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const diffFileContentsCache = new Map<
  string,
  {
    readonly contents: { readonly oldContents: string; readonly newContents: string };
    readonly bytes: number;
  }
>();
let diffFileContentsCacheBytes = 0;

function readCachedDiffFileContents(key: string) {
  const cached = diffFileContentsCache.get(key);
  if (!cached) return null;
  diffFileContentsCache.delete(key);
  diffFileContentsCache.set(key, cached);
  return cached.contents;
}

function cacheDiffFileContents(
  key: string,
  contents: { readonly oldContents: string; readonly newContents: string },
): void {
  const existing = diffFileContentsCache.get(key);
  if (existing) {
    diffFileContentsCache.delete(key);
    diffFileContentsCacheBytes -= existing.bytes;
  }
  const bytes =
    textEncoder.encode(contents.oldContents).byteLength +
    textEncoder.encode(contents.newContents).byteLength;
  while (
    diffFileContentsCache.size > 0 &&
    (diffFileContentsCache.size >= DIFF_FILE_CONTENTS_CACHE_ENTRIES ||
      diffFileContentsCacheBytes + bytes > DIFF_FILE_CONTENTS_CACHE_BYTES)
  ) {
    const oldestKey = diffFileContentsCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    const oldest = diffFileContentsCache.get(oldestKey);
    diffFileContentsCache.delete(oldestKey);
    diffFileContentsCacheBytes -= oldest?.bytes ?? 0;
  }
  if (bytes > DIFF_FILE_CONTENTS_CACHE_BYTES) return;
  diffFileContentsCache.set(key, { contents, bytes });
  diffFileContentsCacheBytes += bytes;
}

function diffFileContentsCacheNamespace(source: GitDiffFileContentsSource): string {
  return JSON.stringify([
    source.environmentId,
    source.cwd,
    source.sourceKind,
    source.baseRef,
    source.headRef,
    source.cacheKey,
  ]);
}

function decodeBase64Chunk(value: string): Uint8Array {
  const decoded = globalThis.atob(value);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

async function decodeDiffFileChunk(result: ReviewDiffFileChunkResult): Promise<Uint8Array> {
  const encoded = decodeBase64Chunk(result.dataBase64);
  if (result.encoding === "base64") return encoded;
  const stream = new Blob([encoded.slice().buffer])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Mirrors Pierre's splitFileContents so line counts match its hydration.
function splitLines(contents: string): ReadonlyArray<string> {
  const lines: string[] = [];
  let start = 0;
  for (let end = contents.indexOf("\n"); end !== -1; end = contents.indexOf("\n", start)) {
    lines.push(contents.slice(start, end + 1));
    start = end + 1;
  }
  if (start < contents.length) lines.push(contents.slice(start));
  return lines;
}

// Whitespace-insensitive: `git diff -w` prints context lines from only one side.
function sameLine(patchLine: string | undefined, fileLine: string | undefined): boolean {
  return (
    patchLine !== undefined &&
    fileLine !== undefined &&
    (patchLine === fileLine ||
      patchLine.replace(GIT_IGNORED_WHITESPACE, "") ===
        fileLine.replace(GIT_IGNORED_WHITESPACE, ""))
  );
}

function hunkSideEnd(start: number, count: number): number {
  return start - (count === 0 ? 0 : 1) + count;
}

function hunkSideMatches(
  patchLines: ReadonlyArray<string>,
  patchIndex: number,
  fileLines: ReadonlyArray<string>,
  start: number,
  count: number,
): boolean {
  const fileIndex = hunkSideEnd(start, count) - count;
  for (let offset = 0; offset < count; offset++) {
    if (!sameLine(patchLines[patchIndex + offset], fileLines[fileIndex + offset])) return false;
  }
  return true;
}

// Pierre hydrates a partial patch by trusting its hunk positions, so contents that
// changed since the patch was computed make it render corrupt hunks or throw.
function reproducesPatch(fileDiff: FileDiffMetadata, oldContents: string, newContents: string) {
  const lastHunk = fileDiff.hunks.at(-1);
  if (lastHunk === undefined) return true;
  const oldLines = splitLines(oldContents);
  const newLines = splitLines(newContents);
  const hunksMatch = fileDiff.hunks.every(
    (hunk) =>
      hunkSideMatches(
        fileDiff.deletionLines,
        hunk.deletionLineIndex,
        oldLines,
        hunk.deletionStart,
        hunk.deletionCount,
      ) &&
      hunkSideMatches(
        fileDiff.additionLines,
        hunk.additionLineIndex,
        newLines,
        hunk.additionStart,
        hunk.additionCount,
      ),
  );
  return (
    hunksMatch &&
    oldLines.length - hunkSideEnd(lastHunk.deletionStart, lastHunk.deletionCount) ===
      newLines.length - hunkSideEnd(lastHunk.additionStart, lastHunk.additionCount)
  );
}

/** Loads immutable workspace file snapshots in bounded RPC chunks and retains completed files in memory. */
export function createChunkedGitDiffFileContentsLoader<E>(
  openDiffFileContents: OpenDiffFileContents<E>,
  readDiffFileChunk: ReadDiffFileChunk<E>,
  source: GitDiffFileContentsSource,
  reportTooLarge: (fileDiff: Parameters<FileDiffContentsLoader>[0], maxBytes: number) => void,
): FileDiffContentsLoader {
  const cacheNamespace = diffFileContentsCacheNamespace(source);
  const readSnapshot = async (
    snapshot: ReviewDiffFileSnapshotReference | null,
  ): Promise<string> => {
    if (snapshot === null || snapshot.totalBytes === 0) return "";
    const combined = new Uint8Array(snapshot.totalBytes);
    let offset = 0;
    while (offset < snapshot.totalBytes) {
      const result = await readDiffFileChunk({
        environmentId: source.environmentId,
        input: {
          snapshotId: snapshot.snapshotId,
          offset,
          limit: MAX_REVIEW_DIFF_FILE_CHUNK_BYTES,
        },
      });
      if (result._tag !== "Success") throw squashAtomCommandFailure(result);
      const chunk = await decodeDiffFileChunk(result.value);
      const nextOffset = offset + chunk.byteLength;
      if (
        result.value.snapshotId !== snapshot.snapshotId ||
        result.value.offset !== offset ||
        result.value.totalBytes !== snapshot.totalBytes ||
        result.value.decodedBytes !== chunk.byteLength ||
        chunk.byteLength === 0 ||
        nextOffset > snapshot.totalBytes ||
        (result.value.nextOffset !== null && result.value.nextOffset !== nextOffset)
      ) {
        throw new Error("Invalid review file chunk.");
      }
      combined.set(chunk, offset);
      offset = nextOffset;
      if (result.value.nextOffset === null) break;
    }
    if (offset !== snapshot.totalBytes) throw new Error("Incomplete review file snapshot.");
    if ((await sha256Hex(combined)) !== snapshot.contentHash) {
      throw new Error("Invalid review file snapshot hash.");
    }
    return textDecoder.decode(combined);
  };

  return async (fileDiff) => {
    const newPath = resolveFileDiffPath(fileDiff);
    const oldPath = fileDiff.prevName
      ? resolveFileDiffPath({ ...fileDiff, name: fileDiff.prevName })
      : newPath;
    const changeType = fileDiff.type;
    const cacheKey = JSON.stringify([cacheNamespace, changeType, oldPath, newPath]);
    const cached = readCachedDiffFileContents(cacheKey);
    let contents = cached;
    if (contents === null) {
      const opened = await openDiffFileContents({
        environmentId: source.environmentId,
        input: {
          cwd: source.cwd,
          sourceKind: source.sourceKind,
          changeType,
          baseRef: source.baseRef,
          headRef: source.headRef,
          oldPath,
          newPath,
        },
      });
      if (opened._tag !== "Success") throw squashAtomCommandFailure(opened);
      if (opened.value._tag === "tooLarge") {
        reportTooLarge(fileDiff, opened.value.maxBytes);
        return null;
      }
      const [oldContents, newContents] = await Promise.all([
        readSnapshot(opened.value.oldFile),
        readSnapshot(opened.value.newFile),
      ]);
      contents = { oldContents, newContents };
      cacheDiffFileContents(cacheKey, contents);
    }

    const newFile = {
      name: newPath,
      contents: contents.newContents,
      cacheKey: `${cacheNamespace}:new:${newPath}`,
    };
    if (fileDiff.type === "rename-pure") return { oldFile: null, newFile };
    if (!reproducesPatch(fileDiff, contents.oldContents, contents.newContents)) {
      throw new Error(
        (await getMessages())(
          msg("This file changed since the diff was loaded. Refresh the diff to expand it."),
        ),
      );
    }
    return {
      oldFile: {
        name: oldPath,
        contents: contents.oldContents,
        cacheKey: `${cacheNamespace}:old:${oldPath}`,
      },
      newFile,
    };
  };
}

/** Loads GitLab-backed files at the exact revisions used for the merge-request patch. */
export function createPullRequestDiffFileContentsLoader<E>(
  getDiffFileContents: GetPullRequestDiffFileContents<E>,
  source: PullRequestDiffFileContentsSource,
): FileDiffContentsLoader {
  return async (fileDiff) => {
    const newPath = resolveFileDiffPath(fileDiff);
    const oldPath = fileDiff.prevName
      ? resolveFileDiffPath({ ...fileDiff, name: fileDiff.prevName })
      : newPath;
    const cacheKey = JSON.stringify([
      source.environmentId,
      source.cacheKey,
      fileDiff.type,
      oldPath,
      newPath,
    ]);
    let contents = readCachedDiffFileContents(cacheKey);
    if (contents === null) {
      const result = await getDiffFileContents({
        environmentId: source.environmentId,
        input: {
          ...source.reference,
          ...(source.commit === null ? {} : { commit: source.commit }),
          changeType: fileDiff.type,
          oldPath,
          newPath,
        },
      });
      if (result._tag !== "Success") throw squashAtomCommandFailure(result);
      contents = result.value;
      cacheDiffFileContents(cacheKey, contents);
    }
    const newFile = {
      name: newPath,
      contents: contents.newContents,
      cacheKey: `${source.cacheKey}:new:${newPath}`,
    };
    if (fileDiff.type === "rename-pure") return { oldFile: null, newFile };
    if (!reproducesPatch(fileDiff, contents.oldContents, contents.newContents)) {
      throw new Error(
        (await getMessages())(
          msg("This file changed since the diff was loaded. Refresh the diff to expand it."),
        ),
      );
    }
    return {
      oldFile: {
        name: oldPath,
        contents: contents.oldContents,
        cacheKey: `${source.cacheKey}:old:${oldPath}`,
      },
      newFile,
    };
  };
}
