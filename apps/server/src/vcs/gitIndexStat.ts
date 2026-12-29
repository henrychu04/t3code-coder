// oxlint-disable effecttsgo/node-builtin-import -- Pure helpers; the index checksum is SHA-1 over bytes.
import * as NodeBuffer from "node:buffer";
import * as NodeCrypto from "node:crypto";
export const IN_PROCESS_INDEX_MAX_BYTES = 16 * 1024 * 1024;
// Two-index path comparison runs on the event loop; larger pairs fall back to Git.
export const IN_PROCESS_INDEX_DIFF_MAX_BYTES = 1024 * 1024;

const ENTRY_FIXED_BYTES = 62;
const SHA1_BYTES = 20;
const MODE_TYPE_MASK = 0o170000;
const MODE_DIRECTORY = 0o040000;
const MODE_GITLINK = 0o160000;
const FLAG_ASSUME_VALID = 0x8000;
const FLAG_EXTENDED = 0x4000;
const FLAG_STAGE = 0x3000;
const FLAG_NAME_LENGTH = 0x0fff;
const EXTENDED_SKIP_WORKTREE = 0x4000;
// Extensions that omit or collapse tracked paths from the main entry list.
const ENTRY_LIST_UNSAFE_EXTENSIONS = new Set(["link", "sdir"]);

// A leading U+FEFF in an index path is part of the filename.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const encoder = new TextEncoder();

export interface IndexMetadata {
  readonly flagged: boolean;
  readonly hasGitlinks: boolean;
}

/**
 * Inspects a SHA-1 v2/v3 index without spawning Git, reporting assume-unchanged / skip-worktree
 * flags and gitlink entries. Allows cache extensions such as `UNTR` and `FSMN` that never hold
 * entry flags or omit entries; returns null for conflicts, v4, split, or sparse indexes so
 * callers ask Git.
 */
export function inspectIndex(bytes: Uint8Array): IndexMetadata | null {
  // Coder: only the checkpoint scans run in Linux workspaces, never clonefile restats.
  const cursor = openIndex(bytes);
  if (cursor === null) return null;
  while (cursor.index < cursor.count) {
    if (!advanceIndexEntry(cursor, false)) return null;
  }
  return validateIndexExtensions(cursor, ENTRY_LIST_UNSAFE_EXTENSIONS)
    ? { flagged: cursor.flagged, hasGitlinks: cursor.hasGitlinks }
    : null;
}

/**
 * Whether `candidate` has a tracked path that `base` lacks (optionally under `prefix` and
 * excluding `ignorePaths`). Returns `null` when either index cannot be decoded in-process.
 */
export function indexHasAdditionalEntries(
  candidate: Uint8Array,
  base: Uint8Array | null,
  options?: {
    readonly prefix?: string;
    readonly ignoreCase?: boolean;
    readonly ignorePaths?: ReadonlySet<string>;
  },
): boolean | null {
  if (
    base !== null &&
    candidate.length === base.length &&
    NodeBuffer.Buffer.compare(candidate, base) === 0
  ) {
    return false;
  }
  const candidateCursor = openIndex(candidate);
  if (candidateCursor === null) return null;
  const baseCursor = base === null ? null : openIndex(base);
  if (base !== null && baseCursor === null) return null;

  const prefix = options?.prefix ?? "";
  const prefixBytes = prefix !== "" ? encoder.encode(prefix) : undefined;
  const ignoreCase = options?.ignoreCase === true;
  const ignorePaths = options?.ignorePaths;

  let baseLoaded = false;
  let basePrevStart = -1;
  let basePrevEnd = -1;
  const nextBase = (): boolean | null => {
    if (baseCursor === null || baseCursor.index >= baseCursor.count) {
      baseLoaded = false;
      return false;
    }
    if (!advanceIndexEntry(baseCursor, true)) return null;
    if (
      basePrevStart >= 0 &&
      compareByteRange(
        baseCursor.bytes,
        basePrevStart,
        basePrevEnd,
        baseCursor.bytes,
        baseCursor.nameStart,
        baseCursor.nameEnd,
      ) >= 0
    ) {
      return null;
    }
    basePrevStart = baseCursor.nameStart;
    basePrevEnd = baseCursor.nameEnd;
    baseLoaded = true;
    return true;
  };

  let hasAdditional = false;
  let candidatePrevStart = -1;
  let candidatePrevEnd = -1;
  while (candidateCursor.index < candidateCursor.count) {
    if (!advanceIndexEntry(candidateCursor, true)) return null;
    if (
      candidatePrevStart >= 0 &&
      compareByteRange(
        candidateCursor.bytes,
        candidatePrevStart,
        candidatePrevEnd,
        candidateCursor.bytes,
        candidateCursor.nameStart,
        candidateCursor.nameEnd,
      ) >= 0
    ) {
      return null;
    }
    candidatePrevStart = candidateCursor.nameStart;
    candidatePrevEnd = candidateCursor.nameEnd;
    if (hasAdditional) continue;
    if (
      prefixBytes !== undefined &&
      !startsWithByteRange(
        candidateCursor.bytes,
        candidateCursor.nameStart,
        candidateCursor.nameEnd,
        prefixBytes,
        ignoreCase,
      )
    ) {
      continue;
    }
    let matched = false;
    if (baseCursor !== null) {
      while (true) {
        if (!baseLoaded) {
          const advanced = nextBase();
          if (advanced === null) return null;
          if (!advanced) break;
        }
        const cmp = compareByteRange(
          baseCursor.bytes,
          baseCursor.nameStart,
          baseCursor.nameEnd,
          candidateCursor.bytes,
          candidateCursor.nameStart,
          candidateCursor.nameEnd,
        );
        if (cmp < 0) {
          baseLoaded = false;
          continue;
        }
        if (cmp === 0) {
          baseLoaded = false;
          matched = true;
        }
        break;
      }
    }
    if (matched) continue;
    if (
      ignorePaths !== undefined &&
      ignorePaths.size > 0 &&
      ignorePaths.has(
        decoder.decode(
          candidateCursor.bytes.subarray(candidateCursor.nameStart, candidateCursor.nameEnd),
        ),
      )
    ) {
      continue;
    }
    hasAdditional = true;
  }

  if (baseCursor !== null) {
    while (baseCursor.index < baseCursor.count) {
      if (nextBase() === null) return null;
    }
    if (!validateIndexExtensions(baseCursor, ENTRY_LIST_UNSAFE_EXTENSIONS)) return null;
  }
  if (!validateIndexExtensions(candidateCursor, ENTRY_LIST_UNSAFE_EXTENSIONS)) return null;
  return hasAdditional;
}

interface IndexCursor {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  readonly version: number;
  readonly count: number;
  readonly bodyEnd: number;
  index: number;
  offset: number;
  entryOffset: number;
  nameStart: number;
  nameEnd: number;
  flagged: boolean;
  hasGitlinks: boolean;
}

function openIndex(bytes: Uint8Array): IndexCursor | null {
  if (bytes.length < 12 + SHA1_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 0x44 || bytes[1] !== 0x49 || bytes[2] !== 0x52 || bytes[3] !== 0x43) {
    return null;
  }
  const version = view.getUint32(4);
  if (version !== 2 && version !== 3) return null;
  const bodyEnd = bytes.length - SHA1_BYTES;
  const expected = NodeCrypto.createHash("sha1").update(bytes.subarray(0, bodyEnd)).digest();
  if (!expected.equals(bytes.subarray(bodyEnd))) return null;
  return {
    bytes,
    view,
    version,
    count: view.getUint32(8),
    bodyEnd,
    index: 0,
    offset: 12,
    entryOffset: 0,
    nameStart: 0,
    nameEnd: 0,
    flagged: false,
    hasGitlinks: false,
  };
}

function advanceIndexEntry(cursor: IndexCursor, rejectDirectory: boolean): boolean {
  const { bytes, view, version, bodyEnd, offset } = cursor;
  if (offset + ENTRY_FIXED_BYTES > bodyEnd) return false;
  const modeType = view.getUint32(offset + 24) & MODE_TYPE_MASK;
  if (rejectDirectory && modeType === MODE_DIRECTORY) {
    return false;
  }
  if (modeType === MODE_GITLINK) cursor.hasGitlinks = true;
  const flags = view.getUint16(offset + 60);
  if (flags & FLAG_STAGE) return false;
  if (flags & FLAG_ASSUME_VALID) cursor.flagged = true;
  let nameStart = offset + ENTRY_FIXED_BYTES;
  if (flags & FLAG_EXTENDED) {
    if (version < 3 || nameStart + 2 > bodyEnd) return false;
    if (view.getUint16(nameStart) & EXTENDED_SKIP_WORKTREE) cursor.flagged = true;
    nameStart += 2;
  }
  const nameLength = flags & FLAG_NAME_LENGTH;
  const nameEnd =
    nameLength < FLAG_NAME_LENGTH ? nameStart + nameLength : bytes.indexOf(0, nameStart);
  if (nameEnd < 0 || nameEnd >= bodyEnd || bytes[nameEnd] !== 0) return false;
  cursor.entryOffset = offset;
  cursor.nameStart = nameStart;
  cursor.nameEnd = nameEnd;
  // Entries are NUL-padded to a multiple of eight bytes, with at least one NUL.
  cursor.offset = offset + ((nameEnd - offset + 8) & ~7);
  cursor.index++;
  return true;
}

function validateIndexExtensions(
  cursor: IndexCursor,
  unsafeExtensions: ReadonlySet<string>,
): boolean {
  const { bytes, view, bodyEnd } = cursor;
  let offset = cursor.offset;
  while (offset < bodyEnd) {
    if (offset + 8 > bodyEnd) return false;
    const firstByte = bytes[offset];
    // Git treats any extension not starting with ASCII 'A'-'Z' as required.
    if (firstByte === undefined || firstByte < 0x41 || firstByte > 0x5a) return false;
    if (unsafeExtensions.has(decoder.decode(bytes.subarray(offset, offset + 4)))) return false;
    offset += 8 + view.getUint32(offset + 4);
  }
  return offset === bodyEnd;
}

function compareByteRange(
  left: Uint8Array,
  leftStart: number,
  leftEnd: number,
  right: Uint8Array,
  rightStart: number,
  rightEnd: number,
): number {
  const leftLen = leftEnd - leftStart;
  const rightLen = rightEnd - rightStart;
  const limit = leftLen < rightLen ? leftLen : rightLen;
  for (let index = 0; index < limit; index++) {
    const diff = left[leftStart + index]! - right[rightStart + index]!;
    if (diff !== 0) return diff;
  }
  return leftLen - rightLen;
}

// Git's core.ignorecase folds ASCII letters only.
function foldAsciiByte(byte: number): number {
  return byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
}

function startsWithByteRange(
  bytes: Uint8Array,
  start: number,
  end: number,
  prefix: Uint8Array,
  ignoreCase: boolean,
): boolean {
  if (end - start < prefix.length) return false;
  for (let index = 0; index < prefix.length; index++) {
    const byte = bytes[start + index]!;
    const expected = prefix[index]!;
    if (ignoreCase ? foldAsciiByte(byte) !== foldAsciiByte(expected) : byte !== expected) {
      return false;
    }
  }
  return true;
}
