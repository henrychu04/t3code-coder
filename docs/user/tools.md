# MCP servers and skills

In **Settings → Tools**, select the workspace and **All projects**. Choose **Add server** for a new configuration or **Found in your agents → Add** to copy an existing one. Both apply to the whole workspace. For [one project](#per-project), ask an agent to add the server there.

Mark credentials **Secret**. It then goes to the workspace's secret store, never into `settings.json`. Supply keys and sign in again in each workspace. T3 Coder reads **Found in your agents** from the config files of Claude Code, Codex and GitHub Copilot, and never changes them.

Codex picks up changes on the next message after background work finishes. For stale tools or startup failures run **Restart agent session** in the command palette.

## MCP servers

To edit `~/.t3-coder/userdata/settings.json` in the workspace, use lowercase names starting with a letter, up to 48 letters, digits, underscores or hyphens. Names `t3-code` and `t3-code-direct` are reserved. Use variable references for secrets: your browser receives the values in the file, other than headers, and may cache them. Invalid JSON can reset behavior to defaults until fixed.

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

T3 Coder reads variables from the workspace environment and your login shell. A missing variable skips the server, and the server log says which one. Preserve `"valueRedacted": true` entries and set secrets again after renaming. To disable a server use `"enabled": false`.

If a server needs a browser sign-in, add it to the agent's own config and sign in there.

These servers come on top of the ones each agent loads from its own config, which T3 Coder never
edits. Claude Code, Codex and GitHub Copilot get them all. Kilo Code gets only the command ones. Pi
isn't supported yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents in the workspace. Use each skill's
exact name. Only Claude Code, Codex and GitHub Copilot apply it; other agents have no way to hide one skill, so they
can still use it.

## Per project

Select a project in **Settings → Tools** to edit, remove or sign in to its existing servers. To add a server manually, use the project ID under `projectSettingsOverrides` in `settings.json`.

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing a workspace server of the same
name. One with only `"enabled"` switches a workspace server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the workspace
hides.
