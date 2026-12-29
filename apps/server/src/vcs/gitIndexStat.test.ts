// oxlint-disable effecttsgo/node-builtin-import -- Fixtures drive git and cp directly and read raw stat data.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

// Coder: only the checkpoint scans, without the macOS checkout cache.
import { indexHasAdditionalEntries, inspectIndex } from "./gitIndexStat.ts";
const git = (cwd: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...env },
    encoding: "utf8",
  });

// A repository whose checkout in `source` was written by Git with its own index, then copied
// to `copy` the way a clone would: same contents and mtimes, new inodes and ctimes.
describe("inspectIndex", () => {
  it.effect(
    "detects clean, assume-unchanged, and skip-worktree entries and falls back on unsupported indexes",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-index-flags-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const repo = NodePath.join(root, "repo");
        NodeFS.mkdirSync(repo);
        git(repo, ["init", "-q"]);
        NodeFS.writeFileSync(NodePath.join(repo, "a.txt"), "alpha\n");
        NodeFS.writeFileSync(NodePath.join(repo, "b.txt"), "beta\n");
        git(repo, ["add", "."]);
        git(repo, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "init"]);
        const indexPath = NodePath.join(repo, ".git", "index");
        // Untracked-cache and fsmonitor extensions hold no entry flags, so the scan reads past them.
        git(repo, ["config", "core.untrackedCache", "true"]);
        git(repo, ["update-index", "--untracked-cache"]);
        git(repo, ["config", "core.fsmonitor", "printf tok1\\\\0"]);
        git(repo, ["update-index", "--fsmonitor"]);
        git(repo, ["status"]);
        const withCaches = NodeFS.readFileSync(indexPath);
        assert.isTrue(withCaches.includes("UNTR") && withCaches.includes("FSMN"));

        assert.strictEqual(inspectIndex(withCaches)?.flagged, false);

        git(repo, ["update-index", "--assume-unchanged", "a.txt"]);
        assert.strictEqual(inspectIndex(NodeFS.readFileSync(indexPath))?.flagged, true);

        git(repo, ["update-index", "--no-assume-unchanged", "a.txt"]);
        assert.strictEqual(inspectIndex(NodeFS.readFileSync(indexPath))?.flagged, false);

        git(repo, ["update-index", "--skip-worktree", "b.txt"]);
        assert.strictEqual(inspectIndex(NodeFS.readFileSync(indexPath))?.flagged, true);

        git(repo, ["update-index", "--no-skip-worktree", "b.txt"]);
        assert.strictEqual(inspectIndex(NodeFS.readFileSync(indexPath))?.flagged, false);

        // Unsupported v4 and split-index formats return null so callers fall back to Git.
        git(repo, ["update-index", "--index-version", "4"]);
        assert.isNull(inspectIndex(NodeFS.readFileSync(indexPath)));

        git(repo, ["update-index", "--index-version", "2"]);
        git(repo, ["update-index", "--split-index"]);
        assert.isNull(inspectIndex(NodeFS.readFileSync(indexPath)));
      }),
  );

  it.effect("falls back on unknown required extensions and scans unknown optional ones", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-index-req-"))),
        (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const repo = NodePath.join(root, "repo");
      NodeFS.mkdirSync(repo);
      git(repo, ["init", "-q"]);
      NodeFS.writeFileSync(NodePath.join(repo, "a.txt"), "alpha\n");
      git(repo, ["add", "."]);
      git(repo, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "init"]);
      const base = NodeFS.readFileSync(NodePath.join(repo, ".git", "index"));

      const appendExtension = (signature: string): Buffer => {
        const extension = Buffer.alloc(8);
        extension.write(signature, 0, 4, "ascii");
        const body = Buffer.concat([base.subarray(0, base.length - 20), extension]);
        return Buffer.concat([body, NodeCrypto.createHash("sha1").update(body).digest()]);
      };

      const withOptional = appendExtension("FOOO");
      assert.strictEqual(inspectIndex(withOptional)?.flagged, false);
      assert.strictEqual(indexHasAdditionalEntries(withOptional, base), false);

      const withRequired = appendExtension("test");
      assert.isNull(inspectIndex(withRequired));
      assert.isNull(indexHasAdditionalEntries(withRequired, base));
    }),
  );
});

describe("indexHasAdditionalEntries", () => {
  it.effect(
    "detects staged additions respecting prefix and ignorePaths, and falls back on unsupported indexes",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "git-index-extra-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const repo = NodePath.join(root, "repo");
        NodeFS.mkdirSync(NodePath.join(repo, "sub"), { recursive: true });
        git(repo, ["init", "-q"]);
        NodeFS.writeFileSync(NodePath.join(repo, "a.txt"), "alpha\n");
        git(repo, ["add", "."]);
        git(repo, ["-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "init"]);
        const indexPath = NodePath.join(repo, ".git", "index");
        const base = NodeFS.readFileSync(indexPath);

        assert.strictEqual(indexHasAdditionalEntries(base, base), false);
        assert.strictEqual(indexHasAdditionalEntries(base, null), true);

        NodeFS.writeFileSync(NodePath.join(repo, "a.txt"), "edited\n");
        git(repo, ["add", "a.txt"]);
        assert.strictEqual(indexHasAdditionalEntries(NodeFS.readFileSync(indexPath), base), false);

        NodeFS.writeFileSync(NodePath.join(repo, "sub", "b.txt"), "beta\n");
        git(repo, ["add", "sub/b.txt"]);
        const withSub = NodeFS.readFileSync(indexPath);
        assert.strictEqual(indexHasAdditionalEntries(withSub, base), true);
        assert.strictEqual(indexHasAdditionalEntries(withSub, base, { prefix: "other/" }), false);
        assert.strictEqual(indexHasAdditionalEntries(withSub, base, { prefix: "sub/" }), true);
        assert.strictEqual(
          indexHasAdditionalEntries(withSub, base, { prefix: "other/", ignoreCase: true }),
          false,
        );
        assert.strictEqual(
          indexHasAdditionalEntries(withSub, base, { prefix: "SUB/", ignoreCase: true }),
          true,
        );
        assert.strictEqual(
          indexHasAdditionalEntries(withSub, base, { ignorePaths: new Set(["sub/b.txt"]) }),
          false,
        );

        git(repo, ["update-index", "--index-version", "4"]);
        assert.isNull(indexHasAdditionalEntries(NodeFS.readFileSync(indexPath), base));
      }),
  );
});
