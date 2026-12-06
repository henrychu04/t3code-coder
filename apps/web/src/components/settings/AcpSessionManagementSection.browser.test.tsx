// Coder: only the native session list and import are carried, so the deletion, provider
// configuration, and logout cases are not.
import {
  AcpRegistryOperationError,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const commands = vi.hoisted(() => ({
  list: vi.fn(),
  import: vi.fn(),
}));
const grants = vi.hoisted(() => ({ scopes: new Set<string>() }));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: ((_id: unknown, scope: string) => grants.scopes.has(scope)) as never,
  readEnvironmentScope: ((_id: unknown, scope: string) => grants.scopes.has(scope)) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => {
  const { serverEnvironment } = await import("../../state/server");
  const byAtom = new Map<unknown, unknown>([
    [serverEnvironment.listAcpRegistrySessions, commands.list],
    [serverEnvironment.importAcpRegistrySession, commands.import],
  ]);
  return {
    ...(await original()),
    useAtomCommand: ((atom: unknown) => byAtom.get(atom)) as never,
  };
});
import { AcpSessionManagementSection } from "./AcpSessionManagementSection";

const environmentId = EnvironmentId.make("remote-device");
const instanceId = ProviderInstanceId.make("acpRegistry_antigravity");
const projectId = ProjectId.make("project-antigravity");
const session = {
  sessionId: "native-session-1",
  cwd: "/workspace/antigravity",
  additionalDirectories: [],
  title: "Native Antigravity session",
  updatedAt: "2026-08-23T00:00:00Z",
  importedThreadId: null,
} as const;
const provider = {
  instanceId,
  driver: ProviderDriverKind.make("acpRegistry"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated", canLogout: true },
  nativeSessions: { canList: true, canLoad: true, canResume: true, canDelete: true },
  configurableProviders: true,
  checkedAt: "2026-08-23T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
} satisfies ServerProvider;

const project = { id: projectId, title: "Antigravity", workspaceRoot: session.cwd };
const replacement = {
  id: ProjectId.make("replacement"),
  title: "Replacement",
  workspaceRoot: "/replacement",
};
type Projects = ComponentProps<typeof AcpSessionManagementSection>["projects"];

async function renderSection(readOnly = false) {
  const section = (projects: Projects = [project]) => (
    <AcpSessionManagementSection
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider}
      projects={projects}
      readOnly={readOnly}
    />
  );
  const screen = await render(section());
  const button = (label: string) => {
    const found = [...screen.container.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    );
    expect(found, `button ${label}`).toBeDefined();
    return found!;
  };
  return Object.assign(screen, {
    button,
    click: (label: string) => act(async () => button(label).click()),
    setProjects: (projects: Projects) => screen.rerender(section(projects)),
  });
}

function setup() {
  grants.scopes = new Set(["orchestration:read", "orchestration:operate", "providers:manage"]);
  commands.list.mockReset().mockResolvedValue({
    _tag: "Success",
    value: {
      sessions: [session],
      nextCursor: null,
      canLoad: true,
      canResume: true,
      canDelete: true,
    },
  });
  commands.import.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { threadId: ThreadId.make("thread-imported"), imported: true },
  });
}

it("does not import with provider management alone", async () => {
  setup();
  grants.scopes.delete("orchestration:operate");
  await using screen = await renderSection();
  await screen.click("List sessions");
  expect(screen.button("Import").disabled).toBe(true);
  await screen.click("Import");
  expect(commands.import).not.toHaveBeenCalled();
});

it("keeps Import retryable after a failed history copy", async () => {
  setup();
  commands.import.mockResolvedValueOnce(
    AsyncResult.fail(
      new AcpRegistryOperationError({
        reason: "session_import_failed",
        message: "Could not import the ACP session history.",
        threadId: ThreadId.make("thread-history-pending"),
      }),
    ),
  );
  await using screen = await renderSection();
  await screen.click("List sessions");
  await screen.click("Import");
  await expect.element(screen.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
});

// Coder: upstream asserts ownership through the Delete button, which is not carried; the
// Import button shows the same ownership.
it.each([
  {
    name: "a failed history copy",
    result: AsyncResult.fail(
      new AcpRegistryOperationError({
        reason: "session_import_failed",
        message: "Could not import the ACP session history.",
        threadId: ThreadId.make("thread-history-pending"),
      }),
    ),
    importLabel: "Import",
    importEnabled: true,
  },
  {
    name: "an import",
    result: AsyncResult.success({ threadId: ThreadId.make("thread-imported"), imported: true }),
    importLabel: "Imported",
    importEnabled: false,
  },
])(
  "keeps ownership from $name through a stale refresh",
  async ({ result, importLabel, importEnabled }) => {
    setup();
    await using screen = await renderSection();
    await screen.click("List sessions");
    let finishRefresh!: (value: unknown) => void;
    commands.list.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
    );
    await screen.click("Refresh");
    commands.import.mockResolvedValueOnce(result);
    await screen.click("Import");
    await act(async () =>
      finishRefresh({ _tag: "Success", value: { sessions: [session], nextCursor: null } }),
    );
    const importButton = screen.getByRole("button", { name: importLabel, exact: true });
    await expect.element(importButton).toBeInTheDocument();
    if (importEnabled) await expect.element(importButton).toBeEnabled();
    else await expect.element(importButton).toBeDisabled();

    await screen.click("Refresh");
    await expect.element(screen.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
  },
);

it("ignores a late listing after project replacement", async () => {
  setup();
  let finish!: (value: unknown) => void;
  commands.list.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await using screen = await renderSection();
  await screen.click("List sessions");
  await screen.setProjects([replacement]);
  await act(async () =>
    finish({ _tag: "Success", value: { sessions: [session], nextCursor: "old-page" } }),
  );
  await expect.element(screen.getByText(session.title)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "List sessions" })).toBeEnabled();
});
