/**
 * Translatable copies of the English labels in `@t3tools/contracts` helpers. Same ids, same
 * English; apps call these instead of the contracts helpers so the text follows the UI language.
 */
import {
  CHECKPOINT_TOO_LARGE_NOTICE,
  RUN_STOPPED_BY_PROVIDER_REASON,
  RUN_STOPPED_BY_USER_REASON,
} from "@t3tools/contracts/orchestrationV2";
import type { ProjectCloneSnapshot, ProjectCloneStage } from "@t3tools/contracts/projectClone";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderRuntimeModeLimit } from "@t3tools/contracts/server";
import {
  type WorktreeSetupStageId,
  worktreeSetupStageLabel as contractsWorktreeSetupStageLabel,
} from "@t3tools/contracts/worktreeSetup";
import type { IdleCompactionMode } from "@t3tools/contracts/settings";
import { mSource, msg, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

// Contracts decides each stage's English label; this table only makes that text translatable.
const WORKTREE_SETUP_STAGE_LABELS: Readonly<Record<string, string>> = {
  "Check project and base branch": msg("Check project and base branch"),
  "Fetch base branch": msg("Fetch base branch"),
  "Check out files": msg("Check out files"),
  "Init submodules": msg("Init submodules"),
  "Run setup script": msg("Run setup script"),
  "Start agent": msg("Start agent"),
};

/** @public */
export function worktreeSetupStageLabel(id: WorktreeSetupStageId, resolve: M = mSource): string {
  const english = contractsWorktreeSetupStageLabel(id);
  return resolve(WORKTREE_SETUP_STAGE_LABELS[english] ?? english);
}

// Other stop reasons are an agent's own words and show as written.
const RUN_STOP_REASON_LABELS: Readonly<Record<string, string>> = {
  [RUN_STOPPED_BY_USER_REASON]: msg("Stopped by user"),
  [RUN_STOPPED_BY_PROVIDER_REASON]: msg("Stopped by the provider"),
};

export function runStopReasonLabel(reason: string, resolve: M = mSource): string {
  const label = RUN_STOP_REASON_LABELS[reason];
  return label === undefined ? reason : resolve(label);
}

/** Other notices are the server's or an agent's own words and show as written. */
export function systemNoticeLabel(message: string, resolve: M = mSource): string {
  return message === CHECKPOINT_TOO_LARGE_NOTICE
    ? resolve(
        msg(
          "Checkpoint skipped: over 256 MB of new data in a project folder. Its changes in this turn can't be shown as a diff, and a rewind may not restore it. To save checkpoints again, add large build or cache folders to .gitignore.",
        ),
      )
    : message;
}

const PROJECT_CLONE_STAGE_LABELS: Record<ProjectCloneStage, string | Msg> = {
  connecting: msg({ context: "git clone stage" })`Connecting`,
  counting: msg("Counting objects"),
  receiving: msg("Receiving objects"),
  resolving: msg("Resolving deltas"),
  checkout: msg("Checking out files"),
};

/** @public */
export function projectCloneStageLabel(stage: ProjectCloneStage, resolve: M = mSource): string {
  return resolve(PROJECT_CLONE_STAGE_LABELS[stage]);
}

/** @public */
export function projectCloneProgressSummary(
  snapshot: Pick<ProjectCloneSnapshot, "stage" | "percent" | "detail" | "stalled">,
  resolve: M = mSource,
): string {
  const parts = [projectCloneStageLabel(snapshot.stage, resolve)];
  if (snapshot.percent !== null) parts.push(`${snapshot.percent}%`);
  // The detail carries git's last transfer speed, which a stall makes a lie.
  if (snapshot.stalled) parts.push(resolve(msg({ context: "git clone progress" })`Stalled`));
  else if (snapshot.detail) parts.push(snapshot.detail);
  return parts.join(" · ");
}

// Coder: no managed policy (#27197), so no managed updates, runtime-mode ceiling, or capability
// denial labels.

/** Why a provider cannot run `mode` in the current folder, or undefined when it can. */
export function providerRuntimeModeLimitMessage(
  limits: ReadonlyArray<ProviderRuntimeModeLimit> | undefined,
  mode: RuntimeMode,
  resolve: M = mSource,
): string | undefined {
  const limit = limits?.find((candidate) => candidate.mode === mode);
  if (limit === undefined) return undefined;
  // Only Claude's auto mode reports limits today.
  switch (limit.reason) {
    case "managed-settings":
      return resolve(msg("Your organization's Claude settings turn auto mode off."));
    case "user-settings":
      return resolve(msg("Your Claude settings turn auto mode off."));
    case "project-settings":
      return resolve(msg("This project's Claude settings turn auto mode off."));
    case "settings":
      return resolve(msg("Claude's settings turn auto mode off."));
  }
}

// Coder: no OpenCode.
export const backgroundCompactionDescription = msg`Prepare context while the agent works with ${{ providers: "Codex, Claude, Pi" }}. In Codex tests, pauses fell from 7–8 seconds to about 20 ms. Codex requires remote compaction v2 and applies changes on the next turn.`;

const IDLE_COMPACTION_MODE_LABELS: Record<IdleCompactionMode | "default", string | Msg> = {
  default: msg("Use default"),
  onReturn: msg("When you return"),
  beforeCacheExpires: msg("Before the cache expires (beta)"),
  off: msg({ context: "idle compaction mode" })`Never`,
};

/** @public Labels for `IDLE_COMPACTION_MODES` values, plus the per-instance "default". */
export function idleCompactionModeLabel(
  mode: IdleCompactionMode | "default",
  resolve: M = mSource,
): string {
  return resolve(IDLE_COMPACTION_MODE_LABELS[mode]);
}

// Coder: no browser cookie import, so no browser import failure messages.

// The server's source-control discovery hints, in the same English; commands and URLs stay as is.
// Coder: only Git, Jujutsu, and GitLab, the hosts the fork carries.
const INSTALL_HINTS = [
  msg`Install Git from ${{ url: "https://git-scm.com/downloads" }} or with your package manager.`,
  msg`Install Jujutsu with ${{ command: "`brew install jj`" }} or from ${{ url: "https://github.com/jj-vcs/jj" }}.`,
  msg`Install the GitLab command-line tool (${{ cli: "`glab`" }}) from ${{ url: "https://gitlab.com/gitlab-org/cli" }} or your package manager (for example ${{ command: "`brew install glab`" }}).`,
];

/** @public A source-control `installHint`, translated when it is one of the server's fixed hints. */
export function sourceControlInstallHintText(hint: string, resolve: M = mSource): string {
  const known = INSTALL_HINTS.find((entry) => mSource(entry) === hint);
  return known === undefined ? hint : resolve(known);
}
