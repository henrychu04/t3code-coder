import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";

// Coder: GitLab is the only host definition, so the case uses a GitLab project in place of
// upstream's Azure DevOps and GitHub aliases, whose definitions are not carried.
describe("pullRequestSyncKey", () => {
  const reference = { projectId: ProjectId.make("project"), repository: "group/web", number: 7 };
  it("keys a complete reference without requiring a checkout", () => {
    expect(
      pullRequestSyncKey({ ...reference, host: "GitLab.com", repository: "Group/Web" }),
    ).toEqual({ host: "gitlab.com", repository: "group/web", number: 7 });
    expect(pullRequestSyncKey(reference)).toBeNull();
  });
});
