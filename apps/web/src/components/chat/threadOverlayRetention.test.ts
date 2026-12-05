import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { openThreadHandoffDialog, threadHandoffDialogThreadAtom } from "~/state/threadHandoff";
import { retainThreadOverlaysForThread } from "./threadOverlayRetention";

// Coder: no guest share dialog (guest sharing is cut), so only the handoff dialog is checked.
it("closes the handoff dialog when the route leaves its thread", () => {
  appAtomRegistry.reset();
  const threadA = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
  };
  const threadB = { ...threadA, threadId: ThreadId.make("other-thread") };
  openThreadHandoffDialog(threadA);

  retainThreadOverlaysForThread(scopedThreadKey(threadA));
  expect(appAtomRegistry.get(threadHandoffDialogThreadAtom)).toEqual(threadA);

  retainThreadOverlaysForThread(scopedThreadKey(threadB));
  expect(appAtomRegistry.get(threadHandoffDialogThreadAtom)).toBeNull();
  appAtomRegistry.reset();
});
