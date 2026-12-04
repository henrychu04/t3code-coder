"use client";
import { n as createHtmlRenderer, r as defaultUrlTransform, t as createDomRenderer } from "./dom-BlhlRKGv.js";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { jsx } from "react/jsx-runtime";
//#region react/react.tsx
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
const subscribe = () => () => {};
/** React owns the container, and `createDomRenderer` owns its content. */
function Markdown({ children = "", mode = "streaming", isAnimating = false, animated = false, parseIncompleteMarkdown = true, components, plugins, cjk, math, singleTilde, windowsPaths, codeMeta, sourcePositions, directives, controls = true, lineNumbers = true, caret, allowedElements, disallowedElements, unwrapDisallowed, urlTransform, idPrefix, onAnimationStart, onAnimationEnd, ...props }) {
	const id = useId();
	const root = useRef(null);
	const renderer = useRef(void 0);
	const hydrated = useSyncExternalStore(subscribe, () => true, () => false);
	const options = {
		components,
		plugins,
		cjk,
		math,
		singleTilde,
		windowsPaths,
		codeMeta,
		sourcePositions,
		directives,
		controls,
		lineNumbers,
		allowedElements,
		disallowedElements,
		unwrapDisallowed,
		urlTransform,
		idPrefix: idPrefix ?? `${id}-`
	};
	const active = mode === "streaming" && isAnimating;
	const incomplete = active && parseIncompleteMarkdown;
	const [initial] = useState(() => {
		const initial = createHtmlRenderer(options);
		try {
			return {
				markup: { __html: initial.render(children, incomplete, active).html },
				options,
				formatter: initial
			};
		} finally {
			initial.dispose();
		}
	});
	useIsomorphicLayoutEffect(() => {
		if (root.current === null) return;
		renderer.current ??= createDomRenderer(root.current, initial.options, initial.formatter);
		renderer.current.connect();
		return () => renderer.current?.disconnect();
	}, [initial]);
	useIsomorphicLayoutEffect(() => {
		renderer.current?.configure(options);
		renderer.current?.update(children, incomplete, active, hydrated ? animated : false, caret);
	});
	const callbacks = useRef({
		onAnimationStart,
		onAnimationEnd
	});
	useEffect(() => {
		callbacks.current = {
			onAnimationStart,
			onAnimationEnd
		};
	}, [onAnimationStart, onAnimationEnd]);
	useEffect(() => {
		if (!active) return;
		callbacks.current.onAnimationStart?.();
		return () => callbacks.current.onAnimationEnd?.();
	}, [active]);
	return /* @__PURE__ */ jsx("div", {
		...props,
		ref: root,
		"data-markdown": "root",
		"data-streaming": active || void 0,
		dangerouslySetInnerHTML: initial.markup
	});
}
//#endregion
export { Markdown, defaultUrlTransform };

//# sourceMappingURL=react.js.map