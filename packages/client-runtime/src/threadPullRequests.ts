import type { PullRequestSummary, ThreadPullRequestLink } from "@t3tools/contracts";
import {
  makeThreadPullRequests,
  pullRequestListLines,
  type PullRequestListLine,
} from "@t3tools/source-control-core/shared/threadPullRequests";

import { sourceControlClients } from "./sourceControlClients.ts";

export {
  threadPullRequestSearchTerms,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
export {
  pullRequestListLines,
  type PullRequestListLine,
  type ThreadCurrentPullRequest,
  type ThreadPullRequestBadge,
  type ThreadPullRequestChain,
} from "@t3tools/source-control-core/shared/threadPullRequests";

export const {
  normalizeThreadPullRequestKey,
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestKeyOf,
  resolveThreadCurrentPullRequest,
  resolveThreadCurrentPullRequestLink,
  resolveThreadPullRequestChains,
  resolveThreadPullRequestBadge,
  threadPullRequestsOf,
  isThreadPullRequestDismissed,
  applyThreadPullRequestLinkUpdate,
} = makeThreadPullRequests(sourceControlClients);

export type PullRequestRankStatus = Pick<
  PullRequestSummary,
  "state" | "mergeability" | "reviewDecision" | "checksState" | "isDraft"
>;

export function pullRequestAuthorPriority(entry: PullRequestRankStatus) {
  if (entry.state !== "open") return 6;
  if (entry.mergeability === "conflicting") return 0;
  if (entry.reviewDecision === "changes-requested") return 1;
  if (entry.checksState === "failing") return 2;
  if (entry.isDraft) return 3;
  if (entry.checksState === "passing" && entry.reviewDecision === "approved") return 5;
  return 4;
}

export function pullRequestMergeReadinessTier(entry: PullRequestRankStatus) {
  if (entry.mergeability === "conflicting") return 4;
  if (entry.state !== "open") return 3;
  if (entry.isDraft) return 2;
  if (entry.checksState === "passing" && entry.reviewDecision === "approved") return 0;
  if (entry.checksState === "passing") return 1;
  return 2;
}

export const LINKED_PULL_REQUEST_SORTS = ["ready", "blocked", "updated", "number"] as const;
export type LinkedPullRequestSort = (typeof LINKED_PULL_REQUEST_SORTS)[number];

const UNSYNCED_PULL_REQUEST = { state: "open" } as const;

export function sortPullRequestListLines(
  lines: ReadonlyArray<PullRequestListLine>,
  sort: LinkedPullRequestSort,
  statusOf: (link: ThreadPullRequestLink) => PullRequestRankStatus | null = (link) => link.snapshot,
): ReadonlyArray<PullRequestListLine> {
  if (sort === "updated") return lines;
  const rankOf = ({ link }: PullRequestListLine) =>
    sort === "number"
      ? link.number
      : (sort === "blocked" ? pullRequestAuthorPriority : pullRequestMergeReadinessTier)(
          statusOf(link) ?? UNSYNCED_PULL_REQUEST,
        );
  const stacks: Array<Array<PullRequestListLine>> = [];
  for (const line of lines) {
    const stack = stacks[stacks.length - 1];
    if (stack?.[0]?.chainKey === line.chainKey) stack.push(line);
    else stacks.push([line]);
  }
  return stacks
    .map((stack, index) => ({
      stack,
      index,
      rank: Math.min(...stack.map(rankOf)),
      repository: sort === "number" ? `${stack[0]?.link.host}/${stack[0]?.link.repository}` : "",
    }))
    .sort(
      (left, right) =>
        (left.repository < right.repository ? -1 : left.repository > right.repository ? 1 : 0) ||
        left.rank - right.rank ||
        left.index - right.index,
    )
    .flatMap(({ stack }) => stack);
}

const MAX_INLINE_LINKED_PULL_REQUESTS = 3;
export const MAX_LINKED_PR_SUBTITLE_LENGTH = 44;

export type LinkedPullRequestMenuIcon =
  | "arrow.triangle.pull"
  | "arrow.triangle.merge"
  | "xmark.circle"
  | "pencil.circle";

export interface InlineLinkedPullRequestsPlan {
  readonly inline: ReadonlyArray<PullRequestListLine>;
  readonly openCount: number;
  readonly totalCount: number;
  readonly hasOverflow: boolean;
  readonly quickActionDuplicatesLinkedPr: boolean;
}

function isOpenThreadPullRequestLink(link: ThreadPullRequestLink): boolean {
  return link.snapshot === null || link.snapshot.state === "open";
}

export function openFirstPullRequestListLines(
  links: ReadonlyArray<ThreadPullRequestLink>,
): ReadonlyArray<PullRequestListLine> {
  const chains = resolveThreadPullRequestChains(links);
  const open = chains.filter((chain) => chain.layers.some(isOpenThreadPullRequestLink));
  const done = chains.filter((chain) => !chain.layers.some(isOpenThreadPullRequestLink));
  return [...pullRequestListLines(open), ...pullRequestListLines(done)];
}
