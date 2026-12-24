// oxlint-disable effecttsgo/node-builtin-import -- Fixtures drive git directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { indexHasFlaggedEntries } from "./gitIndexStat.ts";

const git = (cwd: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  });

describe("indexHasFlaggedEntries", () => {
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

        assert.strictEqual(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)), false);

        git(repo, ["update-index", "--assume-unchanged", "a.txt"]);
        assert.strictEqual(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)), true);

        git(repo, ["update-index", "--no-assume-unchanged", "a.txt"]);
        assert.strictEqual(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)), false);

        git(repo, ["update-index", "--skip-worktree", "b.txt"]);
        assert.strictEqual(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)), true);

        git(repo, ["update-index", "--no-skip-worktree", "b.txt"]);
        assert.strictEqual(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)), false);

        // Unsupported v4 and split-index formats return null so callers fall back to Git.
        git(repo, ["update-index", "--index-version", "4"]);
        assert.isNull(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)));

        git(repo, ["update-index", "--index-version", "2"]);
        git(repo, ["update-index", "--split-index"]);
        assert.isNull(indexHasFlaggedEntries(NodeFS.readFileSync(indexPath)));
      }),
  );
});
