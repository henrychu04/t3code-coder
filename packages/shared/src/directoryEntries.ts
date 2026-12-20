import type * as FileSystem from "effect/FileSystem";

// Coder: upstream's name sort and link-following type check serve only drivers that are not carried.
/** For callers that probe a child path themselves. A link may lead to a directory. */
export const directoryCandidateNames = (entries: ReadonlyArray<FileSystem.DirectoryEntry>) =>
  entries
    .filter(({ type }) => type === "Directory" || type === "SymbolicLink" || type === "Unknown")
    .map(({ name }) => name);
