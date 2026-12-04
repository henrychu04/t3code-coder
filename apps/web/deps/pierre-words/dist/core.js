//#region lib/core.ts
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { ignoreBOM: true });
const pageSize = 65536;
const inputAt = 4 * pageSize;
const maxInput = 2 ** 30 - inputAt - pageSize;
const idPrefixAt = 61440;
const idPrefixRoom = 4096;
const directiveName = /^[A-Za-z][A-Za-z0-9_-]{0,254}$/;
/**
* The parser extensions an option set turns on: control byte 31 in the low
* byte, and control bytes 34-35 above it (leadingWhitespace in bits 0-13,
* autolinkBoundaries in bit 14, texDelimiters in bit 15).
*/
function extensionFlags(options) {
	const lw = options?.leadingWhitespace;
	return (lw === true ? 256 : typeof lw === "object" ? (1 + Math.min(Math.max(Math.trunc(lw.indent) || 0, 0), 16382)) * 256 : 0) + (options?.autolinkBoundaries === true ? 1 << 22 : 0) + (options?.texDelimiters === true ? 1 << 23 : 0) + ((options?.cjk === true ? 1 : 0) | (options?.math === true ? 2 : 0) | (options?.singleTilde === false ? 4 : 0) | (options?.windowsPaths === true ? 8 : 0) | (options?.codeMeta === true ? 16 : 0) | (options?.sourcePositions === true ? 32 : 0) | (options?.escapeHtml === true ? 128 : 0));
}
/** The directive names that can match, one per line. */
function directiveKey(directives) {
	if (directives === void 0 || directives.length === 0) return "";
	return directives.filter((name) => directiveName.test(name)).join("\n");
}
function utf8Length(value) {
	let n = value.length;
	for (let i = 0; i < value.length; i++) {
		const c = value.charCodeAt(i);
		if (c >= 128) {
			if (c < 2048) n++;
			else if ((c & 64512) === 55296 && i + 1 < value.length && (value.charCodeAt(i + 1) & 64512) === 56320) {
				n += 2;
				i++;
			} else n += 2;
		}
	}
	return n;
}
const delta = Symbol.for("@pierre/words/stream-delta/v1");
const format = Symbol.for("@pierre/words/html-format/v1");
const paragraphSyntax = /[\u0000-\u001f"&<>@\\[\]`*_~:\uD800-\uDFFF]/u;
/** Escape appended fence text exactly as the Wasm text writer does. */
function escapeCode(value) {
	return value.replace(/[&"<>]/g, (character) => {
		switch (character) {
			case "&": return "&amp;";
			case "\"": return "&quot;";
			case "<": return "&lt;";
			default: return "&gt;";
		}
	});
}
/**
* A possible closing fence must go through the full block parser: a finished
* line that closes the fence, or a last line that can still grow into one.
*/
function fenceMayClose(input, previousLength, line, marker, count) {
	for (;;) {
		let at = line;
		while (at < line + 3 && input.charCodeAt(at) === 32) at++;
		const run = at;
		while (input.charCodeAt(at) === marker) at++;
		if (at > run) {
			const length = at - run;
			let code = input.charCodeAt(at);
			while (code === 32 || code === 9) code = input.charCodeAt(++at);
			if (at === input.length || code === 10 && length >= count) return true;
		}
		const end = input.indexOf("\n", Math.max(line, previousLength));
		if (end < 0) return false;
		line = end + 1;
	}
}
var Renderer = class {
	memory;
	wasmRender;
	buffer;
	dv;
	pages;
	idPrefix = "";
	idPrefixLength = 0;
	directives = "";
	directivesLength = 0;
	constructor(wasmModule) {
		const instance = new WebAssembly.Instance(wasmModule, {});
		this.memory = instance.exports.memory;
		this.wasmRender = instance.exports.render;
		instance.exports.seed(Math.random() * 2 ** 32 >>> 0);
		this.bindMemory();
	}
	render(input, mode, options) {
		if (typeof input !== "string" && !(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) throw new TypeError("input must be a string, Uint8Array, or ArrayBuffer");
		let inputLength;
		if (typeof input === "string") {
			let written = 0;
			for (let read = 0; read < input.length;) {
				let end = Math.min(read + 16384, input.length);
				if (end < input.length && (input.charCodeAt(end - 1) & 64512) === 55296) end--;
				this.grow(Math.min(written + (end - read) * 3, maxInput + 1) + 8192);
				const next = enc.encodeInto(end - read === input.length ? input : input.slice(read, end), this.buffer.subarray(inputAt + written, inputAt + maxInput + 1));
				written += next.written;
				if (next.read < end - read || written > maxInput) throw tooLarge();
				read = end;
			}
			inputLength = written;
		} else {
			if (input instanceof ArrayBuffer) input = new Uint8Array(input);
			if (input.length > maxInput) throw tooLarge();
			if (input.buffer === this.memory.buffer) input = input.slice();
			this.grow(input.length + 8192);
			this.buffer.set(input, inputAt);
			inputLength = input.length;
		}
		this.dv.setUint8(0, mode);
		this.dv.setUint8(1, (options?.frontmatter === true ? 1 : 0) | (options?.skipHtml === true ? 2 : 0) | (options?.boundary === true ? 8 : 0) | (mode === 1 && typeof input !== "string" ? 32 : 0) | (options?.incomplete === true ? 64 : 0));
		const directives = directiveKey(options?.directives);
		if (directives !== this.directives) {
			const bytes = directives === "" ? [] : directives.split("\n").map((name) => enc.encode(name));
			const length = bytes.reduce((sum, name) => sum + name.length + 1, 0);
			if (length + this.idPrefixLength > idPrefixRoom) throw new RangeError(`idPrefix and directives exceed ${idPrefixRoom} bytes of UTF-8`);
			let at = 65536 - length;
			for (const name of bytes) {
				this.buffer[at++] = name.length;
				this.buffer.set(name, at);
				at += name.length;
			}
			this.directives = directives;
			this.directivesLength = length;
		}
		this.dv.setUint16(32, this.directivesLength, true);
		const ext = extensionFlags(options);
		this.dv.setUint8(31, ext & 255 | (this.directivesLength === 0 ? 0 : 64));
		this.dv.setUint16(34, ext >>> 8, true);
		this.dv.setUint32(44, options?.sourceOffset ?? 0, true);
		this.dv.setUint32(2, inputLength, true);
		const format = options?.format;
		this.dv.setUint16(26, format?.flags ?? 0, true);
		if (format !== void 0) {
			if (format.idPrefix !== this.idPrefix) {
				const { read, written } = enc.encodeInto(format.idPrefix, this.buffer.subarray(idPrefixAt, 65536 - this.directivesLength));
				if (read < format.idPrefix.length) {
					this.idPrefix = "";
					this.idPrefixLength = 0;
					throw new RangeError(`idPrefix exceeds ${idPrefixRoom} bytes of UTF-8`);
				}
				this.idPrefix = format.idPrefix;
				this.idPrefixLength = written;
			}
			this.dv.setUint16(28, this.idPrefixLength, true);
		}
		this.dv.setUint32(22, options?.width != null && options.width > 0 ? Math.min(options.width, 4096) : 0, true);
		this.buffer.fill(0, inputAt + inputLength, inputAt + inputLength + 32);
		try {
			this.wasmRender();
		} finally {
			if (this.buffer.byteLength === 0) this.bindMemory();
		}
		const outStart = this.dv.getUint32(6, true);
		const outLength = this.dv.getUint32(10, true);
		const metaStart = this.dv.getUint32(14, true);
		const metaLength = this.dv.getUint32(18, true);
		const ret = { output: this.buffer.subarray(outStart, outStart + outLength) };
		if (metaStart !== 0) ret.meta = this.buffer.subarray(metaStart, metaStart + metaLength);
		return ret;
	}
	grow(len) {
		const needed = inputAt / pageSize + Math.ceil(len / pageSize);
		if (needed > this.pages) {
			this.memory.grow(needed - this.pages);
			this.bindMemory();
		}
	}
	bindMemory() {
		if (this.buffer?.buffer === this.memory.buffer) return;
		this.pages = this.memory.buffer.byteLength / pageSize;
		this.buffer = new Uint8Array(this.memory.buffer);
		this.dv = new DataView(this.memory.buffer);
	}
};
let shared;
const tooLarge = () => /* @__PURE__ */ new RangeError(`input exceeds ${maxInput} bytes of UTF-8`);
function init(wasmModule) {
	return shared = new Renderer(wasmModule);
}
function renderToHtml(input, options) {
	const { output, meta } = shared.render(input, 0, options);
	if (options?.frontmatter !== true) return output;
	return [meta != null ? JSON.parse(dec.decode(meta)) : null, output];
}
function renderToAnsi(input, options) {
	return shared.render(input, 1, {
		width: options?.width,
		cjk: options?.cjk,
		math: options?.math
	}).output;
}
/**
* Render a growing string to HTML. A session keeps completed HTML and reparses
* only the unfinished end.
*/
function createHtmlSession() {
	let previous = "";
	let stable = "";
	let offset = 0;
	let definitions = false;
	let incomplete;
	let extensions;
	let directives;
	let offsetBytes = 0;
	let flags;
	let idPrefix;
	let result;
	let revision = 0;
	let paragraph;
	let openFence;
	return { render(input, options) {
		if (typeof input !== "string") throw new TypeError("session input must be a string");
		const wanted = options?.incomplete === true;
		const ext = extensionFlags(options);
		const names = directiveKey(options?.directives);
		const form = options?.[format];
		const sameMode = incomplete === wanted && extensions === ext && directives === names && flags === form?.flags && idPrefix === form?.idPrefix;
		if (input === previous && sameMode && result != null) return result;
		let reset = input.length < previous.length || input.slice(0, previous.length) !== previous || !sameMode || definitions;
		if (offset !== 0 && input.charCodeAt(offset) === 65279) reset = true;
		if (!reset && paragraph !== void 0) {
			const appended = input.slice(previous.length);
			if (!paragraphSyntax.test(appended) && ((ext & 2) === 0 || !appended.includes("$")) && (!paragraph.links || !/[()]/.test(appended)) && !/www\./i.test(previous.slice(-3) + appended)) {
				let end = appended.length;
				while (appended.charCodeAt(end - 1) === 32) end--;
				const text = end === 0 ? "" : " ".repeat(paragraph.spaces) + dec.decode(enc.encode(appended.slice(0, end)));
				const context = {
					open: paragraph.open,
					body: paragraph.body + text,
					links: paragraph.links,
					spaces: end === 0 ? paragraph.spaces + appended.length : appended.length - end
				};
				let pending;
				const getPending = () => {
					if (pending === void 0) {
						pending = context.open + context.body + "</p>\n";
						context.body = pending.slice(context.open.length, -5);
					}
					return pending;
				};
				paragraph = context;
				previous = input;
				const completedHtml = stable;
				let fullHtml;
				result = {
					get html() {
						return fullHtml ??= completedHtml + getPending();
					},
					stable: completedHtml,
					addition: "",
					get pending() {
						return getPending();
					},
					reset: false,
					revision: ++revision,
					[delta]: text
				};
				return result;
			}
		}
		if (!reset && openFence !== void 0) {
			const appended = input.slice(previous.length);
			if (!/[\0\r\uD800-\uDFFF]/u.test(appended) && !fenceMayClose(input, previous.length, openFence.line, openFence.marker, openFence.count)) {
				const literal = dec.decode(enc.encode(appended));
				const escaped = escapeCode(literal);
				let body = openFence.body + escaped;
				const changed = openFence.tail + escaped;
				const ending = body === "" || input.endsWith("\n") ? "" : "\n";
				const html = changed + ending;
				const length = html.endsWith("\n") ? html.length - 1 : html.length;
				const lastStart = length === 0 ? 0 : html.lastIndexOf("\n", length - 1) + 1;
				const firstLine = openFence.firstLine;
				let lineCount = firstLine + 1;
				for (let at = html.indexOf("\n"); at >= 0; at = html.indexOf("\n", at + 1)) lineCount++;
				const lastLine = appended.lastIndexOf("\n");
				const context = {
					...openFence,
					body,
					line: lastLine < 0 ? openFence.line : previous.length + lastLine + 1,
					tail: changed.slice(lastStart),
					firstLine: Math.max(0, lineCount - 2)
				};
				const suffix = ending + openFence.suffix;
				const fence = {
					text: literal,
					replaceNewline: openFence.body !== "" && !previous.endsWith("\n"),
					firstLine,
					lineCount,
					html,
					lastLineOffset: lastStart,
					get fullHtml() {
						return body + ending;
					}
				};
				let pending;
				const getPending = () => {
					if (pending === void 0) {
						pending = context.prefix + body + suffix;
						body = pending.slice(context.prefix.length, context.prefix.length + body.length);
						context.body = body;
						context.tail = body.slice(body.length - context.tail.length);
					}
					return pending;
				};
				openFence = context;
				previous = input;
				const completedHtml = stable;
				let fullHtml;
				result = {
					get html() {
						return fullHtml ??= completedHtml + getPending();
					},
					stable: completedHtml,
					addition: "",
					get pending() {
						return getPending();
					},
					reset: false,
					revision: ++revision,
					[delta]: fence
				};
				if (flags !== void 0) result[format] = true;
				return result;
			}
		}
		let nextStable = reset ? "" : stable;
		let nextOffset = reset ? 0 : offset;
		let nextOffsetBytes = reset ? 0 : offsetBytes;
		const renderOptions = {
			skipHtml: true,
			incomplete: wanted,
			cjk: (ext & 1) !== 0,
			math: (ext & 2) !== 0,
			singleTilde: (ext & 4) === 0,
			windowsPaths: (ext & 8) !== 0,
			codeMeta: (ext & 16) !== 0,
			sourcePositions: (ext & 32) !== 0,
			escapeHtml: (ext & 128) !== 0,
			leadingWhitespace: (ext & 4194048) === 0 ? false : { indent: (ext >>> 8 & 16383) - 1 },
			autolinkBoundaries: (ext & 1 << 22) !== 0,
			texDelimiters: (ext & 1 << 23) !== 0,
			directives: options?.directives,
			sourceOffset: nextOffsetBytes,
			boundary: true,
			format: form
		};
		let tail = input.slice(nextOffset);
		let rendered = shared.render(tail, 0, renderOptions);
		if (nextOffset !== 0 && shared.dv.getUint8(30) !== 0) {
			nextStable = "";
			nextOffset = 0;
			nextOffsetBytes = 0;
			renderOptions.sourceOffset = 0;
			reset = true;
			tail = input;
			rendered = shared.render(tail, 0, renderOptions);
		}
		const html = dec.decode(rendered.output);
		definitions = shared.dv.getUint8(30) !== 0;
		const slots = shared.dv.getUint8(27) !== 0;
		const completed = definitions ? 0 : shared.dv.getUint32(36, true);
		let pending = html;
		let addition = "";
		if (completed > 0 && completed <= tail.length) {
			addition = html.slice(0, shared.dv.getUint32(40, true));
			nextStable += addition;
			if ((ext & 32) !== 0) nextOffsetBytes += utf8Length(tail.slice(0, completed));
			nextOffset += completed;
			pending = html.slice(addition.length);
		}
		stable = nextStable;
		offset = nextOffset;
		offsetBytes = nextOffsetBytes;
		previous = input;
		incomplete = wanted;
		extensions = ext;
		directives = names;
		flags = form?.flags;
		idPrefix = form?.idPrefix;
		const completedHtml = stable;
		paragraph = void 0;
		const open = form === void 0 ? "<p>" : "<p data-markdown=\"p\">";
		if (!definitions && (shared.dv.getUint8(1) & 128) === 0 && pending.startsWith(open) && pending.endsWith("</p>\n")) {
			const body = pending.slice(open.length, -5);
			let end = input.length;
			while (input.charCodeAt(end - 1) === 32) end--;
			const tail = input.slice(offset, end).trimStart();
			const word = tail.slice(tail.lastIndexOf(" ") + 1);
			if (word !== "" && !paragraphSyntax.test(tail.slice(-2)) && !/\s/.test(tail.slice(-1)) && !/[&<>@:]/.test(word) && ((ext & 2) === 0 || !word.endsWith("$")) && !/www\./i.test(word) && body.endsWith(word) && !/^(?:\d+[.)]?|[-=+# ]+)$/.test(tail) && !(tail.startsWith("[") && tail.includes("]:")) && !/[<\r\n\t\0]/.test(tail)) paragraph = {
				open,
				body,
				spaces: input.length - end,
				links: tail.includes("[")
			};
		}
		openFence = void 0;
		const suffix = form === void 0 ? "</code></pre>\n" : "\0</code></pre></div>\n";
		if (!definitions && (ext & 32) === 0 && (form === void 0 ? pending.startsWith("<pre data-markdown-incomplete><code") : pending.charCodeAt(0) === 0 && pending.charCodeAt(1) !== 48) && pending.endsWith(suffix)) {
			const firstLine = input.indexOf("\n", offset);
			const opener = input.slice(offset, firstLine);
			const last = input.charCodeAt(input.length - 1);
			if (firstLine >= offset && /^(`{3,}|~{3,})[^\r\n]*$/.test(opener) && last !== 13 && !(last >= 55296 && last <= 56319)) {
				let start = pending.indexOf(">", pending.indexOf("<code")) + 1;
				if (form !== void 0) {
					start = 0;
					for (let slot = 0; slot < 4; slot++) start = pending.indexOf("\0", start) + 1;
				}
				let body = pending.slice(start, -suffix.length);
				if (input.length > firstLine + 1 && !input.endsWith("\n")) body = body.slice(0, -1);
				const length = body.endsWith("\n") ? body.length - 1 : body.length;
				const lastStart = length === 0 ? 0 : body.lastIndexOf("\n", length - 1) + 1;
				let line = 0;
				for (let at = body.indexOf("\n"); at >= 0 && at < lastStart; at = body.indexOf("\n", at + 1)) line++;
				const source = input.slice(offset);
				const marker = opener.charCodeAt(0);
				let count = 3;
				while (opener.charCodeAt(count) === marker) count++;
				openFence = {
					prefix: pending.slice(0, start),
					suffix,
					body,
					marker,
					count,
					line: offset + Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r")) + 1,
					tail: body.slice(lastStart),
					firstLine: line
				};
			}
		}
		let fullHtml;
		result = {
			get html() {
				return fullHtml ??= completedHtml + pending;
			},
			stable: completedHtml,
			addition,
			pending,
			reset,
			revision: ++revision
		};
		if (slots) result[format] = true;
		return result;
	} };
}
//#endregion
export { createHtmlSession, init, renderToAnsi, renderToHtml };

//# sourceMappingURL=core.js.map