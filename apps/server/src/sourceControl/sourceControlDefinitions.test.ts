import { expect, it } from "@effect/vitest";

import {
  BUILT_IN_SOURCE_CONTROL_DRIVER_LIST,
  changeRequestsClosedBy,
  sourceControlDefinitions,
} from "./sourceControlDefinitions.ts";

it("runs a driver for every host the server and clients read, in their order", () => {
  expect(BUILT_IN_SOURCE_CONTROL_DRIVER_LIST.map((driver) => driver.definition)).toEqual(
    sourceControlDefinitions.definitions,
  );
});

it.each([
  "C:/repos/project",
  "C:\\repos\\project",
  "/srv/git/repo.git",
  "./team:group/repo",
  "file:///srv/git/repo.git",
  "hg::team/repo",
  "codecommit::us-east-1://repo",
])("finds no host in %s, which git does not read as SSH", (remoteUrl) => {
  expect(sourceControlDefinitions.recognizeRemote(remoteUrl)).toBeNull();
});

// Coder: only GitLab's definition is registered, so other hosts' issue URLs are not read.
it.each([
  [
    "https://gitlab.acme.test/group/sub/web/-/issues/7",
    "gitlab",
    "gitlab.acme.test",
    "group/sub/web",
    "7",
  ],
  ["https://gitlab.com/acme/web/-/issues/incident/12", "gitlab", "gitlab.com", "acme/web", "12"],
] as const)("reads %s as an issue on its host", (url, kind, host, scope, key) => {
  const parsed = sourceControlDefinitions.parseIssueUrl(url);
  expect(parsed?.definition.kind).toBe(kind);
  expect(parsed?.link).toEqual({ host, scope, key });
});

it.each([
  "https://github.com/acme/web/pull/42",
  "https://example.test/acme/web/issues/42",
  "https://github.com/acme/web/issues/0",
  "https://gitlab.com/groups/acme/-/work_items/12",
])("does not read %s as an issue", (url) => {
  expect(sourceControlDefinitions.parseIssueUrl(url)).toBeNull();
});

// Coder: the registry holds only GitLab, so upstream's gh, cafe, and az cases run as glab.
it.each([
  ["glab mr merge 19 --squash", [19]],
  ['glab mr merge "19" --squash', [19]],
  ['/bin/zsh -lc "glab mr merge 19"', [19]],
  ['/bin/zsh -lc "glab mr merge 19" > "merge.log"', [19]],
  [`/bin/zsh -lc 'glab mr merge 19' > 'merge.log'`, [19]],
  ['glab mr merge 19 --squash --squash-message "Release 20"', [19]],
  [`/bin/zsh -lc "glab mr merge 19 --squash-message 'Release 20'"`, [19]],
  ["glab mr merge 19 --message 'see https://gitlab.com/o/r/-/merge_requests/20'", [19]],
  ["glab mr merge 19 --message https://gitlab.com/o/r/-/merge_requests/20", [19]],
  ["glab mr merge 19 # then 20", [19]],
  ["glab mr merge --squash --sha 3b2f958 #19", [19]],
  ["glab mr merge --squash --squash-message=2026 42", [42]],
  ['glab mr merge --squash --squash-message="2026" 42', [42]],
  ["glab mr merge --message=https://gitlab.com/o/r/-/merge_requests/20 19", [19]],
  ["glab mr close https://gitlab.com/o/r/-/merge_requests/19 && glab mr merge 20", [19, 20]],
  ["glab mr merge https://gitlab.com/o/r/-/merge_requests/7", [7]],
  ["sleep 30; glab mr merge 26271", [26271]],
  ["glab mr merge --squash", "any"],
  ["gh pr merge 19", "any"],
  ["glab mr merge 19 && glab mr merge --auto-merge", "any"],
] as const)("%s closes %j", (command, expected) => {
  const closed = changeRequestsClosedBy(command);
  expect(closed === "any" ? closed : [...closed]).toEqual(expected);
});
