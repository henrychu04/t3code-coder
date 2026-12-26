# MCP servers and skills

T3 Coder can add MCP servers to the agent sessions in a workspace and hide skills from its
agents. Add, edit and remove servers in **Settings → Tools**, or ask an agent to add one: it asks you
for any key in a private card. Either way, a value marked **Secret** goes to the workspace's secret
store, never into settings.json. You can also edit `~/.t3-coder/userdata/settings.json` in the
Coder workspace yourself, from a workspace terminal. T3 Coder reads the file as soon as it's saved.
Agent sessions get the change when they next start. Keys stay in the workspace. Your browser
receives the rest of each server's entry (its name, command, arguments, address, and any value
written in the file other than a header) as upstream's settings do, and may keep it in its cache, so
never type a key or token into the file.

**Found in your agents** in Settings → Tools lists the servers Claude Code, Codex, and GitHub Copilot load from their
own config files in the workspace. **Add** copies one into T3 Coder's list, so your agents get it
(which agents is below). `${NAME}` references come along; keys and other values written into the
agent's config don't, so the form asks for them again. T3 Coder never changes those files.

If the file isn't valid JSON or holds a value T3 Coder can't read, the workspace runs on default
settings until the file is fixed. The server log says what it couldn't read.

## MCP servers

In **Settings → Tools**, enter each command argument in its own row. Spaces inside a row stay
in that argument. Blank rows in an edited list are skipped.

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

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

T3 Coder fills in variables when an agent session starts, from the workspace environment it runs
in. It also reads them from your login shell, so an `export` in your shell profile works. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. T3 Coder reads a value you write as written: a key typed into the
file reaches the server as written. Header values show hidden in the app, and the next settings
save moves them to the secret store.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and
`t3-code-direct` are reserved, as in upstream T3 Code; T3 Coder's own tools reach agents through
the workspace tool bridge, not an MCP server.

These servers come on top of the ones each agent loads from its own config, which T3 Coder never
edits. Claude Code, Codex, and GitHub Copilot get them all. Kilo Code gets only the command ones. Pi isn't supported
yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude Code, Codex, and GitHub Copilot apply it; other agents have no way to hide one skill, so they
can still use it.

## Per project

Ask an agent to add a server for one project only, or to switch one off there. Select the project
in **Settings → Tools** to view, edit or remove the servers it adds. In the file,
`projectSettingsOverrides`, keyed by project id, changes these for one project:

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

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
