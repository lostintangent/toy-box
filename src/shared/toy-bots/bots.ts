/** Toy bots and the ink around them, in CSS pixels from the center of the canvas. */
export type Point = { x: number; y: number };
export type Ink = { color: string; home: Point; drift: Point };
/** Part the stars around one bot, or stir the inks of two bots in conversation. */
export type Reaction = "part" | "stir";

type Bot = Point & {
  color: string;
  scale: number;
  gaze: Point;
  blink: number;
};

type Palette = Record<"card" | "muted" | "edge" | "visor" | "smile" | "bulb", string>;
type Bulb = Point & { alpha: number; light: number };
type Rocket = Point & { angle: number; color: string };

const MOMENT_SECONDS = 2.4;
const REST_SECONDS = 3;
const TAU = Math.PI * 2;
const clamp = (v: number) => Math.max(-1, Math.min(1, v));

export function createToyBots({
  inks,
  reaction,
  rocketColor,
  random = Math.random,
}: {
  inks: readonly Ink[];
  reaction: Reaction;
  rocketColor?: string;
  random?: () => number;
}) {
  const pair = reaction === "stir";
  const sender = inks[0]!;
  const bots: Bot[] = (pair ? inks : [sender]).map(({ color }) => ({
    color,
    x: 0,
    y: 0,
    gaze: { x: 0, y: 0 },
    blink: 0,
    scale: pair ? 0.78 : rocketColor ? 0.85 : 0.94,
  }));
  const stars = inks.flatMap((ink) =>
    Array.from({ length: 12 }, (_, i) => ({
      ink,
      side: i % 2 ? 1 : -1,
      offset: random() * 45,
      phase: random() * TAU,
      progress: random(),
      life: 4 + random() * 4,
      radius: 2.5 + random() * 3.5,
      pushX: 0,
      pushY: 0,
      x: 0,
      y: 0,
      alpha: 0,
    })),
  );
  let time = 0;
  let rocket: Rocket | null = null;
  let bulb: Bulb | null = null;
  let nextMoment = 1.5;
  const pointer = { x: 0, y: 0 };
  let presence = 0;

  function advance(elapsed: number, target: Point | null) {
    time += elapsed;
    const ease = time === 0 ? 1 : 1 - Math.exp(-elapsed / 0.14);
    if (target) {
      pointer.x = target.x;
      pointer.y = target.y;
    }
    presence += ((target ? 1 : 0) - presence) * ease;

    if (!pair && time >= nextMoment) {
      const progress = (time - nextMoment) / MOMENT_SECONDS;
      if (progress >= 1) {
        rocket = null;
        bulb = null;
        nextMoment = time + REST_SECONDS;
      } else if (rocketColor) {
        rocket = {
          x: 364 * (progress - 0.5),
          y: -7 + 30 * Math.cos(progress * TAU),
          angle: -0.46 * Math.sin(progress * TAU),
          color: rocketColor,
        };
      } else {
        // Glance up first, then let the bulb flicker on and float away.
        const rise = Math.max(0, Math.min(1, (progress - 0.08) * 8));
        const fade = Math.min(1, (1 - progress) * 5);
        const flicker = Math.max(0, 1 - Math.abs(progress - 0.32) * 24);
        bulb = {
          x: 46,
          y: -12 - 10 * rise - 14 * (1 - fade),
          alpha: rise * fade,
          light: Math.max(0, Math.min(1, (progress - 0.2) * 12) - 0.4 * flicker) * fade,
        };
      }
    }

    for (const [index, bot] of bots.entries()) {
      const direction = pair ? (index === 0 ? 1 : -1) : 0;
      const x = -direction * (38 + 5 * Math.sin(time * 1.1));
      const y =
        (pair ? direction * 19 : sender.home.y) + 3 * Math.sin(time * 1.8 + index * Math.PI);
      const dx = pointer.x - x;
      const dy = pointer.y - y;
      const reach = presence * Math.exp(-(dx * dx + dy * dy) / 9800);
      const look = target ?? rocket ?? bulb;
      const aimX = look ? clamp((look.x - x) / 82) : direction * 0.5;
      const aimY = look ? clamp((look.y - y) / 58) : -direction * 0.17;
      bot.gaze.x += (aimX - bot.gaze.x) * ease;
      bot.gaze.y += (aimY - bot.gaze.y) * ease;
      bot.x += (x + (pair ? 8 : 18) * reach * clamp(dx / 55) - bot.x) * ease;
      bot.y += (y + 9 * reach * clamp(dy / 40) - bot.y) * ease;
      bot.blink = Math.max(0, 1 - Math.abs(((time + index * 1.2) % 4.1) - 2.7) * 9);
    }

    for (const star of stars) {
      star.progress = (star.progress + elapsed / star.life) % 1;
      const { home, drift } = star.ink;
      const along = star.progress - 0.5;
      const x =
        home.x + star.side * (26 + star.offset) + along * drift.x + 8 * Math.sin(time + star.phase);
      const y =
        home.y +
        along * drift.y +
        23 * Math.cos(star.phase) +
        5 * Math.sin(time * 1.3 + star.phase);
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const strength = presence * Math.exp(-(dx * dx + dy * dy) / 2500);
      const wake = rocket ? Math.exp(-((x - rocket.x) ** 2 + (y - rocket.y) ** 2) / 1000) : 0;
      star.pushX += ((pair ? -dy : dx) * strength - star.pushX) * ease;
      star.pushY +=
        ((pair ? dx : dy) * strength + (rocket ? (y - rocket.y) * wake : 0) - star.pushY) * ease;
      star.x = x + star.pushX;
      star.y = y + star.pushY;
      const twinkle = 0.56 + 0.26 * Math.sin(2 * time + star.phase);
      const sparkle = bulb && star.side > 0 && y < 8 ? 0.42 * bulb.light : 0;
      star.alpha =
        Math.sin(star.progress * Math.PI) * Math.min(1, twinkle + 0.18 * strength + sparkle);
    }
    return { bots, stars, rocket, bulb };
  }

  function paint(ctx: CanvasRenderingContext2D, width: number, height: number, palette: Palette) {
    ctx.save();
    ctx.translate(width / 2, height / 2);
    for (const { x, y, ink, radius, alpha } of stars) {
      const edge = Math.min(width / 2 - Math.abs(x), height / 2 - Math.abs(y));
      if (edge <= 0) continue;
      ctx.globalAlpha = alpha * Math.min(1, edge / 12);
      ctx.fillStyle = ink.color;
      ctx.beginPath();
      const r = radius * (0.65 + 0.5 * alpha);
      ctx.moveTo(x, y - r);
      ctx.quadraticCurveTo(x + r * 0.15, y - r * 0.15, x + r, y);
      ctx.quadraticCurveTo(x + r * 0.15, y + r * 0.15, x, y + r);
      ctx.quadraticCurveTo(x - r * 0.15, y + r * 0.15, x - r, y);
      ctx.quadraticCurveTo(x - r * 0.15, y - r * 0.15, x, y - r);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (const bot of bots) paintBot(ctx, bot, palette, bulb?.light ?? 0);
    if (bulb) paintBulb(ctx, bulb, palette);
    if (rocket) paintRocket(ctx, rocket, sender.color, palette, time);
    ctx.restore();
  }
  // A complete resting pose on the first paint, including under reduced motion.
  advance(0, null);
  return { advance, paint };
}

function paintRocket(
  ctx: CanvasRenderingContext2D,
  rocket: Rocket,
  exhaust: string,
  palette: Palette,
  time: number,
) {
  ctx.translate(rocket.x, rocket.y);
  ctx.rotate(rocket.angle);
  ctx.fillStyle = rocket.color;
  ctx.fill(new Path2D("M-1 -4L-12 -11 -10 0 -12 11 -1 4Z"));
  ctx.fillStyle = palette.card;
  ctx.strokeStyle = rocket.color;
  ctx.lineWidth = 1.6;
  ctx.fillRect(-9, -5, 15, 10);
  ctx.strokeRect(-9, -5, 15, 10);
  ctx.fillStyle = rocket.color;
  ctx.beginPath();
  ctx.arc(0, 0, 2.6, 0, TAU);
  ctx.fill();
  ctx.fill(new Path2D("M6 -5.8Q12 -4 16 0Q12 4 6 5.8Z"));
  ctx.fillStyle = exhaust;
  ctx.beginPath();
  ctx.moveTo(-12, -2.7);
  ctx.lineTo(-20 + Math.sin(time * 18), 0);
  ctx.lineTo(-12, 2.7);
  ctx.fill();
}

function paintBulb(ctx: CanvasRenderingContext2D, bulb: Bulb, palette: Palette) {
  const { x, y, alpha, light } = bulb;
  ctx.translate(x, y);
  ctx.rotate(0.25);
  ctx.scale(alpha, alpha);
  ctx.fillStyle = palette.bulb;
  ctx.globalAlpha = light * 0.1;
  ctx.beginPath();
  ctx.arc(0, 0, 18, 0, TAU);
  ctx.fill();
  ctx.lineCap = "round";
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = palette.bulb;
  ctx.globalAlpha = light;
  ctx.stroke(new Path2D("M-12 0h-4 M-9 -9l-3 -3 M0 -12v-4 M9 -9l3 -3 M12 0h4"));
  ctx.globalAlpha = alpha;
  const glass = new Path2D("M-4 9C-4 6-8 5-8 0a8 8 0 0 1 16 0C8 5 4 6 4 9Z");
  ctx.fillStyle = palette.card;
  ctx.fill(glass);
  ctx.stroke(glass);
  ctx.stroke(new Path2D("M-3 12h6 M-1.5 15h3"));
  ctx.globalAlpha = light;
  ctx.fillStyle = palette.bulb;
  ctx.fill(glass);
  ctx.strokeStyle = palette.card;
  ctx.stroke(new Path2D("M-3 -1l3 3 3-3 M0 2v6"));
}

function paintBot(ctx: CanvasRenderingContext2D, bot: Bot, palette: Palette, delight: number) {
  const { x, y, scale, color, gaze, blink } = bot;
  const oval = (x: number, y: number, rx: number, ry: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  };
  const shell = (x: number, y: number, w: number, h: number, r: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.rotate(gaze.x * (0.2 - delight * 0.48));
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = palette.edge;
  shell(-15, 7, 30, 20, 10, palette.muted);
  ctx.stroke();
  for (const side of [-1, 1]) {
    const reach = Math.max(0, gaze.x * side);
    oval(side * (20 + 3 * reach), 19 - reach * 6, 5.5, 7, palette.card);
    ctx.stroke();
  }
  ctx.translate(gaze.x * 2, gaze.y * 3);
  ctx.beginPath();
  ctx.moveTo(0, -14);
  ctx.lineTo(gaze.x * 4, -26);
  ctx.stroke();
  oval(gaze.x * 4, -27, 4.4, 4.4, color);
  shell(-32, -9, 64, 17, 8, color);
  shell(-27, -19, 54, 39, 15, palette.card);
  ctx.stroke();
  ctx.translate(gaze.x * 2.7, gaze.y * 2.4);
  shell(-21, -13, 42, 27, 10, palette.visor);
  ctx.translate(gaze.x * 2.4, gaze.y * 1.7);
  const open = 1 + 0.28 * delight - 0.82 * blink * (1 - delight);
  for (const side of [-1, 1]) {
    oval(side * 9, -1, 2.6 + delight * 0.55, 4.5 * open, color);
  }
  const smile = 3.4 + 1.65 * delight;
  ctx.beginPath();
  ctx.moveTo(-smile, 3.3);
  ctx.quadraticCurveTo(0, 7.7 + delight * 4, smile, 3.3);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = palette.smile;
  ctx.lineCap = "round";
  ctx.stroke();
  ctx.restore();
}
