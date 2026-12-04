//#region html/types.d.ts
interface AnimateOptions {
  animation?: 'fadeIn';
  duration?: number;
}
/** Hooks that take and return the HTML of generated elements. These are trusted code. */
type Components = Partial<Record<string, (html: string) => string>>;
interface CodeOptions {
  /**
   * Code lines, each ending with LF. For a `MermaidPlugin` or `renderers`, the
   * last line of an open fence has no LF while it is still being written.
   */
  code: string;
  language: string;
  isIncomplete: boolean;
}
/** Changed lines of a code block. Lines before `firstLine` did not change. */
interface CodeHighlightUpdate {
  /**
   * First changed line, zero-based, and not after the last line with content.
   * Equals `lineCount` when nothing changed.
   */
  firstLine: number;
  /** Total lines, including an empty final line after a trailing LF. */
  lineCount: number;
  /** Lines from `firstLine` on, joined by LF. Each line is balanced inline HTML. */
  html: string;
  /** Offset in `html` of the last line with content. */
  lastLineOffset: number;
  /** All lines as HTML, built on first read. */
  readonly fullHtml: string;
}
interface CodeHighlighterSession {
  highlight(options: CodeOptions): string | null;
  highlightLines?(options: CodeOptions): CodeHighlightUpdate | null;
  dispose(): void;
}
interface CodeHighlighterPlugin {
  /** Return escaped HTML for the inside of `<code>`, or null for plain text. */
  highlight(options: CodeOptions): string | null;
  createSession?(): CodeHighlighterSession;
}
interface MermaidPlugin {
  /** Return HTML for a `mermaid` code block, or null to show the code. */
  render(options: CodeOptions): string | null;
}
interface PluginConfig {
  code?: CodeHighlighterPlugin;
  /** Diagrams for `mermaid` code blocks. See `createMermaidPlugin`. */
  mermaid?: MermaidPlugin;
  /**
   * Renderers return HTML for a code block, or null to show the code. A closed
   * block's output is reused while its language and code stay the same.
   */
  renderers?: {
    language: string | string[];
    /** Show the output in the code block frame, with its header and buttons. */
    frame?: boolean;
    render(options: CodeOptions): string | null;
  }[];
}
interface ControlsConfig {
  code?: boolean | {
    copy?: boolean;
    download?: boolean;
  };
}
interface HtmlOptions {
  /** CJK-friendly emphasis. See `HtmlSessionOptions.cjk`. */
  cjk?: boolean;
  /** Math as SVG. See `HtmlSessionOptions.math`. */
  math?: boolean;
  /** See `HtmlSessionOptions.singleTilde`. */
  singleTilde?: boolean;
  /** See `HtmlSessionOptions.windowsPaths`. */
  windowsPaths?: boolean;
  /** See `HtmlSessionOptions.codeMeta`. */
  codeMeta?: boolean;
  /** See `HtmlSessionOptions.sourcePositions`. */
  sourcePositions?: boolean;
  /** See `HtmlSessionOptions.directives`. */
  directives?: readonly string[];
  components?: Components;
  plugins?: PluginConfig;
  controls?: boolean | ControlsConfig;
  lineNumbers?: boolean;
  allowedElements?: string[];
  disallowedElements?: string[];
  unwrapDisallowed?: boolean;
  urlTransform?: (url: string, key: 'href' | 'src') => string | null | undefined;
  idPrefix?: string;
}
//#endregion
export { CodeOptions as a, HtmlOptions as c, CodeHighlighterSession as i, MermaidPlugin as l, CodeHighlightUpdate as n, Components as o, CodeHighlighterPlugin as r, ControlsConfig as s, AnimateOptions as t, PluginConfig as u };
//# sourceMappingURL=types-PrTbb3R6.d.ts.map