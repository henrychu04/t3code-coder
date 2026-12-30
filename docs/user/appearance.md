# Appearance and themes

In **Settings → Appearance** choose light, dark or system mode and a theme for each. Each browser keeps its own choice. Change them from anywhere with `Cmd+Option+A` (macOS) or `Ctrl+Alt+A`, and cycle System / Light / Dark by adding `Shift`.

- Enable **Composer context** to keep branch controls after the first message.
- Enable **Render math** for LaTeX in replies and Markdown previews. Escape literal dollar signs with `\$`.
- Raise **Panel animations** above zero to animate the sidebars, right panel and terminal drawer.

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
