# Keybindings

Customize keyboard shortcuts in **Settings → Keybindings**. That page lists every available command ID and default binding.

To free a default shortcut, choose **Unassign** from its row menu (**Reset to default** restores it).

> Note: `mod` means `Cmd` on macOS and `Ctrl` on Windows and Linux. These shortcuts run inside the focused browser tab. The browser may claim some shortcuts before T3 Coder sees them; choose another binding in Settings if one does not reach the app.

## Common composer shortcuts

| Action                      | Default         | Notes                                                                                                                                    |
| --------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Opposite queue/steer action | `mod+Enter`     | Uses the non-default follow-up behavior while a turn runs.                                                                               |
| Start thread in background  | `mod+Alt+Enter` | Also `mod+Enter` in a new thread; opens a fresh draft immediately.                                                                       |
| Send and go to next thread  | `mod+Enter`     | In an idle thread. Add `Shift` if sending needs `mod+Enter`.                                                                             |
| Send first queued message   | `Ctrl+Enter`    | Empty or unfocused composer on Windows/Linux; `mod+Shift+Enter` also works while typing. Steers if running, or starts a turn if stopped. |
| Pick model                  | `mod+shift+m`   | `mod+shift+up/down` switches providers inside the picker.                                                                                |
| Pick Coder workspace        | `mod+shift+h`   | Bind **Composer: Cycle Host** to step without a menu.                                                                                    |
| Pick effort                 | `mod+shift+e`   | Use `ctrl+shift+,` to decrease effort or `ctrl+shift+.` to increase it without opening the picker. Use Control on Mac too.               |
| Pick permissions            | `mod+shift+a`   |                                                                                                                                          |
| Pick checkout mode          | `mod+shift+x`   | `mod+shift+l` reuses the previous worktree directly.                                                                                     |
| Pick Git branch             | `mod+shift+g`   |                                                                                                                                          |

Configure whether `Enter` sends or requires `mod+Enter` in **Settings → Chat → Send shortcut** (`Shift+Enter` always inserts a newline).

In the model picker, use `Left`/`Shift+Tab` to move to the provider list, `Right` to return to search or move into effort levels, and `Up`/`Down`/`Enter` to select.

## Copy merge request and thread references

- `mod+shift+c`: Copies the open merge request's URL (or copies a thread chip link when no merge request is open).
- `mod+shift+k`: Copies the open merge request's `!number`.

Remap under **Copy Link or Thread** and **Copy Number** in **Settings → Keybindings**.

## Find

- **Current thread** (`chat.find`, default `mod+f` outside terminals): Searches all messages and plans in the thread. Use `Enter` / `Shift+Enter` to step through matches and `Esc` to close.
- **Diffs** (`mod+f` inside a diff or a merge request's Code tab): Searches all loaded files in the diff, unfolding matching files. Not configurable. Very large uncommitted diffs only search files loaded so far.
- **PDF** (`preview.find`, default `mod+f`): Search the loaded document with the PDF pane focused. Press Esc to close Find.

## Edit the configuration file

Keybindings are stored in the Coder workspace at `~/.t3-coder/userdata/keybindings.json`, which you can edit from a workspace terminal. It is a JSON array:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "terminal.new", "when": "terminalFocus" }
]
```

New default bindings are added on startup without overwriting customized commands. Invalid rules are ignored; an unparseable file falls back to defaults.

### Rule shape and key syntax

Each rule requires `key` and `command`, plus an optional `when` condition. Project scripts use `script.{id}.run` (e.g. `script.test.run`).

Join modifiers and keys with `+` (`mod`, `cmd`/`meta`, `ctrl`/`control`, `alt`/`option`, `shift`).

### When conditions

Available context keys: `terminalFocus`, `terminalOpen`, `rightPanelOpen`, `modelPickerOpen`, `composerFocus`, `draftThreadRoute`, `turnRunning`, `composerEmpty`, `editableFocus`, `isMac`, `isWeb`, `isDesktop`. `isWeb` is always true and `isDesktop` always false, because T3 Coder runs in a browser. Unknown keys evaluate to `false`.

Combine with `!`, `&&`, `||`, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

> Tip: `mod+1`–`mod+9` default to `isDesktop` so they don't hijack browser tabs. Remove that condition in Settings if you want the same jumps in the browser.

## Precedence

The last matching rule in `keybindings.json` wins, even across different commands. Place more specific rules after general ones.

## Commands with special behavior

- `thread.stop` (`Escape`): Interrupts the running turn when no dialog, menu, Find bar, or text input (except an empty composer) has focus.
- `thread.regenerateTitle`: Regenerates the focused thread's title (unbound by default).
- `thread.undo` (`mod+z`): Undoes recent sidebar actions (unpin, settle, snooze, archive) within 5 seconds, including consecutive actions of the same kind.
- `thread.previousTurn` / `thread.nextTurn` (unbound by default): Jumps to the previous or next prompt in the open thread, like the minimap arrows.
- `thread.toggleRead` (unbound by default): Marks the focused thread's latest result read or unread.
- `chat.citeSelection`: Cites the text selected in an assistant message, like clicking **Cite** (unbound by default).
- `navigation.back` (`mod+[`) / `navigation.forward` (`mod+]`): Moves through visited pages.
- `thread.recent.next` (`ctrl+tab`) / `thread.recent.previous` (`ctrl+shift+tab`): Switches between recently used threads in this window. A quick press returns to the previous thread; hold Ctrl to see the list, press Tab to move, and release to open (Escape cancels). Not bound by default, because browsers reserve `Ctrl+Tab`; bind another Ctrl shortcut in Settings. A binding without Ctrl switches straight to the previous thread.
- `chat.new` / `chat.newLocal` / `chat.newWithoutProject` (`mod+alt+n`): Start new threads using your [new-thread defaults](./projects-and-threads.md#new-threads) or [without a project](./projects-and-threads.md#start-without-a-project).

## Reserved shortcuts

- In a browser, `mod+w` closes the browser tab. Rebind `rightPanel.close` and `terminal.close` to a shortcut such as `alt+w`.
- `mod+shift+t`: Reopens the last closed panel tab (files, diffs, merge requests) in order. Rebind it if your browser intercepts it.
- Keep `!terminalFocus` when remapping shortcuts that shouldn't intercept terminal input. `sidebar.toggle` ignores `Ctrl+B` inside terminals so `tmux` keeps its prefix (`Cmd+B` still works on macOS).

See [Keyboard focus](./keyboard-focus.md) for how focus moves between workspace areas (`F6`) and through the sidebar.
