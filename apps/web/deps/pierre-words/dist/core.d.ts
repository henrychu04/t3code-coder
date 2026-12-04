import { AnsiOptions, Frontmatter, HtmlSessionOptions, HtmlUpdate, RenderOptions } from "./types.js";
import { HtmlFormat } from "./internal.js";
//#region lib/core.d.ts
type Input = string | Uint8Array | ArrayBuffer;
type Options = AnsiOptions & RenderOptions & {
  boundary?: boolean;
  format?: HtmlFormat;
  /** UTF-8 bytes before the input, added to source positions. */
  sourceOffset?: number;
};
declare class Renderer {
  memory: WebAssembly.Memory;
  wasmRender: () => void;
  buffer: Uint8Array<ArrayBuffer>;
  dv: DataView<ArrayBuffer>;
  pages: number;
  idPrefix: string;
  idPrefixLength: number;
  directives: string;
  directivesLength: number;
  constructor(wasmModule: WebAssembly.Module);
  render(input: Input, mode: number, options?: Options): {
    output: Uint8Array;
    meta?: Uint8Array;
  };
  grow(len: number): void;
  bindMemory(): void;
}
declare function init(wasmModule: WebAssembly.Module): Renderer;
declare function renderToHtml(input: Input): Uint8Array;
declare function renderToHtml<T = Frontmatter>(input: Input, options: RenderOptions & {
  frontmatter: true;
}): [T | null, Uint8Array];
declare function renderToHtml(input: Input, options?: RenderOptions & {
  frontmatter?: false;
}): Uint8Array;
declare function renderToHtml<T = Frontmatter>(input: Input, options: RenderOptions): Uint8Array | [T | null, Uint8Array];
declare function renderToAnsi(input: Input, options?: AnsiOptions): Uint8Array;
/**
 * Render a growing string to HTML. A session keeps completed HTML and reparses
 * only the unfinished end.
 */
declare function createHtmlSession(): {
  render(input: string, options?: HtmlSessionOptions): HtmlUpdate;
};
//#endregion
export { type AnsiOptions, type Frontmatter, type HtmlSessionOptions, type HtmlUpdate, type RenderOptions, createHtmlSession, init, renderToAnsi, renderToHtml };
//# sourceMappingURL=core.d.ts.map