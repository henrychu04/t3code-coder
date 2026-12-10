# Appearance and themes

Customize T3 Coder's theme, light/dark appearance, math rendering, motion, and custom CSS. Appearance settings are saved in each browser.

## Switch themes and appearance

Open **Settings → Appearance** to choose a theme and light, dark, or system mode. Select the light or dark preview on a theme card to pair different themes with each mode.

- Open theme picker from anywhere: `Cmd+Option+A` (macOS) or `Ctrl+Alt+A` (Windows/Linux), or **Change theme** in the command palette.
- Cycle System / Light / Dark: `Cmd+Option+Shift+A` (macOS) or `Ctrl+Alt+Shift+A` (Windows/Linux), or **Change appearance** in the command palette.

## Composer context

Git-backed projects show branch and worktree controls below the composer before the first message. Turn on **Settings → Appearance → Composer context** to keep those controls visible after the thread starts.

## Math

Turn on **Settings → Appearance → Render math** (per browser) to render LaTeX in agent replies and Markdown previews.

- Supports `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, and fenced `math` blocks outside of code.
- Currency like `$5 and $10` stays plain text; use `\$` to escape other literal dollar signs.
- Copying a formula or exporting a table preserves the raw TeX. The composer and sent prompts do not typeset math.

## Motion

Sidebars, the right panel, and the terminal drawer open immediately by default. Adjust **Settings → Appearance → Panel animations** (0–400 ms) to enable transitions, unless OS reduced motion is enabled.

## Custom themes

Choose **Create theme** in **Settings → Appearance** to edit a palette, or **Add theme** to import T3 Code or VS Code theme JSON files. Pick or drop the files, or paste their JSON; several files import together, and VS Code light and dark variants of one theme are paired. An imported VS Code theme also colors code with its syntax colors. The browser reads the files itself and keeps the imported themes with your other appearance preferences; nothing is sent to the workspace. Export your theme as JSON to share it.

### Custom CSS

Open **Custom CSS** in the theme editor for styling beyond palette colors. Custom CSS is saved with the theme, applies after T3 Coder's own styles, and is included in exports.

- Use `.dark` or `:root:not(.dark)` to target one appearance.
- Target `data-slot` and other `data-` attributes (such as `[data-chat-header]` or `[data-slot="button"]`) rather than class names, which change between releases.
- External resource loading (`@import`, `image-set()`, and non-`data:`/`#id` `url()`) is blocked for security. Use a [background image](#background-image) for full-size images.
- **Recovery**: If custom CSS hides something you need, press `Cmd+Option+A` / `Ctrl+Alt+A` to switch themes.

## Workspace themes

A connected workspace can publish themes for every browser that connects to it. Select a published theme in **Settings → Appearance** to follow its palette as the workspace updates it, or **Duplicate** it for an independent editable copy. A saved custom theme with the same ID takes precedence. If the workspace stops publishing the selected theme, T3 Coder falls back to its standard theme.

T3 Coder does not carry upstream's `t3 theme` command or agent theme tools, so a workspace cannot set a default theme for its browsers.

### Publish a theme

Save a theme JSON file into `~/.t3-coder/userdata/themes/` in the workspace. The filename sets the theme ID, so keep it stable when updating its colors. Avoid reserved IDs (`system`, `light`, `dark`, or built-in theme IDs). The workspace publishes at most 32 files of up to 32 KiB each.

You can also use a minimal palette format—T3 Coder generates the remaining tokens:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Include an optional `css` string for [custom CSS](#custom-css). Write updates atomically (temp file + rename) so browsers never read a partial file.

### Background image

Place a JPEG, PNG, or WebP file (up to 16 MB) in the workspace next to a published theme file with the same base name (e.g. `nightfall.jpg` beside `nightfall.json`). The browser loads it through the workspace connection. Reference it in the theme's CSS:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

Delete the image file to remove it.
