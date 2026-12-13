import { paintStar } from "@/shared/toy-bots/star";

export interface TypingEffectPainter {
  pulse: () => void;
  /** Advances the effect and reports whether the engine should request another frame. */
  advance: (elapsed: number) => boolean;
  paint: (context: CanvasRenderingContext2D, width: number, height: number, ink: string) => void;
}

const MAX_STARS = 48;
const GRAVITY = 92;

interface Star {
  origin: number;
  offsetX: number;
  offsetY: number;
  velocityX: number;
  velocityY: number;
  radius: number;
  age: number;
  lifespan: number;
}

/** Accent stars that rise from the composer toolbar, fall, and fade. */
export function createStarPainter(): TypingEffectPainter {
  const stars: Star[] = [];
  let drift = 0;

  return {
    pulse() {
      drift += 0.014;
      const origin = ((Math.sin(drift * 7.3) + 1) / 2) * 0.7 + 0.15;
      const count = 1 + Math.floor(Math.random() * 2);

      for (let index = 0; index < count; index += 1) {
        stars.push({
          origin,
          offsetX: (Math.random() - 0.5) * 26,
          offsetY: 0,
          velocityX: (Math.random() - 0.5) * 26,
          velocityY: -34 - Math.random() * 46,
          radius: 3 + Math.random() * 2,
          age: 0,
          lifespan: 0.7 + Math.random() * 0.5,
        });
      }

      if (stars.length > MAX_STARS) stars.splice(0, stars.length - MAX_STARS);
    },
    advance(elapsed) {
      for (let index = stars.length - 1; index >= 0; index -= 1) {
        const star = stars[index]!;
        star.age += elapsed;

        if (star.age >= star.lifespan) {
          stars.splice(index, 1);
          continue;
        }

        star.velocityY += GRAVITY * elapsed;
        star.offsetX += star.velocityX * elapsed;
        star.offsetY += star.velocityY * elapsed;
      }

      return stars.length > 0;
    },
    paint(context, width, height, ink) {
      const baseline = height - 1;
      context.fillStyle = ink;

      for (const star of stars) {
        const progress = star.age / star.lifespan;
        context.globalAlpha = 0.6 * (1 - progress) ** 1.6;
        paintStar(
          context,
          star.origin * width + star.offsetX,
          baseline + star.offsetY,
          star.radius * (1 - progress * 0.35),
        );
      }
    },
  };
}
