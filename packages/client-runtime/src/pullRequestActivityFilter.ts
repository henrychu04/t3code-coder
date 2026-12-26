import type { PullRequestActor, PullRequestComment } from "@t3tools/contracts/pullRequest";
import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";

// Coder: the comment rules the web uses; upstream's `filterPullRequestActivity` is mobile-only.
interface ActivityFilter {
  readonly bots: boolean;
  readonly resolved: boolean;
}

function isBot(actor: PullRequestActor | null) {
  return actor?.isBot === true;
}

// GitLab records withdrawal as a separate event. Hiding it leaves the earlier approval visible.
export function isGitLabApprovalWithdrawal(
  comment: PullRequestComment,
  provider: SourceControlProviderKind | undefined,
) {
  return provider === "gitlab" && comment.kind === "review" && comment.reviewState === "DISMISSED";
}

export function matchesPullRequestCommentFilter(
  comment: PullRequestComment,
  filter: ActivityFilter,
  provider: SourceControlProviderKind | undefined,
) {
  if (isGitLabApprovalWithdrawal(comment, provider)) return true;
  const state = comment.reviewState?.trim().toUpperCase().replaceAll("-", "_");
  if (!filter.resolved && state === "DISMISSED") return false;
  return (
    filter.bots || !isBot(comment.author) || state === "APPROVED" || state === "CHANGES_REQUESTED"
  );
}
