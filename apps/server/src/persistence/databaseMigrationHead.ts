// oxlint-disable effecttsgo/node-builtin-import -- read synchronously at startup.
// Coder: only `missingDatabaseError`; the desktop's update preflight (`recordedMigrations` and
// `databaseMigrationHead`) is not carried.
import * as NodeFS from "node:fs";

import * as Migrator from "effect/sql/Migrator";

// Creating a new database can discard committed pages in a previous database's WAL.
export function missingDatabaseError(databasePath: string) {
  try {
    // SQLite keeps the WAL beside the link target, which realpath can no longer resolve.
    if (NodeFS.lstatSync(databasePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      return new Migrator.MigrationError({
        kind: "Failed",
        message: `The database link at ${databasePath} points to a missing file. Quit T3 Coder and preserve the -wal and -shm files beside the target. Restore the matching database or repair the link before restarting.`,
      });
    }
    const wal = NodeFS.statSync(`${databasePath}-wal`, { throwIfNoEntry: false });
    if (!wal || wal.size === 0) return;
  } catch {
    // If the WAL cannot be inspected, do not assume it is empty.
  }
  return new Migrator.MigrationError({
    kind: "Failed",
    message: `The database at ${databasePath} is missing. Its write-ahead log may contain committed changes. Quit T3 Coder and preserve the -wal and -shm files. Restore the matching database file or a complete backup before restarting.`,
  });
}
