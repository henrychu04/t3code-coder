# Visual replies and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups) and interactive MCP Apps inline in a thread, with Codex, Claude Code, GitHub Copilot, Pi, and Kilo Code.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). The rendered page appears above the agent's reply, adapts to your light/dark theme, and runs sandboxed away from your T3 Coder session. Links you click in a page open in a new browser tab.

- **Workspace images**: Agents place images from the workspace by their absolute paths. They are embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a workspace image by path; other threads embed it as a `data:` URI. A page, with its images, can be up to 10 MiB.
- **No preview browser**: Unlike upstream T3 Code, T3 Coder does not download a headless browser for agents to check their pages with screenshots, so agents publish without that preview step. The frame uses the height the agent chose and shrinks to fit a shorter page; a longer page scrolls inside it.
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+, for MCP servers configured for them in the workspace).

- **Safety**: T3 Coder asks before an MCP app runs non-read-only server tools, posts messages to the thread, or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.
