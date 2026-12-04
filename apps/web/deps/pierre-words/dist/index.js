import { createHtmlSession, init, renderToAnsi, renderToHtml } from "./core.js";
import wasmBytes from "./words.wasm.mjs";
//#region lib/index.ts
init(new WebAssembly.Module(wasmBytes));
//#endregion
export { createHtmlSession, init, renderToAnsi, renderToHtml };

//# sourceMappingURL=index.js.map