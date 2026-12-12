import { useEffect, useRef } from "react";
import { useMediaQuery } from "@/shared/hooks/useMediaQuery";
import { usePreferredColorScheme } from "@/shared/hooks/usePreferredColorScheme";
import { cn } from "@/shared/utils";
import { createToyBots, type Ink, type Point, type Reaction } from "./bots";

export type { Ink, Reaction } from "./bots";

/**
 * Toy bots follow the pointer while the ink around them parts or stirs.
 * Keep inks stable across renders to preserve the scene.
 */
export function ToyBots({
  inks,
  reaction,
  rocketColor,
  className,
}: {
  /** Colors may be any CSS color, including `var()` references. */
  inks: readonly Ink[];
  reaction: Reaction;
  rocketColor?: string;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const scheme = usePreferredColorScheme();

  useEffect(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;

    const { canvas } = context;
    const { clientWidth: width, clientHeight: height } = canvas;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const palette = {
      card: resolveColor(canvas, "var(--card)"),
      muted: resolveColor(canvas, "var(--muted)"),
      edge: resolveColor(canvas, "color-mix(in srgb, var(--border), var(--foreground) 42%)"),
      visor: resolveColor(
        canvas,
        "light-dark(color-mix(in srgb, var(--foreground) 84%, var(--card)), var(--background))",
      ),
      smile: resolveColor(canvas, "light-dark(var(--border), var(--muted-foreground))"),
      bulb: resolveColor(canvas, "light-dark(#a78300, #ffdf50)"),
    };
    const scene = () =>
      createToyBots({
        inks: inks.map((ink) => ({ ...ink, color: resolveColor(canvas, ink.color) })),
        reaction,
        rocketColor: rocketColor && resolveColor(canvas, rocketColor),
      });
    let bots = scene();
    const paint = () => {
      context.clearRect(0, 0, width, height);
      bots.paint(context, width, height, palette);
    };
    // The workspace writes the server accent to the root's inline style.
    const accentObserver = new MutationObserver(() => {
      bots = scene();
      paint();
    });
    accentObserver.observe(document.documentElement, { attributeFilter: ["style"] });
    paint();
    if (still) return () => accentObserver.disconnect();

    // Any pointer counts: a hovering mouse, a pen, or a finger. A pointer that goes out to
    // nothing has left the window, been lifted, or been cancelled.
    let pointer: Point | null = null;
    const follow = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left - rect.width / 2;
      const y = event.clientY - rect.top - rect.height / 2;
      pointer = Math.abs(x) < width && Math.abs(y) < height ? { x, y } : null;
    };
    const leave = (event: PointerEvent) => {
      if (!event.relatedTarget) pointer = null;
    };
    window.addEventListener("pointermove", follow);
    window.addEventListener("pointerdown", follow);
    window.addEventListener("pointerout", leave);

    let previousTime = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const elapsed = now - previousTime;
      // Bob gently at rest, but track a nearby finger or mouse at display speed.
      if (elapsed >= 32 || pointer) {
        bots.advance(Math.min(0.05, elapsed / 1000), pointer);
        previousTime = now;
        paint();
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      accentObserver.disconnect();
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerdown", follow);
      window.removeEventListener("pointerout", leave);
    };
  }, [inks, reaction, rocketColor, still, scheme]);

  return <canvas ref={canvasRef} aria-hidden className={cn("block", className)} />;
}

/** Resolves a CSS color, including `var()` references, to a value the canvas can paint with. */
function resolveColor(host: HTMLElement, color: string): string {
  const probe = document.createElement("span");
  probe.style.color = color;
  host.append(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return resolved;
}
