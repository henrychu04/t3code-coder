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

  // Coder: no Windows window-controls case (#44873); there is no Electron or `wco` variant.
});
