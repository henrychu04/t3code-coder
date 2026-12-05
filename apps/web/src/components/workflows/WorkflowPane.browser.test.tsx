import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import WorkflowPane from "./WorkflowPane";

const environmentId = EnvironmentId.make("laptop");
const state = vi.hoisted(() => ({
  openThreadPage: null as unknown as (...input: ReadonlyArray<unknown>) => void,
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId | null) =>
    id === environmentId ? { environmentId, label: "Laptop" } : null) as never,
}));
// The thread itself is the chat's to render; these tests are about where the pane's button leads.
vi.mock("./WorkflowThreadPane", () => ({
  default: () => null,
  WorkflowThreadTabLabel: () => "Agent",
  useOpenThreadPage: () => state.openThreadPage,
}));

const pane = (env: string | undefined, electron = false) => (
  <WorkflowPane
    environmentId={environmentId}
    runId={null}
    state={{ pane: [{ thread: "thread-2", ...(env === undefined ? {} : { env }) }] }}
    onChange={vi.fn()}
    electron={electron}
  />
);

// Coder: no linked-thread reads (#39406 is cut), so upstream's linked-environment case is gone.
describe("WorkflowPane", () => {
  it("opens a thread on the run's own environment directly", async () => {
    state.openThreadPage = vi.fn();
    await using screen = await render(pane(undefined));

    await screen.getByRole("button", { name: "Open as a full thread" }).click();
    expect(state.openThreadPage).toHaveBeenCalledWith({ environmentId, threadId: "thread-2" });
  });

  it("offers no full thread on an environment this client cannot reach", async () => {
    state.openThreadPage = vi.fn();
    await using screen = await render(pane("build-box"));

    await expect.element(screen.getByRole("tab", { name: "Agent" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open as a full thread" }))
      .not.toBeInTheDocument();
  });

  it("keeps its header buttons clear of Windows window controls in Electron", async () => {
    state.linked = [];
    state.openThreadPage = vi.fn();
    document.documentElement.classList.add("wco");
    document.documentElement.style.setProperty("--workspace-native-controls-inset", "140px");
    try {
      await using screen = await render(pane(undefined, true));
      const tablist = screen.getByRole("tablist").element();
      const header = tablist.parentElement;
      expect(header).not.toBeNull();
      expect(header!.classList.contains("drag-region")).toBe(true);
      expect(tablist.classList.contains("[-webkit-app-region:no-drag]")).toBe(true);
      const close = screen.getByRole("button", { name: "Close the pane" }).element();
      expect(close.getBoundingClientRect().right).toBeLessThanOrEqual(
        header!.getBoundingClientRect().right - 140,
      );
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.removeProperty("--workspace-native-controls-inset");
    }
  });
});
