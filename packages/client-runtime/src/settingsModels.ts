import { mSource, msg, type M } from "gt-i18n";

// Coder: only what the web client reads; the rest is for the mobile settings pages.
/** Why the provider of a saved model cannot run it, or null when it can. */
export function modelProviderNote(
  provider:
    | { readonly displayName: string; readonly enabled: boolean; readonly isAvailable: boolean }
    | undefined,
  resolve: M = mSource,
): string | null {
  if (!provider) return resolve(msg("This provider is not available on this environment."));
  if (!provider.enabled) return resolve(msg`${{ provider: provider.displayName }} is turned off.`);
  return provider.isAvailable
    ? null
    : resolve(msg`${{ provider: provider.displayName }} is unavailable.`);
}
