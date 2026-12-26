// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PullRequestMarkdown, PullRequestMarkdownContext } from "./PullRequestMarkdown";
import {
  PULL_REQUESTS_PANEL_REF,
  pullRequestSurface,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../../rightPanelStore";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("../../state/entities", async (original) => {
  const projects = [
    {
      id: "project",
      environmentId: "workspace",
      repositoryIdentity: {
        provider: "gitlab",
        displayName: "group/project",
        canonicalKey: "gitlab.example/group/project",
        locator: { source: "git-remote", remoteUrl: "https://gitlab.example/group/project.git" },
      },
    },
  ];
  // The link handler reads projects at click time, as upstream.
  return {
    ...(await original<typeof import("../../state/entities")>()),
    useProjects: () => projects,
    readProjects: () => projects,
  };
});
// The link handler reads the server configs from the atom registry when clicked.
vi.mock("../../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original<typeof import("../../state/server")>()),
    environmentServerConfigsAtom: Atom.make(
      new Map([["workspace", { environment: { capabilities: { pullRequests: true } } }]]),
    ),
  };
});
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  navigate.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});
it("opens a recognized MR in the page panel and updates its URL selection", async () => {
  await act(() =>
    root.render(
      <PullRequestMarkdownContext
        value={{
          extensions: {
            mediaPage: {
              provider: "gitlab",
              url: "https://gitlab.example/group/project/-/merge_requests/42",
            },
          },
          lineBreaks: false,
          repository: null,
          threadRef: null,
        }}
      >
        <PullRequestMarkdown
          environmentId={EnvironmentId.make("workspace")}
          cwd="/project"
          text="[Next MR](https://gitlab.example/group/project/-/merge_requests/42)"
        />
      </PullRequestMarkdownContext>,
    ),
  );
  // Upstream's anchor: a plain click opens the panel, a modifier click leaves it to the browser.
  const link = [...container.querySelectorAll("a")].find((entry) =>
    entry.textContent?.includes("Next MR"),
  );
  expect(link?.getAttribute("href")).toBe(
    "https://gitlab.example/group/project/-/merge_requests/42",
  );
  expect(link?.target).toBe("_blank");
  await act(() => link!.click());
  expect(
    selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      PULL_REQUESTS_PANEL_REF,
    ),
  ).toEqual(
    pullRequestSurface({
      environmentId: "workspace",
      projectId: "project",
      host: "gitlab.example",
      repository: "group/project",
      number: 42,
      url: "https://gitlab.example/group/project/-/merge_requests/42",
    }),
  );
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ to: "/pull-requests", replace: true }),
  );
});
it("plays videos from their host and links other attachments, as on main", async () => {
  await act(() =>
    root.render(
      <PullRequestMarkdownContext
        value={{
          extensions: {
            mediaPage: {
              provider: "gitlab",
              url: "https://gitlab.example/group/project/-/merge_requests/42",
            },
          },
          lineBreaks: false,
          repository: null,
          threadRef: null,
        }}
      >
        <PullRequestMarkdown
          environmentId={EnvironmentId.make("workspace")}
          cwd="/project"
          text={
            "https://example.com/demo.mp4\n\n/uploads/abc/file.zip\n\n![image](https://example.com/picture.png)"
          }
        />
      </PullRequestMarkdownContext>,
    ),
  );
  expect(container.querySelector("video")?.getAttribute("src")).toBe(
    "https://example.com/demo.mp4",
  );
  const attachment = container.querySelector<HTMLAnchorElement>(
    'a[href="https://gitlab.example/group/project/uploads/abc/file.zip"]',
  );
  expect(attachment?.textContent).toContain("Open attachment on gitlab.example");
  expect(attachment?.target).toBe("_blank");
  expect(attachment?.rel).toContain("noopener");
  expect(container.querySelector("iframe")).toBeNull();
});
