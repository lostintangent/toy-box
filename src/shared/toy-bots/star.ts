export function paintStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const inset = r * 0.15;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + inset, y - inset, x + r, y);
  ctx.quadraticCurveTo(x + inset, y + inset, x, y + r);
  ctx.quadraticCurveTo(x - inset, y + inset, x - r, y);
  ctx.quadraticCurveTo(x - inset, y - inset, x, y - r);
  ctx.fill();
}
