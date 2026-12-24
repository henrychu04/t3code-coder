import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentConnectionPresentation,
  EnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import {
  createEnvironmentPresentationAtoms,
  createEnvironmentSummaryAtoms,
} from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { providersByEnvironmentIgnoringCheckedAtAtom, serverEnvironment } from "./server";

export const environmentPresentations = createEnvironmentPresentationAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  // Coder: the config as is; with no host pressure (its widgets are not carried), there is no
  // per-second field to leave out, so no `environmentHostPressureAtom` either.
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export const mcpFailuresByEnvironmentAtom = Atom.make((get) => {
  const presentations = get(environmentPresentations.presentationsAtom);
  return [...get(providersByEnvironmentIgnoringCheckedAtAtom)].flatMap(
    ([environmentId, providers]) => {
      const environment = presentations.get(environmentId);
      if (environment?.connection.phase !== "connected") return [];
      const settings = environment.serverConfig?.settings;
      if (!settings) return [];
      const failures = providers.flatMap((provider) =>
        !provider.enabled
          ? []
          : (provider.mcpStartupFailures ?? [])
              .filter(({ name }) => !isAgentMcpServerOff(settings, name))
              .map((failure) => ({
                ...failure,
                instanceId: provider.instanceId,
                provider: provider.displayName ?? provider.driver,
              })),
      );
      if (!failures.length) return [];
      return [{ environmentId, label: environment.entry.target.label, failures }];
    },
  );
}).pipe(Atom.withLabel("web-mcp-startup-failures"));

export const hasMcpFailuresAtom = Atom.make((get) => get(mcpFailuresByEnvironmentAtom).length > 0);

export const environmentSummaries = createEnvironmentSummaryAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  presentationAtom: environmentPresentations.presentationAtom,
});

const EMPTY_ENVIRONMENT_PRESENTATION_ATOM = Atom.make<EnvironmentPresentation | null>(null).pipe(
  Atom.withLabel("web-environment-presentation:empty"),
);

/** The catalog has loaded without a usable connection to the environment (as `enabledEnvironmentIds` counts them). */
export const environmentUnreachableAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return false;
    const catalog = get(environmentCatalog.catalogValueAtom);
    if (!catalog.isReady) return false;
    // Coder: every workspace is a remote entry that is always enabled; there is no primary
    // environment to wait for, so only a missing entry is unreachable.
    return !catalog.entries.has(environmentId);
  }),
);

const EMPTY_ENVIRONMENT_CONNECTION_ATOM = Atom.make<EnvironmentConnectionPresentation | null>(
  null,
).pipe(Atom.withLabel("web-environment-connection:empty"));

export function useEnvironmentPresentation(environmentId: EnvironmentId | null) {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const presentation = useAtomValue(
    environmentId === null
      ? EMPTY_ENVIRONMENT_PRESENTATION_ATOM
      : environmentPresentations.presentationAtom(environmentId),
  );
  return {
    isReady: catalog.isReady,
    presentation,
  };
}

export function useEnvironmentConnection(environmentId: EnvironmentId | null) {
  const isReady = useAtomValue(environmentCatalog.catalogValueAtom, (catalog) => catalog.isReady);
  const connection = useAtomValue(
    environmentId === null
      ? EMPTY_ENVIRONMENT_CONNECTION_ATOM
      : environmentPresentations.connectionAtom(environmentId),
  );
  return { isReady, connection };
}
