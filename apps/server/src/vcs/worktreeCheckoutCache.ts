// Coder: upstream's file without the fast worktree checkout cache (#32927); only the hook runner,
// which worktrees prepared ahead use (#66141).
import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "./GitVcsDriver.ts";

/** Runs the hook as `git worktree add` would. Needs Git 2.36. */
export const runPostCheckoutHook = Effect.fn("runPostCheckoutHook")(function* (
  execute: GitVcsDriver.GitVcsDriver["Service"]["execute"],
  input: { readonly cwd: string; readonly worktreePath: string; readonly commit: string },
) {
  const nullOid = "0".repeat(input.commit.length);
  const hook = yield* execute({
    operation: "GitVcsDriver.createWorktree.postCheckout",
    cwd: input.worktreePath,
    args: ["hook", "run", "--ignore-missing", "post-checkout", "--", nullOid, input.commit, "1"],
    env: { LANGUAGE: "C" },
    allowNonZeroExit: true,
    // Hooks may print without bound.
    appendTruncationMarker: true,
    timeoutMs: null,
  });
  if (hook.exitCode === 0) return;
  return yield* new GitCommandError({
    operation: "GitVcsDriver.createWorktree",
    command: "git worktree add",
    cwd: input.cwd,
    detail: "git worktree add failed: the post-checkout hook failed",
    exitCode: hook.exitCode,
    stderrLength: hook.stderr.length,
  });
});
