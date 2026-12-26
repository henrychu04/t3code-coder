import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { PullRequestFilesViewedRepository } from "../persistence/PullRequestFilesViewed.ts";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";
import { expect, it, vi } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { PullRequestCapabilities } from "@t3tools/contracts/pullRequest";

import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type { PullRequestProviderApi } from "@t3tools/source-control-core/server/PullRequestProvider";
import type { SourceControlProvider } from "@t3tools/source-control-core/server/SourceControlProvider";
import { PullRequestProviderRegistry, fromProviders } from "./PullRequestProviderRegistry.ts";
import * as PullRequestService from "./PullRequestService.ts";

const HOST_CAPABILITIES: PullRequestCapabilities = {
  diff: true,
  comment: true,
  actions: [
    "merge",
    "ready",
    "draft",
    "close",
    "reopen",
    "update-branch",
    "enable-auto-merge",
    "disable-auto-merge",
  ],
  mergeMethods: ["merge", "squash", "rebase"],
  updateMethods: ["rebase"],
  search: true,
  reactions: true,
  review: { inlineComment: true, reply: true, resolve: true, verdicts: ["comment", "approve"] },
  reviewers: { request: true, listCandidates: true },
  edit: { changeRequest: true, comment: true },
};

const project: OrchestrationProjectShell = {
  id: "project-1" as ProjectId,
  title: "GitLab project",
  workspaceRoot: "/workspace/project",
  repositoryIdentity: {
    canonicalKey: "gitlab.example.com/acme/project",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://gitlab.example.com/acme/project.git",
    },
    provider: SourceControlProviderKind.make("gitlab"),
    displayName: "acme/project",
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const runAction = vi.fn(() => Effect.void);

const provider: PullRequestProviderApi = {
  kind: SourceControlProviderKind.make("gitlab"),
  capabilities: HOST_CAPABILITIES,
  getViewer: () => Effect.succeed("coder-user"),
  getViewerPermissions: () =>
    Effect.succeed({
      actions: [],
      comment: false,
      resolve: false,
      verdicts: [],
      requestReviewers: false,
    }),
  listChangeRequests: () => Effect.succeed({ items: [], truncated: false, continues: true }),
  getChangeRequest: () =>
    Effect.succeed({
      number: 42,
      title: "Restore GitLab parity",
      url: "https://gitlab.example.com/acme/project/-/merge_requests/42",
      author: { login: "author", name: null, avatarUrl: null },
      headBranch: "feature/parity",
      baseBranch: "main",
      state: "open",
      isDraft: false,
      mergeability: "mergeable",
      additions: 4,
      deletions: 1,
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-02T00:00:00.000Z",
      reviewRequestLogins: [],
      labels: [],
      body: "Full feature set through Coder RPC.",
      changedFiles: 1,
      mergedAt: null,
      closedAt: null,
      reviewers: [],
      checks: [],
      mergeCapabilities: { merge: true, squash: true, rebase: true },
      viewerPermissions: {
        actions: [],
        comment: false,
        resolve: false,
        verdicts: [],
        requestReviewers: false,
      },
    }),
  getChangeRequestActivity: () =>
    Effect.succeed({
      comments: [],
      commentCount: 0,
      commentsTruncated: false,
      reviewThreads: [],
      commits: [],
    }),
  getDiff: () => Effect.succeed({ patch: "", truncated: false, nextCursor: null }),
  runAction,
  updateChangeRequest: () => Effect.void,
  comment: () => Effect.void,
  updateComment: () => Effect.void,
  submitReview: () => Effect.void,
  replyToThread: () => Effect.void,
  setThreadResolution: () => Effect.void,
  setReaction: () => Effect.void,
  listReviewerCandidates: () => Effect.succeed({ candidates: [], truncated: false }),
  setReviewerRequest: () => Effect.void,
};

const layerDependencies = Layer.mergeAll(
  Layer.succeed(PullRequestProviderRegistry, fromProviders([provider])),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.undefined,
    resolveHandle: () => Effect.die("Unexpected provider refinement"),
    // GitLab names no SSH-alias web host, as upstream's harness answers for most hosts.
    get: () => Effect.succeed({} as SourceControlProvider["Service"]),
  }),
  Layer.mock(ProjectService.ProjectService)({
    listShells: (options) =>
      Effect.succeed(
        options?.projectIds === undefined || options.projectIds.includes(project.id)
          ? [project]
          : [],
      ),
    getShell: (projectId) =>
      Effect.succeed(projectId === project.id ? Option.some(project) : Option.none()),
    topologyRevision: Effect.succeed(0),
  }),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
    resolve: () => Effect.succeed(null),
  }),
  Layer.mock(PullRequestFilesViewedRepository)({}),
  SourceControlRateLimit.layer,
  ServerSettings.layerTest(),
  NodeCrypto.layer,
);

const service = Layer.build(
  PullRequestService.layer.pipe(
    Layer.provide(
      Layer.succeed(PullRequestReadCache.PullRequestReadCache, {
        get: (_key, lookup) => lookup,
        invalidate: () => Effect.void,
      }),
    ),
    Layer.provide(layerDependencies),
  ),
).pipe(Effect.map(Context.get(PullRequestService.PullRequestService)));

it.effect("publishes a refresh revision after a provider turn", () =>
  Effect.gen(function* () {
    const pullRequests = yield* service;
    const nextRefresh = yield* Stream.runHead(pullRequests.subscribeRefreshes).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.yieldNow;

    yield* pullRequests.refreshAfterTurn(project.id);

    expect(Option.getOrThrow(yield* Fiber.join(nextRefresh))).toBeGreaterThan(0);
  }),
);

it.effect("keeps host and repository aligned through cached MR activity reads", () =>
  Effect.gen(function* () {
    const api = yield* service;
    const input = {
      projectId: project.id,
      host: "gitlab.example.com",
      repository: "acme/project",
      number: 42,
    };
    const first = yield* api.activity(input);
    const again = yield* api.activity(input);
    expect(first).toEqual(again);
    expect(first.comments).toEqual([]);
  }),
);
