import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { subscribeAtomChanges } from "../rpc/atomRegistry";
import { primaryServerConfigEventAtom } from "../state/server";
import { createKeybindingsUpdateToastController } from "./KeybindingsUpdateToast.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";

export function startKeybindingsUpdateToasts(): () => void {
  const controller = createKeybindingsUpdateToastController({});
  return subscribeAtomChanges(primaryServerConfigEventAtom, (event) => {
    const decision = controller.handle(event);
    if (!decision) return;

    if (decision._tag === "Success") return;

    // Coder: there are no local editors to open the config in, so the warning is its message.
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Invalid keybindings configuration")),
        description: decision.message,
      }),
    );
  });
}
