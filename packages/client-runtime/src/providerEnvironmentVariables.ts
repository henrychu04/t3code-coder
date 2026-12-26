import type { ProviderInstanceEnvironmentVariable } from "@t3tools/contracts/providerInstance";
import type { ProviderEnvironmentField } from "@t3tools/provider-core/client";

type Environment = ReadonlyArray<ProviderInstanceEnvironmentVariable>;

// Coder: only the two helpers dedicated provider fields use. Upstream's variable editor is not
// carried: provider environment is configured in the workspace, never entered in the browser.
export function providerEnvironmentWithoutNames(
  environment: Environment | undefined,
  names: ReadonlySet<string>,
): Environment {
  return (environment ?? []).filter((variable) => !names.has(variable.name));
}

export function nextProviderEnvironmentWithFieldValue(
  environment: Environment | undefined,
  field: ProviderEnvironmentField,
  value: string,
): Environment {
  const trimmed = value.trim();
  const next: ProviderInstanceEnvironmentVariable[] = [];
  let found = false;

  for (const variable of environment ?? []) {
    if (variable.name !== field.name) {
      next.push(variable);
      continue;
    }
    found = true;
    if (trimmed.length > 0) {
      next.push({
        name: variable.name,
        value: trimmed,
        sensitive: field.sensitive ?? true,
      });
    }
  }

  if (!found && trimmed.length > 0) {
    next.push({
      name: field.name,
      value: trimmed,
      sensitive: field.sensitive ?? true,
    });
  }

  return next;
}
