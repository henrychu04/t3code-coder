import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { MarkdownThreadLink } from "./MarkdownThreadLink";

type TestCatalogEntry = { readonly target: { readonly label: string } };
type TestCatalogState = {
  readonly isReady: boolean;
  readonly entries: ReadonlyMap<EnvironmentId, TestCatalogEntry>;
};

const makeCatalogEntries = (
  entries: ReadonlyArray<readonly [string, string]>,
): ReadonlyMap<EnvironmentId, TestCatalogEntry> =>
  new Map(entries.map(([id, label]) => [EnvironmentId.make(id), { target: { label } }]));

const state = vi.hoisted(() => ({
  reply: null as unknown,
  catalogAtom: null as Atom.Writable<TestCatalogState> | null,
  remote: null as unknown,
}));
vi.mock(import("../../state/threads"), async () => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const byEnvironment = new Map<string, Atom.Atom<unknown>>();
  return {
    environmentThreadShells: {
      quietThreadShellAtom: (ref: { environmentId: string }) => {
        let atom = byEnvironment.get(ref.environmentId);
        if (atom === undefined) {
          atom = EffectAtom.make(() => (ref.environmentId === "remote" ? state.remote : null));
          byEnvironment.set(ref.environmentId, atom);
        }
        return atom;
      },
    } as never,
  };
});
vi.mock(import("../../state/entities"), () => ({
  readThreadShell: ((ref: { environmentId: string } | null) =>
    ref?.environmentId === "remote" ? state.remote : null) as never,
  // oxlint-disable-next-line typescript/no-useless-default-assignment -- mirrors the real useThreadRefs(enabled = true), which callers may call with no argument
  useThreadRefs: (enabled = true) =>
    enabled
      ? [{ environmentId: EnvironmentId.make("remote"), threadId: ThreadId.make("older-thread") }]
      : [],
  useProject: (ref: { projectId: string } | null) =>
    ref?.projectId === "essay-project" ? ({ title: "Essays" } as never) : null,
}));
vi.mock(import("../../connection/catalog"), async (importOriginal) => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const actual = await importOriginal();
  const catalogAtom = EffectAtom.make<TestCatalogState>({ isReady: true, entries: new Map() }).pipe(
    EffectAtom.keepAlive,
  );
  state.catalogAtom = catalogAtom;
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: catalogAtom as never,
    },
  };
});
vi.mock(import("../../state/environments"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    // The click rule reads the client setting, whose module asks for these.
    useEnvironments: (() => []) as never,
    usePrimaryEnvironment: (() => null) as never,
  };
});
vi.mock(import("../ProjectFavicon"), () => ({
  ProjectFavicon: () => (
    <span role="img" aria-label="Essays project icon">
      P
    </span>
  ),
}));
vi.mock(import("../ThreadChipHoverCard"), () => ({ ThreadChipHoverCard: () => <span /> }));
vi.mock(import("../contextChipParts"), () => ({
  UnresolvedChip: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock(import("../../state/orchestration"), () => ({
  orchestrationEnvironment: { threadLinkMetadata: () => state.reply } as never,
}));

function setup() {
  const reply = Atom.make<
    AsyncResult.AsyncResult<Record<string, { title: string; projectId: ProjectId | null }>, string>
  >(AsyncResult.initial());
  const registry = AtomRegistry.make();
  state.reply = reply;
  registry.set(state.catalogAtom!, {
    isReady: true,
    entries: makeCatalogEntries([
      ["environment", "Here"],
      ["remote", "Remote"],
      ["saved-vm", "Saved VM"],
    ]),
  });

  state.remote = {
    environmentId: EnvironmentId.make("remote"),
    id: ThreadId.make("older-thread"),
    title: "Remote thread",
    projectId: ProjectId.make("essay-project"),
    lineage: {
      rootThreadId: ThreadId.make("older-thread"),
      parentThreadId: null,
      relationshipToParent: null,
    },
  };
  return { reply, registry };
}

it.each([{ legacy: false, encoded: false }])(
  "resolves an unloaded thread with its icon and the correct destination, %j",
  async ({ legacy, encoded }) => {
    const { reply, registry } = setup();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    const environmentId = EnvironmentId.make("environment");
    const threadId = ThreadId.make(encoded ? "older%2Dthread" : "older-thread");
    await using screen = await render(
      <RegistryContext value={registry}>
        <MarkdownThreadLink
          environmentId={environmentId}
          link={{ environmentId: legacy ? null : environmentId, threadId }}
          label={null}
        />
      </RegistryContext>,
    );
    await expect
      .element(screen.getByRole("link", { name: "Thread, Thread", exact: true }))
      .toBeVisible();
    await act(() => registry.set(reply, AsyncResult.failure(Cause.fail("offline"))));
    await expect
      .element(screen.getByRole("link", { name: "Thread, Thread", exact: true }))
      .toBeVisible();
    await act(() =>
      registry.set(
        reply,
        AsyncResult.success({
          [threadId]: { title: "Older essay", projectId: ProjectId.make("essay-project") },
          ...(encoded
            ? {
                "older-thread": {
                  title: "Decoded essay",
                  projectId: ProjectId.make("essay-project"),
                },
              }
            : {}),
        }),
      ),
    );
    const link = screen.getByRole("link", { name: "Thread, Older essay" });
    await expect.element(link).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Essays project icon" })).toBeVisible();
    await link.click();
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe(
        `/environment/${encodeURIComponent(threadId)}`,
      ),
    );
    if (encoded) {
      await act(() =>
        registry.set(
          reply,
          AsyncResult.success({
            "older-thread": { title: "Decoded essay", projectId: ProjectId.make("essay-project") },
          }),
        ),
      );
      const decoded = screen.getByRole("link", { name: "Thread, Decoded essay" });
      await expect.element(decoded).toBeVisible();
      await decoded.click();
      await vi.waitFor(() =>
        expect(screen.router?.state.location.pathname).toBe("/environment/older-thread"),
      );
    }
    await act(() => registry.set(reply, AsyncResult.success({})));
    if (legacy) {
      const remote = screen.getByRole("link", { name: "Thread, Remote thread" });
      await expect.element(remote).toBeVisible();
      await remote.click();
      await vi.waitFor(() =>
        expect(screen.router?.state.location.pathname).toBe("/remote/older-thread"),
      );
    } else {
      await expect
        .element(screen.getByText("Thread no longer available", { exact: true }))
        .toBeVisible();
    }
  },
);

it("becomes unreachable when its target environment is removed", async () => {
  const { registry } = setup();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const environmentId = EnvironmentId.make("environment");
  const link = {
    environmentId: EnvironmentId.make("saved-vm"),
    threadId: ThreadId.make("there"),
  };
  await using screen = await render(
    <RegistryContext value={registry}>
      <MarkdownThreadLink environmentId={environmentId} link={link} label={null} />
    </RegistryContext>,
  );

  // Saved in catalog (no peer links, metadata lookup still pending): stays a thread link.
  await expect.element(screen.getByRole("link", { name: "Thread, Thread" })).toBeVisible();

  // Removed from catalog: becomes unreachable and renders the unresolved chip.
  await act(() => {
    registry.set(state.catalogAtom!, {
      isReady: true,
      entries: makeCatalogEntries([
        ["environment", "Here"],
        ["remote", "Remote"],
      ]),
    });
  });
  await expect
    .element(screen.getByRole("link", { name: "Thread, Thread" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByText("Thread on another machine", { exact: true }))
    .toBeVisible();
});

// Coder: saved workspace links do not have a peer-reader fallback.
it("skips re-renders on unrelated environment changes", async () => {
  const { registry } = setup();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  let renders = 0;
  const environmentId = EnvironmentId.make("environment");
  const link = {
    environmentId: EnvironmentId.make("saved-vm"),
    threadId: ThreadId.make("there"),
  };
  await using screen = await render(
    <RegistryContext value={registry}>
      <Profiler
        id="markdown-thread-link"
        onRender={() => {
          renders += 1;
        }}
      >
        <MarkdownThreadLink environmentId={environmentId} link={link} label={null} />
      </Profiler>
    </RegistryContext>,
  );

  // Saved in catalog (no peer links, metadata lookup still pending): stays a thread link.
  await expect.element(screen.getByRole("link", { name: "Thread, Thread" })).toBeVisible();

  renders = 0;
  await act(() => {
    registry.set(state.catalogAtom!, {
      isReady: true,
      entries: makeCatalogEntries([
        ["environment", "Here"],
        ["remote", "Remote"],
        ["saved-vm", "Saved"],
        ["other", "Other"],
      ]),
    });
  });
  expect(renders).toBe(0);
});
