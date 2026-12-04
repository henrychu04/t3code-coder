import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  selectEnvironmentAxis,
  selectProjectAxis,
  selectSingleEnvironmentScope,
  settingsScopeCheckoutChoices,
  settingsScopeCheckoutLabel,
} from "./settingsScopeAxis";
import type { ResolvedSettingsScope } from "./settingsScope";

const first = { environmentId: EnvironmentId.make("first") };
const second = { environmentId: EnvironmentId.make("second") };
const member = (environmentId: string, physicalProjectKey: string, workspaceRoot = "") =>
  ({
    environmentId,
    physicalProjectKey,
    workspaceRoot,
  }) as SidebarProjectSnapshot["memberProjects"][number];
const group = (...memberProjects: SidebarProjectSnapshot["memberProjects"]) =>
  ({ memberProjects }) as SidebarProjectSnapshot;

describe("settings scope axes", () => {
  it("drops a checkout narrowing from older links when either axis changes", () => {
    const checkout = { project: "app", checkout: "app@first", machine: "first" };
    expect(selectEnvironmentAxis(checkout, "second")).toEqual({
      project: "app",
      machine: "second",
    });
    expect(selectProjectAxis(checkout, "app")).toEqual({ project: "app", machine: "first" });
  });

  it("offers checkouts only where an environment cannot tell them apart", () => {
    const a = member("laptop", "a");
    const b = member("laptop", "b");
    const c = member("server", "c");

    expect(settingsScopeCheckoutChoices(group(a, b, c), { machine: "laptop" })).toEqual([a, b]);
    expect(settingsScopeCheckoutChoices(group(a, b), {})).toEqual([a, b]);
    expect(settingsScopeCheckoutChoices(group(a, b, c), { checkout: "b" })).toEqual([a, b]);
    expect(settingsScopeCheckoutChoices(group(a, b, c), {})).toEqual([]);
    expect(settingsScopeCheckoutChoices(group(a, b, c), { machine: "server" })).toEqual([]);
  });

  it("labels a checkout by its full path only when its folder name repeats", () => {
    const first = member("laptop", "a", "/work/one/app");
    const second = member("laptop", "b", "C:\\work\\two\\app");
    const other = member("laptop", "c", "/work/tools");

    expect(settingsScopeCheckoutLabel(second, [first, second, other])).toBe("C:\\work\\two\\app");
    expect(settingsScopeCheckoutLabel(other, [first, second, other])).toBe("tools");
  });
});

// Coder: the Providers page relies on this to pick the active workspace instead of "No
// environments".
describe("single-environment settings scope", () => {
  const all = {
    kind: "all",
    environmentIds: [first.environmentId, second.environmentId],
  } as unknown as ResolvedSettingsScope;
  const environments = [
    { environmentId: first.environmentId, connection: { phase: "available" as const } },
    { environmentId: second.environmentId, connection: { phase: "connected" as const } },
  ];

  it("selects the active environment, then a connected one", () => {
    expect(selectSingleEnvironmentScope({}, all, environments, first.environmentId)).toEqual({
      machine: first.environmentId,
    });
    expect(selectSingleEnvironmentScope({}, all, environments, null)).toEqual({
      machine: second.environmentId,
    });
  });

  it("keeps an explicit environment", () => {
    expect(
      selectSingleEnvironmentScope({ machine: "chosen" }, all, environments, first.environmentId),
    ).toEqual({ machine: "chosen" });
  });
});
