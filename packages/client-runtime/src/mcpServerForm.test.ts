import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import { newArgumentRow } from "./argumentRows.ts";
import { draftConfig, draftOf, draftProblem, saveServerDraft } from "./mcpServerForm.ts";

const saved: McpServerConfig = {
  enabled: false,
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
  },
};

describe("MCP server form", () => {
  it("keeps a saved secret, moves it on a rename, and keeps what the form doesn't edit", () => {
    const draft = draftOf("tracker", saved.transport);
    expect(draftConfig(draft, saved)).toEqual(saved);

    const renamed = {
      ...draft,
      variables: draft.variables.map((variable) => ({ ...variable, name: "X-Api-Key" })),
    };
    expect(draftConfig(renamed, saved).transport).toMatchObject({
      headers: [
        {
          name: "X-Api-Key",
          valueRedacted: true,
          storedAs: { server: "tracker", variable: "Authorization" },
        },
      ],
    });
  });

  it("keeps arguments exactly unless they're edited", () => {
    const args = ["--label", "", "two\nlines"];
    const draft = draftOf("notes", { type: "stdio", command: "notes-mcp", args, env: [] });
    expect(draftConfig(draft).transport).toMatchObject({ args });
    const edited = draft.args.map((row) =>
      row.value === "--label" ? { ...row, value: " x " } : row,
    );
    expect(
      draftConfig({ ...draft, args: [...edited, newArgumentRow("last"), newArgumentRow(" ")] })
        .transport,
    ).toMatchObject({ args: [" x ", "two\nlines", "last"] });
  });

  // Coder: no registered OAuth client case; #46510's client settings are not carried.

  it("asks for a value an import left behind", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "https://tracker.example/mcp",
      headers: [{ name: "Authorization", value: "", sensitive: true }],
    });
    expect(draftProblem(draft, new Set())).toMatchObject({ field: "variable", reason: "value" });
  });

  it("accepts a URL that comes from an environment variable", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "${MCP_URL:-https://tracker.example/mcp}",
      headers: [],
    });
    expect(draftProblem(draft, new Set())).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.${MCP_DOMAIN}:${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.1${MCP_DOMAIN}:8${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "tracker.example/mcp?token=${MCP_TOKEN}" }, new Set()),
    ).toMatchObject({ field: "url", reason: "invalid" });
  });

  it("validates URLs in browsers without URL.canParse", () => {
    const canParse = vi.spyOn(URL, "canParse").mockImplementation(() => {
      throw new TypeError("URL.canParse is not a function");
    });
    try {
      const draft = draftOf("tracker", saved.transport);
      expect(draftProblem(draft, new Set())).toBeUndefined();
    } finally {
      canParse.mockRestore();
    }
  });

  // Coder: project edits have no gateway startup or sign-in options.
  it("saves the project's server without changing a workspace server of the same name", async () => {
    const projectId = ProjectId.make("project");
    const save = vi.fn(async () => AsyncResult.success(undefined));
    await saveServerDraft(
      { kind: "edit", projectId, name: "tracker", config: saved },
      draftOf("tracker", saved.transport),
      { save },
    );
    expect(save).toHaveBeenCalledWith({
      setProjectMcpServer: { projectId, name: "tracker", server: saved },
    });
  });

  // Coder: no sign-out case; T3 holds no MCP sign-ins (#47943 is cut).
});
