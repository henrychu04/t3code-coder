# Appearance and themes

Open **Settings → Appearance** to choose a theme and follow the system appearance or stay in light
or dark mode. To use different themes for light and dark mode, select the corresponding preview
within each theme. Appearance preferences are saved separately in each browser.

Use **Change theme** in the command palette to select a theme without leaving chat.
Press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Windows/Linux to open the theme picker directly.
Use **Change appearance** in the command palette to choose System, Light, or Dark independently of
the theme. **Cmd+Option+Shift+A** on macOS or **Ctrl+Alt+Shift+A** on Windows/Linux cycles through
those modes. Customize these shortcuts under **Settings → Keybindings**.

## Composer context

Git-backed projects show branch and worktree controls below the composer while you create a thread.
The controls retreat as the composer docks after you send the first message.

Turn on **Composer context** to keep those controls visible after the thread starts.

## Math

Turn on **Render math** in **Settings → Appearance** to typeset LaTeX in messages and Markdown
previews on web, desktop, and mobile. It reads `$…$`, `$$…$$`, `\(…\)`, and `\[…\]`, outside of code.
Fenced `math` blocks also render. Formulas work in tables, including absolute-value bars.
Dollar amounts such as `$5 and $10` stay text; write `\$` to keep any other dollar sign literal.
Wide formulas scroll horizontally while the surrounding text wraps. Copying a formula or
exporting a table preserves the TeX.

The composer keeps TeX source editable, including when rich text is enabled. The Render math
preference is saved separately on each device.

## Motion

The main sidebar, right panel, and terminal drawer open and close immediately by default. Move the
**Panel animations** slider above 0 ms to add motion, up to 400 ms, unless reduced motion is enabled
in your operating system. Moving between threads always snaps to the selected thread's panel state
without replaying its transitions.

## Custom themes

Choose **Create theme** to adjust a palette, or **Add theme** to import T3 Code or VS Code theme
JSON files. Pick or drop the files, or paste their JSON; several files import together, and VS Code
light and dark variants of one theme are paired. The browser reads the files itself and keeps the
imported themes with your other appearance preferences; nothing is sent to the workspace. The
theme editor's color picker lets you select an area of the app to find the color to change.
Export your theme as JSON to share it.

### Custom CSS

For a change that colors cannot make, open **Custom CSS** in the theme editor. The CSS is saved with
the theme, applies after T3 Coder's own styles, and is included in exports. Use `.dark` or
`:root:not(.dark)` to target one appearance.

Custom CSS cannot load files. `@import`, `image-set()`, and `url()` are ignored, except `url()`
with a `data:` address or an `#id`. This keeps an imported theme from sending what is on your screen
to another site. For a full-size image, use a [background image](#background-image).

Class names in the app change between releases. For rules that keep working, target `data-slot`
and other `data-` attributes, such as `[data-chat-header]` or `[data-slot="button"]`.

If a rule hides something you need, press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on
Windows/Linux to pick another theme.

## Workspace themes

A connected workspace can publish themes for every browser that connects to it. Select a published
theme in **Settings → Appearance** to follow its palette as the workspace updates it.
**Duplicate** makes an independent copy you can edit. A saved custom theme with the same ID takes
precedence. If the workspace stops publishing the selected theme, T3 Coder falls back to its
standard theme. T3 Coder does not carry upstream's `t3 theme` command, so a workspace cannot set a
default theme for its browsers.

### Publish a theme

Save a theme JSON file into `~/.t3-coder/userdata/themes/` in the workspace. The filename supplies
the theme ID, so keep it stable when updating its colors. Do not use `system`, `light`, `dark`, or a
built-in theme's ID. The workspace publishes at most 32 files of up to 32 KiB each.

For an integration that generates a palette, this shorter format also works:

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

Set `appearance` to `light` or `dark` and supply hex colors for `canvas` and `accent`. T3 Coder
generates the rest. The optional `colors` overrides use the names in the theme editor's advanced
view. An optional `css` string adds [custom CSS](#custom-css).

Write updates to a temporary file and rename it into place so browsers never read a partial theme.
Invalid files are not published.

### Background image

A published theme can have a full-size background image. Save a JPEG, PNG, or WebP file of up to
16 MB beside the theme file in the workspace: `nightfall.jpg` beside `nightfall.json`. The browser
loads it through the workspace connection. The theme's CSS decides where the image shows:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

Delete the image file to remove it.
