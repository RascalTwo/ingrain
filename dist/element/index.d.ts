import { IngrainDrill } from "./drill.ts";
export { IngrainDrill, theme } from "./drill.ts";
declare global {
    interface HTMLElementTagNameMap {
        "ingrain-drill": IngrainDrill;
    }
}
