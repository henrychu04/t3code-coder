import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

/**
 * Whether an environment runs on the machine showing this page, so its files are local.
 *
 * Coder: every environment is a Coder workspace reached through the gateway, never the browser's
 * own machine, although the gateway's loopback URL looks local; upstream's loopback and desktop
 * checks are not carried.
 */
export const clientHostEnvironmentAtom = Atom.family((_environmentId: EnvironmentId | null) =>
  Atom.make(false),
);
