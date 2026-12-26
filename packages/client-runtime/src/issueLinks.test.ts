import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { resolveIssueLinkTarget } from "./issueLinks.ts";

// Coder: upstream's GitHub cases on GitLab, the only registered host.

const project = (id: string, repository: string, origin?: string) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("env"),
    repositoryIdentity: {
      canonicalKey: `gitlab.com/${repository}`,
      provider: SourceControlProviderKind.make("gitlab"),
      displayName: repository,
      owner: repository.split("/")[0],
      name: repository.split("/")[1],
      ...(origin ? { origin: { canonicalKey: `gitlab.com/${origin}`, displayName: origin } } : {}),
    },
  }) as never;

describe("resolveIssueLinkTarget", () => {
  const projects = [project("p1", "acme/api"), project("p2", "acme/web")];

  it.each([
    {
      name: "reads an issue through the project bound to its repository",
      url: "https://gitlab.com/acme/web/-/issues/7",
      expected: { projectId: "p2", scope: "acme/web", key: "7" },
    },
    {
      name: "lends a project on the same host to a repository no project is bound to",
      url: "https://gitlab.com/other/repo/-/issues/9",
      expected: { projectId: "p1", scope: "other/repo", key: "9" },
    },
  ])("$name", ({ url, expected }) => {
    const target = resolveIssueLinkTarget({ url, projects });
    expect(target?.ref).toMatchObject({ tracker: "gitlab", host: "gitlab.com", ...expected });
  });

  it.each([
    "https://gitlab.com.evil.example/acme/web/-/issues/7",
    "https://gitlab.com/acme/web/-/merge_requests/7",
  ])("leaves %s an ordinary link", (url) => {
    expect(resolveIssueLinkTarget({ url, projects })).toBeNull();
  });
});

// Coder: no standalone (Linear) issue links; GitLab is the only issue tracker.
