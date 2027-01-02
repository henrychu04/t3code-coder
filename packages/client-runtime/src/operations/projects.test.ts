import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";

import {
  findExistingAddProject,
  getCloneDestinationPath,
  getCloneDirectoryLeafName,
  getCloneDirectoryName,
  getCloneDirectoryPath,
  getNewProjectPublishTarget,
  getNewProjectPublishTargets,
  normalizePastedCloneUrl,
  projectSubdirectory,
  resolveAddProjectPath,
} from "./projects.ts";
import type { EnvironmentProject } from "../state/models.ts";

describe("add project shared logic", () => {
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
      "https://gitlab.com/groups/gitlab-org/-/epics/7023",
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

  it("clones the repository when given a git clone command", () => {
    const url = "https://github.com/octocat/Hello-World.git";
    const azureSsh = "contoso@vs-ssh.visualstudio.com:v3/contoso/project/repo";
    expect(normalizePastedCloneUrl(`git clone ${url}`)).toBe(url);
    expect(normalizePastedCloneUrl(`git clone ${azureSsh}`)).toBe(azureSsh);
    expect(normalizePastedCloneUrl(`gh repo clone ${url}`)).toBe(url);
    expect(normalizePastedCloneUrl(`git clone '${url}'`)).toBe(url);
    // Coder: GitHub shorthand must not send the user to a GitLab repository.
    for (const unchanged of [
      `git clone --depth 1 ${url}`,
      `git clone "${url}" "my folder"`,
      `gh repo clone ${url} folder`,
      "git clone demo.git",
      "gh repo clone octocat/Hello-World",
      "gh repo clone my_org/repo",
      "git clone --upload-pack=user@host:path",
    ]) {
      expect(normalizePastedCloneUrl(unchanged)).toBe(unchanged);
    }
  });

  it("clones the repository when given a clone command with a git:// address", () => {
    const url = "git://git.kernel.org/pub/scm/git/git.git";
    expect(normalizePastedCloneUrl(`git clone ${url}`)).toBe(url);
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
    for (const [pageUrl, repositoryUrl] of [
      ["https://gitlab.com/gitlab-org/cli#installation", "https://gitlab.com/gitlab-org/cli"],
      [
        "https://gitlab.example.test:8443/group/sub/repo/?ref_type=heads#usage",
        "https://gitlab.example.test:8443/group/sub/repo",
      ],
      ["https://git.example.test/group/repo#usage", "https://git.example.test/group/repo#usage"],
    ] as const) {
      expect.soft(normalizePastedCloneUrl(pageUrl)).toBe(repositoryUrl);
    }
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

  it("ignores a stray space after a typed path but not one inside its last folder name", () => {
    const resolve = (rawPath: string) => resolveAddProjectPath({ rawPath, platform: "Linux" });
    expect(resolve("/srv/demo ")).toEqual({ ok: true, path: "/srv/demo" });
    expect(resolve("/srv/demo/ ")).toEqual({ ok: true, path: "/srv/demo" });
    expect(resolve("/srv/demo / ").ok).toBe(false);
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

  // Git for Windows reports its top-level with forward slashes, whatever the project path uses.
  it.each([
    ["C:/Users/dev/monorepo", "C:\\Users\\dev\\monorepo\\apps\\web", "apps/web"],
    ["c:/users/DEV/Monorepo", "C:\\Users\\dev\\monorepo\\Apps\\WebApp", "Apps/WebApp"],
    ["//SERVER/Share/Monorepo", "\\\\server\\share\\monorepo\\Apps\\Web", "Apps/Web"],
    ["//SERVER/Share/Monorepo", "//server/share/monorepo/Apps/Web", "Apps/Web"],
    ["/home/dev/monorepo", "/home/dev/monorepo/apps/web", "apps/web"],
    ["C:/Users/dev/monorepo", "C:\\Users\\dev\\monorepo", ""],
    ["C:/Users/dev/monorepo", "C:\\Users\\dev\\monorepo-other\\apps", ""],
    ["/home/dev/monorepo", "/home/dev/Monorepo/apps/web", ""],
  ])("projectSubdirectory(%j, %j) is %j", (repositoryRoot, workspaceRoot, expected) => {
    expect(projectSubdirectory(repositoryRoot, workspaceRoot)).toBe(expected);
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
