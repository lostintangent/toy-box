import { describe, expect, test } from "bun:test";
import { createToyBots, type Ink, type Point } from "./bots";

const sender: Ink = { color: "#e8864a", home: { x: 0, y: 16 }, drift: { x: 0, y: -25 } };
const below: Ink = { ...sender, home: { x: 0, y: 26 }, drift: { x: 0, y: -44 } };
const above: Ink = { color: "#22d3ee", home: { x: 0, y: -26 }, drift: { x: 0, y: 44 } };
const dispatch = [-1, 1].map((side) => ({
  color: sender.color,
  home: { x: side * 36, y: 4 },
  drift: { x: side * 56, y: -40 },
}));

function scene(options: Partial<Parameters<typeof createToyBots>[0]> = {}) {
  return createToyBots({ inks: [sender], reaction: "part", random: () => 0.25, ...options });
}

describe("Toy bots", () => {
  test("a session bot looks up at its idea, follows a pointer instead, then settles back", () => {
    const session = scene();
    const [idle] = session.advance(0, null).bots;
    expect(idle!.color).toBe(sender.color);
    expect(idle!.gaze).toEqual({ x: 0, y: 0 });
    const idea = session.advance(2.5, null);
    expect(idea.bulb!.light).toBeGreaterThan(0);
    expect(idea.bots[0]!.gaze.x).toBeGreaterThan(0);
    expect(idea.bots[0]!.gaze.y).toBeLessThan(0);
    const [left] = session.advance(0.5, { x: -60, y: 40 }).bots;
    expect(left!.x).toBeLessThan(-5);
    expect(left!.gaze.x).toBeLessThan(0);
    expect(left!.gaze.y).toBeGreaterThan(0);
    const [released] = session.advance(2, null).bots;
    expect(released!.x).toBeCloseTo(0);
    expect(released!.gaze.x).toBeCloseTo(0);
    expect(released!.gaze.y).toBeCloseTo(0);
  });

  test("the channel partners face one another even if their inks match", () => {
    const channel = scene({ inks: [below, { ...above, color: sender.color }], reaction: "stir" });
    const [left, right] = channel.advance(0, null).bots;
    expect(left!.x).toBeLessThan(right!.x);
    expect(left!.y).toBeGreaterThan(right!.y);
    expect(left!.gaze.x).toBeGreaterThan(0);
    expect(right!.gaze.x).toBeLessThan(0);
  });

  test("ink rises in a session and flows together in a channel", () => {
    for (const s of [scene(), scene({ inks: [below, above], reaction: "stir" })]) {
      const start = s.advance(0, null).stars.map((star) => star.y);
      const end = s.advance(2, null).stars;
      for (const [i, f] of end.entries()) {
        expect(Math.sign(f.y - start[i]!)).toBe(Math.sign(f.ink.drift.y));
      }
    }
  });

  test("the pointer parts session ink, stirs channel ink and leaves no permanent wake", () => {
    const pointer: Point = { x: 20, y: 10 };
    for (const reaction of ["part", "stir"] as const) {
      const inks = reaction === "part" ? [sender] : [below, above];
      const control = scene({ inks, reaction });
      const touched = scene({ inks, reaction });
      const a = control.advance(0.4, null).stars[0]!;
      const b = touched.advance(0.4, pointer).stars[0]!;
      const dx = a.x - pointer.x;
      const dy = a.y - pointer.y;
      const away = (b.x - a.x) * dx + (b.y - a.y) * dy;
      const around = (b.y - a.y) * dx - (b.x - a.x) * dy;
      if (reaction === "part") expect(away).toBeGreaterThan(Math.abs(around));
      else expect(around).toBeGreaterThan(Math.abs(away));
      expect(touched.advance(2, null).stars[0]!.x).toBeCloseTo(
        control.advance(2, null).stars[0]!.x,
      );
    }
  });

  test("one Inbox bot watches the agent rocket cross both routes and looks away to follow a pointer", () => {
    const inbox = scene({ inks: dispatch, rocketColor: above.color });
    const start = inbox.advance(1.7, null);
    expect(start.bots).toHaveLength(1);
    expect(start.rocket!.color).toBe(above.color);
    expect(start.rocket!.x).toBeLessThan(-100);
    expect(start.bots[0]!.gaze.x).toBeLessThan(0);
    const end = inbox.advance(2, null);
    expect(end.rocket!.x).toBeGreaterThan(100);
    expect(end.bots[0]!.gaze.x).toBeGreaterThan(0);
    expect(inbox.advance(0.17, { x: -100, y: 0 }).bots[0]!.gaze.x).toBeLessThan(0);
    expect(inbox.advance(0.5, null).rocket).toBeNull();
    expect(inbox.advance(3.1, null).rocket).not.toBeNull();
  });
});
