import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useRef, useState } from "react";
import { T, useMessages } from "gt-react";

import {
  useEnvironments,
  useProviderUpdateCandidates,
  useUncheckedProviders,
} from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  getProviderUpdateRunToastView,
  uncheckedProvidersNote,
  updateProvidersOn,
} from "@t3tools/client-runtime/provider-update-all";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

/**
 * Coder: there is no `quiet` option and no returned runs, which only upstream's "Update
 * everything" flow reads.
 */
export function useProviderUpdates() {
  const m = useMessages();
  const { environments } = useEnvironments();
  const manageableIds = useEnvironmentsWithScope(environments, AuthProvidersManageScope);
  const candidatesByEnvironment = useProviderUpdateCandidates();
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const machines = environments.flatMap((environment) => {
    if (
      environment.connection.phase !== "connected" ||
      !manageableIds.has(environment.environmentId)
    ) {
      return [];
    }
    const candidates = candidatesByEnvironment.get(environment.environmentId) ?? [];
    return candidates.length > 0
      ? [{ environmentId: environment.environmentId, label: environment.label, candidates }]
      : [];
  });

  const updateAll = async () => {
    const runs = await updateProvidersOn(machines, updateProvider);
    const view = getProviderUpdateRunToastView(runs, m);
    if (view) {
      toastManager.add(
        stackedThreadToast({
          ...view,
          description: <span className="whitespace-pre-line">{view.description}</span>,
          data: { copyText: view.description },
        }),
      );
    }
  };

  return { machines, updateAll };
}

/** Names the machines whose provider versions could not be checked, or null. */
export function useUncheckedProvidersNote() {
  const m = useMessages();
  const { environments } = useEnvironments();
  const manageableIds = useEnvironmentsWithScope(environments, AuthProvidersManageScope);
  const uncheckedByEnvironment = useUncheckedProviders();
  return uncheckedProvidersNote(
    environments.flatMap(({ environmentId, label, connection }) =>
      connection.phase === "connected" && manageableIds.has(environmentId)
        ? [{ label, names: uncheckedByEnvironment.get(environmentId) ?? "" }]
        : [],
    ),
    m,
  );
}

export function UncheckedProvidersNote() {
  const note = useUncheckedProvidersNote();
  return note === null ? null : <span className="wrap-anywhere">{note}</span>;
}

export function ProviderUpdatesAction() {
  const { machines, updateAll } = useProviderUpdates();
  const pending = useRef(false);
  const [isPending, setIsPending] = useState(false);
  if (machines.length === 0 && !isPending) {
    return null;
  }

  const handleUpdate = async () => {
    if (pending.current) return;
    pending.current = true;
    setIsPending(true);
    await settlePromise(() => updateAll());
    pending.current = false;
    setIsPending(false);
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={isPending}
          onClick={() => void handleUpdate()}
        >
          {isPending ? <T>Updating…</T> : <T>Update all</T>}
        </Button>
      }
      label={machines.map((machine) => (
        <div key={machine.environmentId}>
          {machine.label}:{" "}
          {machine.candidates
            .map((candidate) => PROVIDER_DISPLAY_NAMES[candidate.driver] ?? candidate.driver)
            .join(", ")}
        </div>
      ))}
    />
  );
}
