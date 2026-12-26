// Coder: favorite-environment pins (#49354) are kept in this browser's localStorage, since the
// fork has no connection catalog. They are non-secret workspace ids; see docs/internals/coder-only.md.
import type { Persistence } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";

const PINNED_ENVIRONMENTS_KEY = "t3code:pinned-environments:v1";
const PinnedEnvironmentIds = Schema.Array(EnvironmentId);

function readPinnedEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  try {
    return getLocalStorageItem(PINNED_ENVIRONMENTS_KEY, PinnedEnvironmentIds) ?? [];
  } catch {
    return [];
  }
}

export const browserEnvironmentPinStore: Persistence.EnvironmentPinStoreService = {
  listPinned: Effect.sync(readPinnedEnvironmentIds),
  setPinned: (environmentId, pinned) =>
    Effect.sync(() => {
      const without = readPinnedEnvironmentIds().filter((id) => id !== environmentId);
      try {
        setLocalStorageItem(
          PINNED_ENVIRONMENTS_KEY,
          pinned ? [...without, environmentId] : without,
          PinnedEnvironmentIds,
        );
      } catch {
        // Storage can be unavailable; the pin still applies for this session.
      }
    }),
};
