# Terminal

T3 Coder includes integrated terminals running in the Coder workspace, with persistent scrollback across reconnects.

## Choose a shell

Set `T3CODE_TERMINAL_SHELL` in the Coder workspace's login environment (for example in `~/.profile`) to an executable name or full path (no quotes or arguments) to override the default shell for new terminals. If the executable cannot be started, T3 Coder tries its usual fallback shells. This does not affect agent commands or project setup/settle scripts.

The T3 Coder helper reads the variable when it starts, so disconnect and reconnect the workspace after changing it, then create a new terminal.

## Scrollback and navigation

Each terminal retains up to **5,000 lines** and **8 MiB** of scrollback in its workspace. The browser can show less scrollback than the workspace keeps. After a short disconnect, the terminal resumes from the output it missed instead of reloading its history.

| Action                     | macOS                              | Windows / Linux                              |
| -------------------------- | ---------------------------------- | -------------------------------------------- |
| Scroll page up/down        | `Shift+PageUp` / `Shift+PageDown`  | `Shift+PageUp` / `Shift+PageDown`            |
| Jump to start / latest     | `Cmd+Shift+Home` / `Cmd+Shift+End` | `Ctrl+Shift+Home` / `Ctrl+Shift+End`         |
| Select all retained output | `Cmd+A`                            | `Ctrl+Shift+A` (`Ctrl+A` stays shell home)   |
| Paste                      | `Cmd+V`                            | `Ctrl+V` on Windows, `Ctrl+Shift+V` on Linux |
| Next / previous terminal   | `Cmd+Shift+]` / `Cmd+Shift+[`      | `Ctrl+Alt+]` / `Ctrl+Alt+[`                  |

## Links

`Cmd`+click (macOS) or `Ctrl`+click (Windows / Linux) a web address in a terminal to open it in a
new browser tab. A `localhost`, `127.0.0.1`, or `::1` address points at the workspace, so it opens
through a port forward to `127.0.0.1` on this computer (see
[Coder workspaces](workspaces.md#port-forwards)). File paths in terminal output do not open.

## fish shell

T3 Coder launches `fish` with `no-query-term` to avoid startup delays, which overrides universal `fish_features`. To keep custom flags or re-enable `query-term`, export `fish_features` in the workspace environment that T3 Coder's helper starts in.
