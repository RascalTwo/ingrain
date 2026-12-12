// A minimal external host: everything here is what a site embedding Ingrain writes itself.
import { Schedule } from "@rascaltwo/ingrain";
import "@rascaltwo/ingrain/element";
import deck from "../../src/demo-deck.json";

const DAY = 86_400_000;
const key = `demo:${deck.id}:log`;
// The goal: 95% retained three days from now (a real host would let the learner pick the time).
const by = new Date(Date.now() + 3 * DAY).setHours(9, 0, 0, 0);
const schedule = new Schedule({
  log: JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[],
  goal: { retention: 0.95, by },
});
const drill = document.querySelector("ingrain-drill");
const list = document.querySelector("#scheduled");
if (!drill || !list) throw new Error("the page is missing its drill");

const days = (ms: number) => Math.max(0, Math.round((ms - Date.now()) / DAY));
const draw = () => {
  list.replaceChildren(
    ...[...schedule.states()].map(([id, s]) => {
      const li = document.createElement("li");
      li.textContent = `${id}: due in ${days(+s.due)} days`;
      return li;
    }),
  );
};
document.querySelector("#goal")!.textContent =
  `Goal: retain 95% by ${new Date(by).toLocaleString()} (${days(by)} days). Nothing is scheduled past it.`;

// The library never stores anything: the host saves the log whenever it grows.
drill.addEventListener("change", () => {
  localStorage.setItem(key, JSON.stringify(schedule.log));
  draw();
});
drill.schedule = schedule;
drill.deck = deck;
draw();
