import { SourceControlProviderKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";

import {
  findExistingAddProject,
  getCloneDestinationPath,
  getCloneDirectoryLeafName,
  getCloneDirectoryName,
  getCloneDirectoryPath,
  getAddProjectInitialQuery,
  getDefaultCloneUrl,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  githubIncompleteOwnerRepositoryMessage,
  normalizePastedCloneUrl,
  resolveAddProjectEnvironment,
  sortAddProjectProviderSources,
} from "./projects.ts";
import type { EnvironmentProject } from "../state/models.ts";
import { isFilesystemBrowseQuery } from "../state/projects.ts";

describe("add project shared logic", () => {
  it("starts the Add Project picker on a browsable path for a relative base directory", () => {
    expect(isFilesystemBrowseQuery(getAddProjectInitialQuery("Desktop/dev"))).toBe(true);
    expect(getAddProjectInitialQuery("Desktop/dev")).toBe("~/Desktop/dev/");
    expect(getAddProjectInitialQuery("/srv/code")).toBe("/srv/code/");
    expect(getAddProjectInitialQuery("~")).toBe("~/");
    expect(getAddProjectInitialQuery("./work")).toBe("./work/");
    expect(getAddProjectInitialQuery("C:\\dev")).toBe("C:\\dev\\");
  });

  // Coder: GitLab, the registry's only host, is the default host, so it is offered until it is
  // turned off; upstream offers only GitHub (#34978).
  it("offers only GitLab until it is turned off", () => {
    const ready = () => ({ ready: true, hint: null });
    expect(sortAddProjectProviderSources(ready, {})).toEqual(["gitlab"]);
    expect(sortAddProjectProviderSources(ready, { gitlab: false, github: true })).toEqual([]);
  });

  it("asks for a repository name when GitHub input is only an owner path", () => {
    const github = SourceControlProviderKind.make("github");
    expect(githubIncompleteOwnerRepositoryMessage(github, "pingdotgg/")).toBe(
      "Enter the full owner/repository name.",
    );
    expect(githubIncompleteOwnerRepositoryMessage(github, "  pingdotgg//  ")).toBe(
      "Enter the full owner/repository name.",
    );
    expect(githubIncompleteOwnerRepositoryMessage(github, "mona-cat_octo/")).toBe(
      "Enter the full owner/repository name.",
    );

    for (const input of [
      "pingdotgg/t3code",
      "mona-cat_octo/repo",
      "pingdotgg",
      "https://github.com/pingdotgg/t3code.git",
      "git@github.com:pingdotgg/t3code.git",
    ]) {
      expect(githubIncompleteOwnerRepositoryMessage(github, input)).toBeNull();
    }
    expect(
      githubIncompleteOwnerRepositoryMessage(SourceControlProviderKind.make("gitlab"), "group/"),
    ).toBeNull();
    expect(githubIncompleteOwnerRepositoryMessage("url", "owner/")).toBeNull();
    expect(
      githubIncompleteOwnerRepositoryMessage(SourceControlProviderKind.make("forgejo"), "owner/"),
    ).toBeNull();
  });

  // Coder: shorthand goes to the first host, GitLab, over its default SSH transport.
  it("routes owner/repository shorthand to the default host", () => {
    expect(normalizePastedCloneUrl("imputnet/helium")).toBe("git@gitlab.com:imputnet/helium.git");
    expect(normalizePastedCloneUrl("  pingdotgg/t3code  ")).toBe(
      "git@gitlab.com:pingdotgg/t3code.git",
    );
  });

  it("keeps explicit clone URLs and local paths unchanged", () => {
    expect(normalizePastedCloneUrl("https://gitlab.com/group/project.git")).toBe(
      "https://gitlab.com/group/project.git",
    );
    expect(normalizePastedCloneUrl("git@github.com:owner/repo.git")).toBe(
      "git@github.com:owner/repo.git",
    );
    expect(normalizePastedCloneUrl("group/subgroup/project")).toBe("group/subgroup/project");
    expect(normalizePastedCloneUrl("/srv/git/repo.git")).toBe("/srv/git/repo.git");
    for (const gitlabProject of [
      "https://gitlab.com/acme/tools/src/branch/worker.git",
      "https://scm.example.test/acme/tools/src/branch/worker.git",
      "https://scm.example.test/acme/tools/src/branch/worker",
      // Coder: with GitLab the only registered host, `/-/` always ends a project path, so
      // upstream's Forgejo-or-GitLab ambiguity case does not apply.
      "https://forgejo.example.test/a/b/src/branch/mount/team/repo.git",
    ]) {
      expect(normalizePastedCloneUrl(gitlabProject)).toBe(gitlabProject);
    }
  });

  it("clones the repository when given a page URL copied from the browser", () => {
    // Coder: only GitLab's page routes are registered, so upstream's GitHub, GitCafe, and
    // Bitbucket page cases are not carried.
    for (const [pageUrl, pageRoute, repository] of [
      ["https://gitlab.com/gitlab-org/gitlab-runner/-/tree/main", "/-/", "gitlab-runner"],
      ["https://gitlab.example.test/g/p/-/blob/main/src/branch/x", "/-/", "p"],
      ["https://code.company.test/g/p/-/tree/main", "/-/", "p"],
    ] as const) {
      const cloneUrl = normalizePastedCloneUrl(pageUrl);
      expect(cloneUrl).not.toContain(pageRoute);
      expect(getCloneDirectoryName(cloneUrl)).toBe(repository);
    }
  });

  // Coder: GitLab, the only shipped host, clones over SSH; an unshipped host reads as generic.
  it("uses each host's default clone transport", () => {
    expect(
      getDefaultCloneUrl({
        provider: SourceControlProviderKind.make("gitlab"),
        url: "https://gitlab.com/group/project",
        sshUrl: "git@gitlab.com:group/project.git",
      }),
    ).toBe("git@gitlab.com:group/project.git");
    expect(
      getDefaultCloneUrl({
        provider: SourceControlProviderKind.make("github"),
        url: "https://github.com/imputnet/helium",
        sshUrl: "git@github.com:imputnet/helium.git",
      }),
    ).toBe("git@github.com:imputnet/helium.git");
  });

  it("derives the clone folder name from any pasted clone URL", () => {
    expect(getCloneDirectoryName("https://github.com/owner/repo.git")).toBe("repo");
    expect(getCloneDirectoryName("https://github.com/owner/repo")).toBe("repo");
    expect(getCloneDirectoryName("https://github.com/owner/repo/")).toBe("repo");
    expect(getCloneDirectoryName("git@github.com:owner/repo.git")).toBe("repo");
    expect(getCloneDirectoryName("ssh://git@github.com:22/owner/repo.git")).toBe("repo");
    expect(getCloneDirectoryName("https://user@bitbucket.org/owner/repo.git")).toBe("repo");
    expect(getCloneDirectoryName("https://dev.azure.com/org/project/_git/repo")).toBe("repo");
    expect(getCloneDirectoryName("https://github.com/owner/repo.git?ref=main#readme")).toBe("repo");
    expect(getCloneDirectoryName("/srv/git/repo.git")).toBe("repo");
    expect(getCloneDirectoryName("C:\\src\\repo.git")).toBe("repo");
    expect(getCloneDirectoryName("git@github.com:repo.git")).toBe("repo");
    expect(getCloneDirectoryName("git@forge.example:team/spec#2026.git")).toBe("spec#2026");
    expect(getCloneDirectoryName("forge.example:team#1/spec.git")).toBe("spec");
    expect(getCloneDirectoryName("ssh://git@forge.example/team#1/spec#2026.git")).toBe("spec#2026");
    expect(
      getCloneDirectoryName("ssh://git@forge.example:2222/team#1/spec#2026.git?ref=main"),
    ).toBe("spec#2026");
    expect(getCloneDirectoryName("ssh://git@forge.example/repos#2026/..")).toBe("");
    expect(getCloneDirectoryName("ssh://git@forge.example/repos#2026/...git")).toBe("");
    expect(getCloneDirectoryPath("ssh://git@forge.example/repos#2026/..", true)).toBe("");
    expect(getCloneDirectoryName("  https://github.com/owner/repo.git  ")).toBe("repo");
    expect(getCloneDirectoryName("/srv/git/firmware#2.git")).toBe("firmware#2");
    expect(getCloneDirectoryName("~/git/what?.git")).toBe("what?");
    expect(getCloneDirectoryName("../firmware#2.git")).toBe("firmware#2");
    expect(getCloneDirectoryName("C:\\src\\firmware#2.git")).toBe("firmware#2");
    expect(getCloneDirectoryName("github.com:owner/repo.git?ref=main")).toBe("repo");
  });

  it("keeps the clone folder for a file URL at the filesystem root", () => {
    expect(getCloneDirectoryName("file:///repo.git")).toBe("repo");
    expect(getCloneDirectoryName("https://github.com")).toBe("");
  });

  it("lays clone folders out like ghq only when asked, and only when the URL is safe", () => {
    expect(getCloneDirectoryPath("git@github.com:owner/repo.git", false)).toBe("repo");
    expect(getCloneDirectoryPath("git@github.com:owner/repo.git", true)).toBe(
      "github.com/owner/repo",
    );
    expect(getCloneDirectoryPath("ssh://git@gitlab.com:2222/group/sub/repo.git", true)).toBe(
      "gitlab.com/group/sub/repo",
    );
    expect(getCloneDirectoryPath("https://github.com/owner/../../repo", true)).toBe("repo");
    expect(getCloneDirectoryPath("/srv/git/repo.git", true)).toBe("repo");
    expect(
      getCloneDirectoryPath(
        "git@ssh.dev.azure.com:v3/org/Project/My%20Repo",
        false,
        "Project/My Repo",
      ),
    ).toBe("My Repo");
    expect(
      getCloneDirectoryLeafName(
        "git@ssh.dev.azure.com:v3/org/Project/My%20Repo",
        true,
        "Project/My Repo",
      ),
    ).toBe("My%20Repo");
    expect(
      getCloneDestinationPath(
        "C:\\Users\\me\\ghq",
        getCloneDirectoryPath("git@github.com:owner/repo.git", true),
      ),
    ).toBe("C:\\Users\\me\\ghq\\github.com\\owner\\repo");
  });

  it("keeps a literal ? in an SCP parent folder when naming the clone folder", () => {
    for (const url of [
      "git@forge.example:team?lab/repo.git",
      "forge.example:team?lab/repo.git",
      "DOMAIN\\user@forge.example:team?lab/repo.git",
      "git@forge.example:team?region=us/repo.git",
      "git@forge.example:team?region=us/repo.git?ref=feature/main",
      "git@forge.example:group/team?region=us/repo",
      "git@forge.example:org/team?region=us/repo?ref=feature/main",
    ]) {
      expect(getCloneDirectoryPath(url, false)).toBe("repo");
      expect(getCloneDirectoryPath(url, true)).toBe("repo");
    }
    for (const [url, path] of [
      ["git@forge.example:team/what?.git", "forge.example/team/what"],
      ["git@forge.example:team/what?.git/", "forge.example/team/what"],
      ["forge.example:team/repo.git?ref=feature/main", "forge.example/team/repo"],
      ["forge.example:team/repo.git?ref=feature/topic.git", "forge.example/team/repo"],
      ["forge.example:team/repo.git?custom=feature/topic.git", "forge.example/team/repo"],
      ["forge.example:team/repo?ref=feature/topic.git", "forge.example/team/repo"],
      ["forge.example:team/repo?ref=feature/main", "forge.example/team/repo"],
      ["forge.example:team/repo/?custom=feature/main", "forge.example/team/repo"],
      ["forge.example:team/repo.git/?view=feature/topic.git", "forge.example/team/repo"],
    ] as const) {
      expect(getCloneDirectoryPath(url, false)).toBe(path.split("/").at(-1));
      expect(getCloneDirectoryPath(url, true)).toBe(path);
    }
  });

  it("keeps a numeric repository name that sits on a path", () => {
    expect(getCloneDirectoryName("https://github.com/acme/123.git")).toBe("123");
    expect(getCloneDirectoryName("https://github.com/acme/123")).toBe("123");
    expect(getCloneDirectoryName("git@github.com:acme/123.git")).toBe("123");
  });

  it("finds existing projects by normalized path in the target environment", () => {
    const env = EnvironmentId.make("env");
    const other = EnvironmentId.make("other");
    const projects: EnvironmentProject[] = [
      {
        environmentId: other,
        id: ProjectId.make("same-path-other-env"),
        title: "Other",
        workspaceRoot: "/repo",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
      },
      {
        environmentId: env,
        id: ProjectId.make("project"),
        title: "Repo",
        workspaceRoot: "/repo/",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
      },
    ];

    expect(findExistingAddProject({ projects, environmentId: env, path: "/repo" })?.id).toBe(
      "project",
    );
  });
});

describe("new project publish targets", () => {
  const readyHost = (kind: string, account: string | null) => ({
    kind: SourceControlProviderKind.make(kind),
    label: kind,
    status: "available" as const,
    installHint: "",
    version: Option.none(),
    detail: Option.none(),
    auth: {
      status: "authenticated" as const,
      account: Option.fromNullOr(account),
      host: Option.none(),
      detail: Option.none(),
    },
  });

  // Coder: GitLab is the only shipped host.
  it("offers GitLab when it is ready, and keeps the pick", () => {
    const targets = getNewProjectPublishTargets(
      {
        versionControlSystems: [],
        sourceControlProviders: [
          readyHost("gitlab", "group"),
          readyHost("github", null),
          readyHost("azure-devops", "me"),
        ],
      },
      {},
    );
    expect(targets.map((target) => target.definition.kind)).toEqual(["gitlab"]);
    expect(getNewProjectPublishTarget(targets, null)?.definition.kind).toBe("gitlab");
    expect(
      getNewProjectPublishTarget(targets, SourceControlProviderKind.make("gitlab"))?.owner,
    ).toBe("group");
  });
});

describe("resolveAddProjectEnvironment", () => {
  it("does not redirect an explicit unavailable environment to another environment", () => {
    const offline = {
      environmentId: EnvironmentId.make("environment-a"),
      connectionState: "offline" as const,
    };
    const connected = {
      environmentId: EnvironmentId.make("environment-b"),
      connectionState: "connected" as const,
    };
    expect(resolveAddProjectEnvironment([offline, connected], offline.environmentId)).toBeNull();
    expect(resolveAddProjectEnvironment([offline, connected], null)).toBe(connected);
  });
});
