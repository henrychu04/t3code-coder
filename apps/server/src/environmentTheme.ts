// oxlint-disable effecttsgo/node-builtin-import -- the guarded file read needs open
// flags (O_NOFOLLOW, O_NONBLOCK) the FileSystem service does not expose.
/** Coder: see "Workspace themes" in docs/internals/coder-only.md.
 * Workspace-published palettes, delivered as decoded metadata through helper stdio.
 * The filename is a stable ID, so selected themes follow subsequent recolors.
 * Invalid or inaccessible files are skipped without exposing paths or contents.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  EnvironmentTheme,
  EnvironmentThemeFile,
  EnvironmentThemeId,
  environmentThemeFileHasColors,
  THEME_CSS_MAX_LENGTH,
} from "@t3tools/contracts/server";
import { UNPUBLISHABLE_THEME_IDS } from "@t3tools/shared/themePalettes";
import { readConfigMetadata } from "./project/configMetadata.ts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import { watchDirectoryPath } from "./watchDirectoryReplacements.ts";

const decodeEnvironmentThemeFileJsonExit = Schema.decodeUnknownExit(
  Schema.fromJsonString(EnvironmentThemeFile),
);
const isEnvironmentThemeId = Schema.is(EnvironmentThemeId);

const THEME_FILE_SUFFIX = ".json";

const MAX_THEME_FILES = 32;
/**
 * Shared with publishing so it cannot accept files the watcher skips. Fits the longest CSS in any
 * JSON encoding, at up to 6 bytes per character for a `\uXXXX` escape, plus the colors.
 */
export const MAX_THEME_FILE_BYTES = 6 * THEME_CSS_MAX_LENGTH + 16 * 1024;
// Clients cache every published theme in localStorage, which holds about 5 MB per origin.
const MAX_THEME_TOTAL_BYTES = 2 * 1024 * 1024;

/** A theme's background is `<id>.<extension>` beside `<id>.json`; earlier extensions win. */
const THEME_BACKGROUND_EXTENSIONS = ["webp", "png", "jpg", "jpeg"] as const;
const MAX_THEME_BACKGROUND_BYTES = 16 * 1024 * 1024;

interface PublishedThemes {
  readonly seq: number;
  readonly themes: ReadonlyArray<EnvironmentTheme>;
}

export class EnvironmentThemeService extends Context.Service<
  EnvironmentThemeService,
  {
    readonly current: Effect.Effect<ReadonlyArray<EnvironmentTheme>>;

    /** Subscribes before reading to retain changes during connection. */
    readonly streamChanges: Stream.Stream<ReadonlyArray<EnvironmentTheme>>;
  }
>()("t3/environmentTheme/EnvironmentThemeService") {}

/** Fixed metadata files must be bounded, regular UTF-8 files, never symlinks. */
export const readThemeFileGuarded = readConfigMetadata;

/**
 * The background image published beside `themeId`, if any. Symlinks and oversized files are
 * skipped. `entries` lets a directory scan skip lookups for names it did not list.
 */
export function findThemeBackground(
  themesDir: string,
  themeId: string,
  entries?: ReadonlySet<string>,
): { readonly path: string; readonly revision: string } | null {
  for (const extension of THEME_BACKGROUND_EXTENSIONS) {
    const name = `${themeId}.${extension}`;
    if (entries !== undefined && !entries.has(name)) continue;
    // Native separators: the asset route refuses a path that differs from its canonical form.
    const filePath = NodePath.join(themesDir, name);
    let info: NodeFS.BigIntStats;
    try {
      info = NodeFS.lstatSync(filePath, { bigint: true });
    } catch {
      continue;
    }
    if (!info.isFile() || info.size > MAX_THEME_BACKGROUND_BYTES) continue;
    return {
      path: filePath,
      revision: [info.ino, info.size, info.mtimeNs].map((part) => part.toString(36)).join("-"),
    };
  }
  return null;
}

export const readPublishedThemes = Effect.fn(function* (
  themesDir: string,
  /** Runs when the directory or a file it listed is gone, as when an ancestor moves mid-read. */
  onPathMissing: Effect.Effect<void> = Effect.void,
) {
  const fs = yield* FileSystem.FileSystem;
  // Coder: a missing directory still reports itself, so the replacement watcher looks again.
  let directoryMissing = false;
  const expectedDirectory = yield* Effect.sync(() => {
    try {
      if (!NodeFS.lstatSync(themesDir).isDirectory()) return null;
      const expected = NodePath.join(
        NodeFS.realpathSync(NodePath.dirname(themesDir)),
        NodePath.basename(themesDir),
      );
      return NodeFS.realpathSync(themesDir) === expected ? expected : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") directoryMissing = true;
      return null;
    }
  });
  if (expectedDirectory === null) {
    if (directoryMissing) yield* onPathMissing;
    return [];
  }
  const entries = yield* Effect.catch(fs.readDirectory(themesDir), (error) =>
    Effect.as(error.reason._tag === "NotFound" ? onPathMissing : Effect.void, []),
  );

  const themes: Array<EnvironmentTheme> = [];
  const entryNames = new Set(entries);
  let examined = 0;
  let totalBytes = 0;
  // Coder: the guarded reader returns null for any failure, so a listed file that is gone when
  // read is told apart by checking for it, as upstream's reader reports it (#41325).
  let listedFileMissing = false;
  for (const entry of entries.toSorted()) {
    if (!entry.endsWith(THEME_FILE_SUFFIX)) continue;
    const id = entry.slice(0, -THEME_FILE_SUFFIX.length);
    // Reserved ids shadow built-ins or capture clients that never chose them.
    if (!isEnvironmentThemeId(id) || UNPUBLISHABLE_THEME_IDS.has(id)) continue;

    // Cap examined files, not accepted themes, to bound work on malformed directories.
    examined += 1;
    if (examined > MAX_THEME_FILES) {
      yield* Effect.logWarning(
        "A workspace theme was skipped because it is invalid or exceeds a limit.",
      );
      break;
    }

    const filePath = `${themesDir}/${entry}`;
    const raw = readThemeFileGuarded(filePath, MAX_THEME_FILE_BYTES, expectedDirectory);
    if (raw === null) {
      if (!NodeFS.existsSync(filePath)) listedFileMissing = true;
      yield* Effect.logWarning(
        "A workspace theme was skipped because it is invalid or exceeds a limit.",
      );
      continue;
    }
    if (raw.trim().length === 0) continue;

    const decoded = decodeEnvironmentThemeFileJsonExit(raw);
    if (decoded._tag === "Failure") {
      yield* Effect.logWarning(
        "A workspace theme was skipped because it is invalid or exceeds a limit.",
      );
      continue;
    }
    const file = decoded.value;
    if (!environmentThemeFileHasColors(file)) {
      yield* Effect.logWarning(
        "A workspace theme was skipped because it is invalid or exceeds a limit.",
      );
      continue;
    }

    totalBytes += Buffer.byteLength(raw);
    if (totalBytes > MAX_THEME_TOTAL_BYTES) {
      yield* Effect.logWarning(
        "A workspace theme was skipped because it is invalid or exceeds a limit.",
      );
      break;
    }

    const background = findThemeBackground(themesDir, id, entryNames);
    themes.push({ id, ...file, ...(background ? { background: background.revision } : {}) });
  }
  if (listedFileMissing) yield* onPathMissing;
  return themes;
});

const make = Effect.gen(function* () {
  const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  // Sequence numbers let subscribers drop queued events older than their initial snapshot.
  const changes = yield* PubSub.sliding<PublishedThemes>(1);
  const published = yield* Ref.make<PublishedThemes>({ seq: 0, themes: [] });
  const pathMissing = yield* Ref.make(false);
  // Serialize read/compare/publish so slow older reads cannot publish with newer sequence numbers.
  const refreshSemaphore = yield* Semaphore.make(1);
  const watcherScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(watcherScope, Exit.void));

  const readThemes = readPublishedThemes(environmentThemesDir, Ref.set(pathMissing, true)).pipe(
    Effect.provideService(FileSystem.FileSystem, fs),
  );
  const commitThemes = Effect.fn("EnvironmentThemeService.commitThemes")(function* (
    themes: ReadonlyArray<EnvironmentTheme>,
  ) {
    // Compare the whole value so new fields cannot silently miss republishes.
    const [changed, next] = yield* Ref.modify(
      published,
      (previous): readonly [readonly [boolean, PublishedThemes], PublishedThemes] => {
        if (Equal.equals(previous.themes, themes)) return [[false, previous], previous];
        const updated: PublishedThemes = { seq: previous.seq + 1, themes };
        return [[true, updated], updated];
      },
    );
    if (changed) yield* PubSub.publish(changes, next).pipe(Effect.asVoid);
    return next;
  });
  const refreshUnlocked = Effect.flatMap(readThemes, commitThemes);
  const refresh = refreshSemaphore.withPermits(1)(refreshUnlocked);

  yield* fs.makeDirectory(environmentThemesDir, { recursive: true }).pipe(Effect.ignoreCause());

  const watchable = yield* Effect.sync(() => {
    try {
      return (
        NodeFS.lstatSync(environmentThemesDir).isDirectory() &&
        !NodeFS.lstatSync(environmentThemesDir).isSymbolicLink()
      );
    } catch {
      return false;
    }
  });

  const watchDirectory = (directory: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const markReady = () => Deferred.doneUnsafe(ready, Exit.void);
        const events = fs.watch(directory, { onReady: markReady }).pipe(
          Stream.as(undefined),
          Stream.catchIf(
            (error) => error.reason._tag === "NotFound",
            () => Stream.empty,
          ),
          Stream.ignoreCause({ log: true }),
          Stream.ensuring(Effect.sync(markReady)),
        );
        return Stream.merge(events, Stream.fromEffect(Deferred.await(ready)));
      }),
    );

  // Coder: a symlinked theme directory is not watched (see "Workspace themes").
  const watchEvents = watchable
    ? watchDirectoryPath(
        environmentThemesDir,
        watchDirectory(environmentThemesDir),
        Ref.getAndSet(pathMissing, false),
      ).pipe(
        // A save emits several events, and fs.watch can fire before content is flushed.
        Stream.debounce(Duration.millis(100)),
      )
    : Stream.empty;

  yield* refresh;
  yield* Stream.runForEach(watchEvents, () => refresh.pipe(Effect.ignoreCause())).pipe(
    Effect.ignoreCause(),
    Effect.forkIn(watcherScope),
    Effect.asVoid,
  );

  return {
    current: Effect.map(refresh, (state) => state.themes),
    get streamChanges() {
      return Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          const snapshot = yield* refresh;
          return Stream.concat(
            Stream.make(snapshot.themes),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter((update) => update.seq > snapshot.seq),
              Stream.map((update) => update.themes),
            ),
          );
        }),
      );
    },
  } satisfies EnvironmentThemeService["Service"];
});

export const layer = Layer.effect(EnvironmentThemeService, make);
