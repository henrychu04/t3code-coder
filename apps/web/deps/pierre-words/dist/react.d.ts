import { t as defaultUrlTransform } from "./utils-CuU0rIhc.js";
import { a as CodeOptions, c as HtmlOptions, i as CodeHighlighterSession, l as MermaidPlugin, n as CodeHighlightUpdate, o as Components, r as CodeHighlighterPlugin, s as ControlsConfig, t as AnimateOptions, u as PluginConfig } from "./types-PrTbb3R6.js";
import { HTMLAttributes, ReactNode } from "react";
//#region react/react.d.ts
interface MarkdownProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'>, HtmlOptions {
  children?: string;
  mode?: 'streaming' | 'static';
  isAnimating?: boolean;
  animated?: boolean | AnimateOptions;
  parseIncompleteMarkdown?: boolean;
  caret?: 'block' | 'circle';
  onAnimationStart?: () => void;
  onAnimationEnd?: () => void;
}
/** React owns the container, and `createDomRenderer` owns its content. */
declare function Markdown({ children, mode, isAnimating, animated, parseIncompleteMarkdown, components, plugins, cjk, math, singleTilde, windowsPaths, codeMeta, sourcePositions, directives, controls, lineNumbers, caret, allowedElements, disallowedElements, unwrapDisallowed, urlTransform, idPrefix, onAnimationStart, onAnimationEnd, ...props }: MarkdownProps): ReactNode;
//#endregion
export { type AnimateOptions, type CodeHighlightUpdate, type CodeHighlighterPlugin, type CodeHighlighterSession, type CodeOptions, type Components, type ControlsConfig, type HtmlOptions, Markdown, MarkdownProps, type MermaidPlugin, type PluginConfig, defaultUrlTransform };
//# sourceMappingURL=react.d.ts.map