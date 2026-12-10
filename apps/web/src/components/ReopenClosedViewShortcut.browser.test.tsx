import { EnvironmentId } from "@t3tools/contracts";
import type { ResolvedKeybindingsConfig, ScopedThreadRef } from "@t3tools/contracts";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult, type Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

// Coder: no browser preview or desktop menu, so neither is mocked.
const state = vi.hoisted(() => ({
  keybindings: [] as ResolvedKeybindingsConfig,
  params: {} as Record<string, string>,
  workspaceAvailable: true,
  navigate: vi.fn(),
  toast: vi.fn(),
  workflowIds: ["remote"],
  shellLive: true,
}));

vi.mock(import("./workflows/useWorkflowEnvironmentIds"), () => ({
  readWorkflowEnvironmentIds: () => state.workflowIds.map((id) => EnvironmentId.make(id)),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => state.keybindings) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
  useParams: (() => state.params) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../connection/catalog"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: Atom.make({
        isReady: true,
        entries: new Map([["remote", { target: { _tag: "DirectConnectionTarget" } }]]),
      }) as never,
    },
  };
});
vi.mock(import("../state/shell"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const live = Atom.make({ status: "live" });
  const connecting = Atom.make({ status: "connecting" });
  return {
    ...actual,
    environmentShell: {
      ...actual.environmentShell,
      stateValueAtom: (() => (state.shellLive ? live : connecting)) as never,
    },
  };
});
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const workflows = Atom.keepAlive(Atom.make<unknown>(null));
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowsLive: (() => workflows) as never,
    },
  };
});
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: (() => ({ projectId: "project-1", worktreePath: null })) as never,
  readProject: (() =>
    state.workspaceAvailable ? { workspaceRoot: "/work/project" } : null) as never,
}));
vi.mock(import("./ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast } };
});

import { useClosedViewStore } from "../closedViewStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { observeNavigationBlockers } from "../lib/navigationBlockers";
import {
  ISSUES_PANEL_REF,
  PULL_REQUESTS_PANEL_REF,
  selectThreadRightPanelState,
  useRightPanelStore,
  WORKFLOWS_PANEL_REF,
} from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { writePullRequestListPreferences } from "./pullRequest/pullRequestListPreferences";
import { ReopenClosedViewShortcut } from "./ReopenClosedViewShortcut";

const ref = { environmentId: "remote", threadId: "thread-1" } as ScopedThreadRef;
const workflowTab = {
  kind: "panel-tab",
  threadRef: WORKFLOWS_PANEL_REF,
  surface: {
    kind: "workflow-run",
    id: "workflow-run:remote:run-1",
    environmentId: "remote",
    runId: "run-1",
    title: "Quarterly report",
  },
} as const;
/** Sets what every environment's workflow run list currently reports. */
function setWorkflowRuns(result: readonly string[] | "pending" | "failed") {
  appAtomRegistry.set(
    // The mock serves one writable atom for every environment.
    serverEnvironment.workflowsLive({
      environmentId: EnvironmentId.make("remote"),
      input: {},
    }) as unknown as Atom.Writable<unknown>,
    result === "pending"
      ? AsyncResult.initial(true)
      : result === "failed"
        ? AsyncResult.failure(Cause.fail(new Error("offline")))
        : AsyncResult.success({
            runs: result.map((runId) => ({ runId })),
            workflows: [],
            questions: [],
          }),
  );
}

function setup() {
  vi.clearAllMocks();
  Object.assign(state, {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    params: {},
    workspaceAvailable: true,
    workflowIds: ["remote"],
    shellLive: true,
  });
  setWorkflowRuns(["run-1"]);
  state.navigate.mockResolvedValue(undefined);
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  useTerminalUiStateStore.setState({
    terminalUiStateByThreadKey: {},
    suppressedTerminalIdsByThreadKey: {},
  });
}

async function renderShortcut() {
  await using stack = new AsyncDisposableStack();
  stack.use(vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64"));
  stack.use(await render(<ReopenClosedViewShortcut />));
  const environment = stack.move();
  return {
    /** Attaches an element to the document until the test ends. */
    append(element: HTMLElement) {
      document.body.append(element);
      environment.defer(() => element.remove());
      return element;
    },
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

function press(target: Element = document.body) {
  const event = new KeyboardEvent("keydown", {
    key: "T",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe("root reopen shortcut", () => {
  // Coder: no browser surface, and the keyboard is the only reopen trigger.
  it.each(["files", "file"] as const)(
    "keeps a failed %s restore retryable without blocking older history",
    async (kind) => {
      setup();
      const store = useClosedViewStore.getState();
      const older = store.remember({
        kind: "panel-tab",
        threadRef: ref,
        surface: { kind: "diff", id: "diff" },
      });
      const failed = store.remember({
        kind: "panel-tab",
        threadRef: ref,
        surface:
          kind === "files"
            ? { kind: "files", id: "files" }
            : {
                kind: "file",
                id: "file:src/app.ts",
                relativePath: "src/app.ts",
                revealLine: null,
                revealRequestId: 0,
              },
      });
      state.workspaceAvailable = false;
      await using _view = await renderShortcut();
      await act(() => {
        press();
      });
      expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual([
        older,
        failed,
      ]);
      expect(state.navigate).not.toHaveBeenCalled();
      await act(() => {
        press();
      });
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).activeSurfaceId,
      ).toBe("diff");
      expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual([failed]);
      state.workspaceAvailable = true;
      await act(() => {
        press();
      });
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).activeSurfaceId,
      ).toBe(kind === "file" ? "file:src/app.ts" : "files");
      expect(useClosedViewStore.getState().entries).toEqual([]);
    },
  );
  it("includes the reopened issue selection in the /issues URL", async () => {
    setup();
    const issueSurface = {
      id: "issue:remote:project-1:github:github.com:pingdotgg/t3code:42" as const,
      kind: "issue" as const,
      environmentId: "remote",
      projectId: "project-1",
      tracker: "github",
      host: "github.com",
      scope: "pingdotgg/t3code",
      key: "42",
    };
    useClosedViewStore.getState().remember({
      kind: "panel-tab",
      threadRef: ISSUES_PANEL_REF,
      surface: issueSurface,
    });
    await using _view = await renderShortcut();

    await act(() => {
      press();
    });

    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/issues",
        search: expect.objectContaining({
          selectedEnvironmentId: "remote",
          selectedProjectId: "project-1",
          selectedHost: "github.com",
          tracker: "github",
          scope: "pingdotgg/t3code",
          key: "42",
        }),
      }),
    );
  });

  it("reopens a closed pull request tab from another route with saved list preferences and no foreign search params", async () => {
    setup();
    window.localStorage.removeItem("t3.pullRequests.preferences");
    using _cleanup = {
      [Symbol.dispose]: () => window.localStorage.removeItem("t3.pullRequests.preferences"),
    };
    writePullRequestListPreferences({ involvement: "reviewing", state: "merged" });
    useClosedViewStore.getState().remember({
      kind: "panel-tab",
      threadRef: PULL_REQUESTS_PANEL_REF,
      surface: {
        id: "pull-request:remote:project-1:github.com:pingdotgg/t3code#42",
        kind: "pull-request",
        environmentId: "remote",
        projectId: "project-1",
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 42,
      },
    });

    const history = createMemoryHistory({
      initialEntries: [
        "/issues?who=assigned&status=closed&q=login&host=linear.app&tracker=linear&scope=ENG&key=ENG-12",
      ],
    });
    const root = createRootRoute({
      component: () => (
        <>
          <ReopenClosedViewShortcut />
          <Outlet />
        </>
      ),
    });
    const router = createRouter({
      history,
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "issues" }),
        createRoute({ getParentRoute: () => root, path: "pull-requests" }),
      ]),
    });
    state.navigate.mockImplementation(router.navigate);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _view = await render(<RouterProvider router={router} />, { router: false });

    await act(() => {
      press();
    });

    expect(router.state.location.pathname).toBe("/pull-requests");
    expect(router.state.location.search).toEqual({
      involvement: "reviewing",
      state: "merged",
      repository: "pingdotgg/t3code",
      number: 42,
      selectedProjectId: "project-1",
      selectedHost: "github.com",
      selectedEnvironmentId: "remote",
    });
  });

  // Coder: no desktop browser page forwards address-bar focus (#22328).

  it("keeps a closed run when an unsaved draft blocks the reopen, then reopens it", async () => {
    setup();
    useClosedViewStore.getState().remember(workflowTab);

    const history = observeNavigationBlockers(
      createMemoryHistory({
        initialEntries: ["/workflows?env=local&definitions=true&file=draft.ts"],
      }),
    );
    const root = createRootRoute({
      component: () => (
        <>
          <ReopenClosedViewShortcut />
          <Outlet />
        </>
      ),
    });
    const router = createRouter({
      history,
      routeTree: root.addChildren([createRoute({ getParentRoute: () => root, path: "workflows" })]),
    });
    state.navigate.mockImplementation(router.navigate);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _view = await render(<RouterProvider router={router} />, { router: false });
    let block = true;
    using _blocker = {
      [Symbol.dispose]: history.block({
        blockerFn: async () => block,
        enableBeforeUnload: false,
      }),
    };

    await act(() => {
      press();
    });
    expect(router.state.location.search).toMatchObject({ file: "draft.ts" });
    expect(useClosedViewStore.getState().entries).toHaveLength(1);

    block = false;
    await act(() => {
      press();
    });
    expect(router.state.location.search).toEqual({ env: "remote", run: "run-1" });
    expect(useClosedViewStore.getState().entries).toEqual([]);
  });

  it("skips a closed run the environment no longer has for an older closed run", async () => {
    setup();
    const store = useClosedViewStore.getState();
    store.remember(workflowTab);
    const pruned = store.remember({
      ...workflowTab,
      surface: {
        ...workflowTab.surface,
        id: "workflow-run:remote:pruned-run",
        runId: "pruned-run",
        title: "Skipped report",
      },
    });
    await using _view = await renderShortcut();

    await act(() => {
      press();
    });

    expect(state.navigate).toHaveBeenCalledOnce();
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "/workflows", search: { env: "remote", run: "run-1" } }),
    );
    expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toContain(pruned);
  });

  it("keeps closed runs it could not check and restores an older tab instead", async () => {
    setup();
    setWorkflowRuns("failed");
    const store = useClosedViewStore.getState();
    store.remember({ kind: "panel-tab", threadRef: ref, surface: { kind: "diff", id: "diff" } });
    const run = store.remember(workflowTab);
    await using _view = await renderShortcut();

    await act(() => {
      press();
    });
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: "/$environmentId/$threadId" }),
    );
    expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual([run]);
    expect(state.toast).not.toHaveBeenCalled();

    state.navigate.mockClear();
    await act(() => {
      press();
    });
    expect(state.navigate).not.toHaveBeenCalled();
    expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual([run]);
    expect(state.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Could not reopen view" }),
    );
  });

  it("restores a newer tab without waiting for an older closed run's list", async () => {
    setup();
    setWorkflowRuns("pending");
    const store = useClosedViewStore.getState();
    const run = store.remember(workflowTab);
    store.remember({ kind: "panel-tab", threadRef: ref, surface: { kind: "diff", id: "diff" } });
    await using _view = await renderShortcut();

    await act(() => {
      press();
    });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).activeSurfaceId,
    ).toBe("diff");
    expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual([run]);
  });

  it("keeps a tab closed while a closed run's list loads", async () => {
    setup();
    setWorkflowRuns("pending");
    useRightPanelStore.getState().open(ref, "files");
    useClosedViewStore.getState().remember({
      ...workflowTab,
      surface: {
        ...workflowTab.surface,
        id: "workflow-run:remote:pruned-run",
        runId: "pruned-run",
      },
    });
    await using _view = await renderShortcut();

    await act(() => {
      press();
    });
    const files = await act(() => {
      useRightPanelStore.setState({ byThreadKey: {} });
      return useClosedViewStore.getState().remember({
        kind: "panel-tab",
        threadRef: ref,
        surface: { kind: "files", id: "files" },
      });
    });
    await act(() => setWorkflowRuns(["run-1"]));

    expect(state.navigate).not.toHaveBeenCalled();
    expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toContain(files);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).isOpen).toBe(
      false,
    );
  });

  it.each([
    { environmentId: "remote", status: "disabled" },
    { environmentId: "remote", status: "connecting" },
    { environmentId: "removed", status: "removed" },
  ])(
    "handles unavailable workflow history for a $status environment",
    async ({ environmentId, status }) => {
      setup();
      state.workflowIds = [];
      state.shellLive = status !== "connecting";
      const store = useClosedViewStore.getState();
      const older = store.remember({
        kind: "panel-tab",
        threadRef: ref,
        surface: { kind: "diff", id: "diff" },
      });
      const id = store.remember({
        ...workflowTab,
        surface: { ...workflowTab.surface, environmentId },
      });
      await using _view = await renderShortcut();

      await act(() => {
        press();
      });
      if (status === "connecting") {
        expect(state.navigate).not.toHaveBeenCalled();
      } else {
        expect(state.navigate).toHaveBeenLastCalledWith(
          expect.objectContaining({ to: "/$environmentId/$threadId" }),
        );
      }
      expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual(
        status === "connecting" ? [id, older] : status === "disabled" ? [id] : [],
      );
      if (status !== "removed") {
        state.workflowIds = ["remote"];
        state.shellLive = true;
        await act(() => {
          press();
        });
        expect(state.navigate).toHaveBeenLastCalledWith(
          expect.objectContaining({ to: "/workflows", search: { env: "remote", run: "run-1" } }),
        );
      }
    },
  );

  it("waits to reopen a closed tab while a confirmation dialog is open", async () => {
    setup();
    const id = useClosedViewStore.getState().remember({
      kind: "panel-tab",
      threadRef: ref,
      surface: { kind: "files", id: "files" },
    });
    await using view = await renderShortcut();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "alertdialog");
    const cancel = document.createElement("button");
    cancel.type = "button";
    dialog.append(cancel);
    view.append(dialog);
    cancel.focus();

    const event = await act(() => press(cancel));

    expect(event.defaultPrevented).toBe(true);
    expect(state.navigate).not.toHaveBeenCalled();
    expect(useClosedViewStore.getState().entries.map((entry) => entry.id)).toEqual([id]);
  });
});
