import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import {
  composerDraftHasUserContent,
  composerTargetKey,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../composerDraftStore";

/** Whether a draft holds content, preparing images or pending keys. */
export function draftHasUnsentWork(target: ComposerThreadTarget): boolean {
  const key = composerTargetKey(target);
  return (
    composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(target)) ||
    countPreparingComposerImages(key) > 0 ||
    hasPendingKeys(key)
  );
}
