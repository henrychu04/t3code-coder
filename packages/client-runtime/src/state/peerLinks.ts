// Coder: upstream's thread handoff atoms and helpers only. The peer-link pairing atoms
// (`createPeerLinkEnvironmentAtoms`), link health, and link-through routes are cut: links are the
// gateway's workspace link rules, and linked threads are read through the gateway hub.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isMovedThreadId,
  linkOriginIsFenced,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  lazyScopedThreadKeySet,
  parseScopedThreadKey,
  scopeThreadRef,
} from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Moving threads to linked environments, as one environment's server does it. */
export function createThreadHandoffEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const sameThread = {
    mode: "singleFlight" as const,
    key: (target: {
      readonly environmentId: EnvironmentId;
      readonly input: { threadId: string };
    }) => JSON.stringify([target.environmentId, target.input.threadId]),
  };
  const adopt = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:thread-handoff:adopt",
    tag: WS_METHODS.threadHandoffAdopt,
    concurrency: sameThread,
  });
  return {
    adopt,
    options: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:thread-handoff:options",
      tag: WS_METHODS.threadHandoffOptions,
      // Each read asks every linked environment for a matching project.
      staleTimeMs: 15_000,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-handoff:start",
      tag: WS_METHODS.threadHandoffStart,
      concurrency: sameThread,
      // The user who moved the thread makes it theirs where it landed, when this client has
      // its own connection there. Otherwise the thread offers that itself once they open it.
      onSuccess: (_target, registry, moved) =>
        moved.state === "departed"
          ? adopt
              .run(registry, {
                environmentId: moved.environmentId,
                input: { threadId: moved.threadId },
              })
              .pipe(Effect.ignore)
          : Effect.void,
    }),
    cancel: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-handoff:cancel",
      tag: WS_METHODS.threadHandoffCancel,
      concurrency: sameThread,
    }),
  };
}

type ThreadHandoff = NonNullable<OrchestrationV2ThreadShell["handoff"]>;

/**
 * Whether a thread was moved here over a link below full access and nobody here has taken it
 * over yet: its agent may still change only what that link started.
 */
export const threadAwaitsAdoption = (thread: {
  readonly id: string;
  readonly linkOrigin?: OrchestrationV2ThreadShell["linkOrigin"] | null;
}): boolean =>
  isMovedThreadId(thread.id) && thread.linkOrigin != null && linkOriginIsFenced(thread.linkOrigin);

/**
 * Takes unsent drafts along when their thread moves to another machine. The thread continues
 * under a new key there and the copy left behind redirects to it, so a draft that stayed could
 * not be reached. Coder: a deployment cannot be switched off, so every machine is followed.
 */
export function subscribeMovedThreadDrafts(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  /** Keys of drafts holding something the user wrote. */
  readonly draftKeysAtom: Atom.Atom<ReadonlyArray<string>>;
  readonly threadRefsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly threadShellAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<Pick<EnvironmentThreadShell, "handoff"> | null>;
  /** Leaves both drafts alone when `to` already has one of its own. */
  readonly move: (from: ScopedThreadRef, to: ScopedThreadRef) => void;
}): () => void {
  const threadKeysAtom = Atom.map(input.threadRefsAtom, lazyScopedThreadKeySet);
  const movesAtom = Atom.make((get) => {
    const threadKeys = get(threadKeysAtom);
    const moves: Array<readonly [ScopedThreadRef, ScopedThreadRef]> = [];
    for (const key of get(input.draftKeysAtom)) {
      const ref = parseScopedThreadKey(key);
      if (!ref || !threadKeys.has(key)) continue;
      const handoff = get(input.threadShellAtom(ref))?.handoff;
      if (handoff?.state !== "departed") continue;
      moves.push([ref, scopeThreadRef(handoff.environmentId, handoff.threadId)]);
    }
    return moves;
  });
  return input.registry.subscribe(
    movesAtom,
    (moves) => {
      for (const [from, to] of moves) input.move(from, to);
    },
    { immediate: true },
  );
}

/** A thread can start a move unless one is waiting, under way or done. */
export const threadCanStartHandoff = (handoff: ThreadHandoff | null | undefined): boolean =>
  handoff == null || handoff.state === "failed";

export const threadCanChangeProject = (
  thread: Pick<EnvironmentThreadShell, "lineage" | "handoff">,
): boolean =>
  thread.lineage.sideChat !== true &&
  thread.lineage.relationshipToParent !== "subagent" &&
  threadCanStartHandoff(thread.handoff);

/**
 * The machine a move starts on before the user picks: `preferred` while it can take the thread,
 * else the only one that can. Several with no preference leave the choice blank.
 */
export const defaultHandoffTarget = <
  Option extends {
    readonly environmentId: EnvironmentId;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
  preferred: EnvironmentId | null | undefined,
): Option | undefined => {
  const movable = options.filter(
    (option) => option.reason === null || option.projectSelectionRequired,
  );
  return (
    movable.find((option) => option.environmentId === preferred) ??
    (movable.length === 1 ? movable[0] : undefined)
  );
};

/** The copy left behind takes no messages once the move is under way. */
export const threadHandoffClosesComposer = (
  handoff: ThreadHandoff | null | undefined,
): handoff is Extract<ThreadHandoff, { state: "departing" | "departed" }> =>
  handoff?.state === "departing" || handoff?.state === "departed";
