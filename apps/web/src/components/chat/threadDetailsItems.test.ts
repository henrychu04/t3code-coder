import { describe, expect, it } from "vite-plus/test";

import {
  moveThreadDetailsBlock,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
} from "./threadDetailsItems";

describe("thread details items", () => {
  // Coder: upstream's Usage cases are cut with the usage item; this keeps its override checks.
  it("resolves items from overrides, ignoring retired ids", () => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: { automations: false, usage: true },
    });
    expect(visibility.automations).toBe(false);
    expect(visibility.lineage).toBe(true);
    expect("usage" in visibility).toBe(false);
    expect(visibility.context).toBe(false);
  });

  it("orders blocks from the saved list, keeping unknown ids out and missing ones near their default neighbor", () => {
    expect(
      resolveThreadDetailsOrder({
        threadDetailsOrder: ["relationships", "retired", "environment", "branch", "relationships"],
      }),
    ).toEqual([
      "relationships",
      "tasks",
      "context",
      "environment",
      "scripts",
      "branch",
      "git",
      "repositories",
      "servers",
      "automations",
    ]);
  });

  // Coder: no "usage", "machineLoad" or "openIn" blocks, so "context" and "scripts" stand in.
  it("saves an order equal to the default as empty", () => {
    const order = resolveThreadDetailsOrder({ threadDetailsOrder: [] });
    const moved = moveThreadDetailsBlock(order, "context", "environment");
    expect(moved[0]).toBe("context");
    expect(
      moveThreadDetailsBlock(
        resolveThreadDetailsOrder({ threadDetailsOrder: moved }),
        "context",
        "tasks",
      ),
    ).toEqual([]);
    expect(moveThreadDetailsBlock(order, "environment", "scripts").slice(0, 2)).toEqual([
      "scripts",
      "environment",
    ]);
  });
});
