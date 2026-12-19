import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { OwnerWindowContext } from "../lib/ownerWindow";
import { pullRequestSurface } from "../rightPanelStore";
import { RightPanelTabs, surfaceShortcutActionForKey } from "./RightPanelTabs";

function shortcutEvent(
  key: string,
  overrides: Partial<Parameters<typeof surfaceShortcutActionForKey>[1]> = {},
): Parameters<typeof surfaceShortcutActionForKey>[1] {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    isComposing: false,
    metaKey: false,
    ...overrides,
  };
}

describe("surface shortcuts", () => {
  const actions = [
    { shortcut: "B", available: true, label: "Browser" },
    { shortcut: "D", available: false, label: "Diff" },
    { shortcut: "T", available: true, label: "Terminal" },
    { shortcut: "M", available: true, label: "Device" },
  ] as const;

  it("falls back to the physical key when the layout types a non-Latin letter or mark", () => {
    // Ukrainian layout: the B key types "и".
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u0438", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Greek layout: the B key types "β".
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u03b2", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Thai layout: the B key types the vowel sign "\u0e34", a combining mark.
    expect(surfaceShortcutActionForKey(actions, shortcutEvent("\u0e34", { code: "KeyB" }))).toBe(
      actions[0],
    );
    // Arabic (101) layout: the B key types lam alef "\u0644\u0627", two code points.
    expect(
      surfaceShortcutActionForKey(actions, shortcutEvent("\u0644\u0627", { code: "KeyB" })),
    ).toBe(actions[0]);
    // Ukrainian layout: the D key types "\u0432", but the Diff surface is unavailable.
    expect(
      surfaceShortcutActionForKey(actions, shortcutEvent("\u0432", { code: "KeyD" })),
    ).toBeNull();
  });
});

// Coder: the launcher offers only workspace surfaces, in GitLab wording.
describe("RightPanelTabs launcher", () => {
  const render = (overrides: Partial<Parameters<typeof RightPanelTabs>[0]> = {}) =>
    renderToStaticMarkup(
      <OwnerWindowContext value={globalThis as unknown as Window}>
        <RightPanelTabs
          mode="inline"
          keybindings={[]}
          getShortcutContext={() => ({
            terminalFocus: false,
            terminalOpen: false,
            previewFocus: false,
            previewOpen: false,
            isWeb: true,
            isDesktop: false,
          })}
          surfaces={[]}
          environmentId={null}
          activeSurfaceId={null}
          pendingSurfaceIds={new Set()}
          terminalLabelsById={new Map()}
          onActivate={() => undefined}
          onCloseSurface={() => undefined}
          onCloseSelectedSurfaces={() => undefined}
          onCloseOtherSurfaces={() => undefined}
          onCloseSurfacesToRight={() => undefined}
          onCloseAllSurfaces={() => undefined}
          onCopyFilePath={() => undefined}
          onAddTerminal={() => undefined}
          onAddDiff={() => undefined}
          onAddFiles={() => undefined}
          onAddPullRequest={() => undefined}
          onAddPullRequests={() => undefined}
          terminalAvailable
          diffAvailable
          filesAvailable
          pullRequestAvailable
          pullRequestsAvailable
          {...overrides}
        >
          <div>content</div>
        </RightPanelTabs>
      </OwnerWindowContext>,
    );

  it("lists workspace surfaces without browser or device entries", () => {
    const html = render();
    expect(html).toContain('data-surface-launcher-keys="TFDPL"');
    expect(html).toContain("Merge request");
    expect(html).toContain("Linked items");
    expect(html).not.toContain("Browser");
    expect(html).not.toContain("Device");
  });

  it("keeps unavailable merge-request rows visible but inert", () => {
    const html = render({ pullRequestAvailable: false, pullRequestsAvailable: false });
    expect(html).toContain('data-surface-launcher-keys="TFD"');
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(2);
  });

  it("titles a merge-request tab with its GitLab reference and seeds its state", () => {
    const surface = pullRequestSurface({
      projectId: "project-1",
      repository: "group/project",
      number: 42,
    });
    const html = render({
      surfaces: [surface],
      activeSurfaceId: surface.id,
      pullRequestStatusSeeds: { [surface.id]: { state: "merged", isDraft: false } },
    });
    expect(html).toContain("!42");
    expect(html).toContain("text-violet-600");
  });
});
