// @rascaltwo/ingrain/element: the web component. Importing this module registers <ingrain-drill>.
import { IngrainDrill } from "./drill.js";
export { IngrainDrill, theme } from "./drill.js";
if (!customElements.get("ingrain-drill"))
    customElements.define("ingrain-drill", IngrainDrill);
//# sourceMappingURL=index.js.map