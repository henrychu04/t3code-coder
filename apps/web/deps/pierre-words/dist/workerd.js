import { createHtmlSession, init, renderToAnsi, renderToHtml } from "./core.js";
import wasmModule from "./words.wasm";
//#region lib/workerd.ts
init(wasmModule);
//#endregion
export { createHtmlSession, init, renderToAnsi, renderToHtml };

//# sourceMappingURL=workerd.js.map