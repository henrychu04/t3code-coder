# Ghostty web terminal

Share compiled WebAssembly modules, but give each terminal its own [instance](runtime.ts).
WASM memory cannot shrink. Release the instance when the terminal closes so its memory
can be reclaimed. Keep React state out of the render loop and transport in client-runtime.

- `runtime.ts` compiles the WebAssembly modules once and gives each terminal its own instance.
  WebAssembly memory never shrinks, so only dropping the instance frees a closed terminal.
- `vendor/ghostty-write-pty.wasm` is a tiny callback trampoline for terminal-generated PTY replies.
- `core.ts` owns per-terminal Ghostty handles and translates the C ABI into render snapshots.
- `renderer.ts` batches backgrounds and style runs into a Canvas 2D frame.
- `surface.ts` owns browser input, IME, selection, scrolling, sizing, links, and cursor blinking.
- `host.ts` is what the surface takes from its app: labels, resize batching, the font probe.
  apps/web sets it in `apps/web/src/terminal/ghostty/host.ts`; other apps get plain defaults.
- `links.ts` finds URLs and file paths in terminal text.
- `fonts/` vendors the symbols-only Nerd Font (MIT) the surface registers lazily, so
  prompt glyphs render without a locally installed Nerd Font.
- `vendor/` holds only the two required artifacts plus the upstream revision and MIT license. The
  networked upstream checkout and rebuild tooling are deliberately not included in T3 Coder.

Keep browser behavior here and terminal transport in the existing client runtime. Do not add React
state to the render loop. Both WASM artifacts are ordinary read-only assets, not executables.

The tests stay in `apps/web/src/terminal/ghostty/`, which runs them under its browser setup.
