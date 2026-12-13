import { describe, expect, test } from "bun:test";
import { createStarPainter } from "./painter";

function settle(painter: ReturnType<typeof createStarPainter>): number {
  for (let frame = 1; frame <= 180; frame += 1) {
    if (!painter.advance(1 / 60)) return frame;
  }

  return Number.POSITIVE_INFINITY;
}

describe("star painter", () => {
  test("starts settled and settles after a pulse", () => {
    const painter = createStarPainter();
    expect(painter.advance(1 / 60)).toBe(false);

    painter.pulse();
    expect(painter.advance(1 / 60)).toBe(true);
    expect(settle(painter)).toBeLessThan(180);
  });

  test("settles after sustained input", () => {
    const painter = createStarPainter();

    for (let pulse = 0; pulse < 500; pulse += 1) {
      painter.pulse();
      painter.advance(1 / 60);
    }

    expect(settle(painter)).toBeLessThan(180);
  });

  test("bounds rendering work during sustained input", () => {
    const painter = createStarPainter();
    let fills = 0;
    const context: Partial<CanvasRenderingContext2D> = {
      beginPath() {},
      moveTo() {},
      quadraticCurveTo() {},
      fill() {
        fills += 1;
      },
    };

    for (let pulse = 0; pulse < 400; pulse += 1) painter.pulse();
    painter.advance(1 / 60);
    painter.paint(context as CanvasRenderingContext2D, 320, 40, "#facc15");

    expect(fills).toBeGreaterThan(0);
    expect(fills).toBeLessThanOrEqual(48);
  });
});
