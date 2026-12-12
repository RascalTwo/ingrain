import { describe, expect, test } from "vitest";
import { buildCards, type Deck } from "./deck.ts";
import { matches } from "./match.ts";
import { must } from "./must.ts";
import {
  goalSettings,
  mergeEvents,
  Rating,
  Schedule,
  settingsAt,
  type ReviewEvent,
} from "./schedule.ts";

const DAY = 86_400_000;
const at = (date: string, hour = 12) =>
  new Date(`${date}T${String(hour).padStart(2, "0")}:00:00`).getTime();

describe("Schedule", () => {
  test("should schedule any id-keyed item: due first, then unseen by weight", () => {
    // GIVEN three skills, one reviewed "Again" a day ago
    const skills = [{ id: "agents" }, { id: "mcp", weight: 5 }, { id: "evals", weight: 2 }];
    const s = new Schedule({ log: [["evals", at("2026-12-10"), Rating.Again]] });
    // WHEN the next one is asked for today, and again after it is reviewed
    const first = s.next(skills, at("2026-12-11"));
    s.review("evals", Rating.Easy, at("2026-12-11"));
    // THEN the due skill leads, then the heaviest unseen one
    expect(first?.id).toBe("evals");
    expect(s.next(skills, at("2026-12-11"))?.id).toBe("mcp");
  });

  test("should fire change with the log when a review is recorded or merged, and only when it grew", () => {
    // GIVEN a schedule a host listens to
    const s = new Schedule();
    const saved: (readonly ReviewEvent[])[] = [];
    s.addEventListener("change", () => saved.push([...s.log]));
    // WHEN a review is recorded, then the same event and one more are merged in, then merged again
    const e = s.review("a::t", Rating.Good, 1000);
    expect(s.merge([e, ["b::t", 500, Rating.Hard]])).toBe(1);
    expect(s.merge([e])).toBe(0);
    // THEN two saves, the second in time order
    expect(saved).toEqual([[e], [["b::t", 500, Rating.Hard], e]]);
  });

  test("should drop malformed saved events", () => {
    const s = new Schedule({ log: [["a", 1, 3], ["b", "x", 3], "junk", ["c", 2]] });
    expect(s.log).toEqual([["a", 1, 3]]);
  });

  test("should count items first reviewed since a time", () => {
    const s = new Schedule({
      log: [
        ["a", 1, 3],
        ["a", 20, 3],
        ["b", 15, 3],
      ],
    });
    expect(s.introducedSince(10)).toBe(1);
  });
});

describe("goal and FSRS settings", () => {
  const goal = { retention: 0.95, by: at("2027-03-01", 9) };

  test("should add nothing without a goal or once its time has passed", () => {
    expect(goalSettings(at("2026-12-11"))).toEqual({});
    expect(goalSettings(at("2027-03-01", 10), goal)).toEqual({});
  });

  test("should ask for the goal's retention and cap intervals at the whole days left", () => {
    expect(goalSettings(at("2026-12-01", 9), goal)).toEqual({
      request_retention: 0.95,
      maximum_interval: 90,
    });
    expect(goalSettings(at("2027-02-28", 20), goal).maximum_interval).toBe(1);
  });

  test("should keep an Easy review the evening before from landing after the goal", () => {
    // ts-fsrs would put Easy 3 days out even with a 1-day maximum interval
    const s = new Schedule({ log: [["c", at("2027-02-28", 20), Rating.Easy]], goal });
    expect(+must(s.states().get("c")).due).toBe(goal.by);
  });

  test("should never schedule an item past the goal's time", () => {
    // GIVEN an item answered Easy again and again in the months before the goal
    const log: ReviewEvent[] = [];
    for (let d = 0; d < 6; d++) log.push(["c", at("2026-12-01") + d * 10 * DAY, Rating.Easy]);
    const due = (s: Schedule) => +must(s.states().get("c")).due;
    // THEN with the goal set it is due before then; without it, long after
    expect(due(new Schedule({ log, goal }))).toBeLessThanOrEqual(goal.by);
    expect(due(new Schedule({ log }))).toBeGreaterThan(goal.by);
  });

  test("should pass the host's FSRS settings through, the goal's winning while it is ahead", () => {
    const own = settingsAt({ request_retention: 0.8, maximum_interval: 3 }, goal);
    expect(own(at("2026-12-01"))).toMatchObject({ enable_fuzz: true, request_retention: 0.95 });
    expect(own(at("2027-04-01"))).toEqual({
      enable_fuzz: true,
      request_retention: 0.8,
      maximum_interval: 3,
    });
    // a function of time lets a host do anything time-dependent, a ramp for instance
    expect(settingsAt((ts) => ({ maximum_interval: ts > 5 ? 2 : 9 }))(6).maximum_interval).toBe(2);
    // and it reaches the schedule: a lower requested retention spaces reviews out further
    const log: ReviewEvent[] = [
      ["c", 0, Rating.Good],
      ["c", 3 * DAY, Rating.Good],
    ];
    const due = (r: number) =>
      +must(new Schedule({ log, fsrs: { request_retention: r } }).states().get("c")).due;
    expect(due(0.7)).toBeGreaterThan(due(0.95));
  });
});

describe("mergeEvents", () => {
  test("should union by content and keep time order", () => {
    const log: ReviewEvent[] = [["a", 2, 3]];
    expect(
      mergeEvents(log, [
        ["a", 2, 3],
        ["b", 1, 1],
        ["b", 1, 1],
      ]),
    ).toBe(1);
    expect(log).toEqual([
      ["b", 1, 1],
      ["a", 2, 3],
    ]);
  });
});

describe("cards and matching", () => {
  test("should make a card per note × template whose fields are there, keyed <note>::<template>", () => {
    const deck: Deck = {
      id: "d",
      name: "D",
      templates: [
        { id: "name", name: "", front: "", back: "", answerField: "name", requires: ["name"] },
        { id: "face", name: "", front: "", back: "", answerField: "name", requires: ["photo"] },
      ],
      notes: [{ id: "n1", fields: { name: "Ada" } }],
    };
    expect(buildCards(deck).map((c) => c.id)).toEqual(["n1::name"]);
  });

  test("should accept the nearest answer of the closed set only", () => {
    const set = ["Matt Vincent", "Molly Vincent", "Akrem Saed"];
    expect(matches("ock rem sod", "Akrem Saed", set)).toBe(true);
    expect(matches("Molly Vincent", "Matt Vincent", set)).toBe(false);
    expect(matches("zzzzzzzzzzzz", "Akrem Saed", set)).toBe(false);
  });
});
