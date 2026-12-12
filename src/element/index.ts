// @rascaltwo/ingrain/element: the web component. Importing this module registers <ingrain-drill>.
import { IngrainDrill } from "./drill.ts";

export { IngrainDrill, theme } from "./drill.ts";

if (!customElements.get("ingrain-drill")) customElements.define("ingrain-drill", IngrainDrill);

declare global {
  interface HTMLElementTagNameMap {
    "ingrain-drill": IngrainDrill;
  }
}
