import { delta, facing, type State } from "./engine.ts";
export function draw(
  canvas: HTMLCanvasElement,
  s: State,
  action?: number,
  vision = false,
) {
  const ctx = canvas.getContext("2d")!;
  const pixels = Math.round(
    canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 3),
  );
  if (!pixels) return;
  const height = Math.round((pixels * s.height) / s.width);
  if (canvas.width !== pixels || canvas.height !== height) {
    canvas.width = pixels;
    canvas.height = height;
    canvas.style.aspectRatio = s.width + "/" + s.height;
  }
  const u = pixels / s.width;
  ctx.setTransform(u, 0, 0, u, 0, 0);
  const box = (
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
    fill: string,
  ) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const circle = (x: number, y: number, r: number, color: string) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const glow = (x: number, y: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, "transparent");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  const bg = ctx.createLinearGradient(0, 0, s.width, s.height);
  bg.addColorStop(0, "#111f2d");
  bg.addColorStop(1, "#0b1421");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, s.width, s.height);
  ctx.beginPath();
  for (let i = 1; i < s.width; i++) {
    ctx.moveTo(i, 0);
    ctx.lineTo(i, s.height);
  }
  for (let j = 1; j < s.height; j++) {
    ctx.moveTo(0, j);
    ctx.lineTo(s.width, j);
  }
  ctx.strokeStyle = "#293949";
  ctx.lineWidth = 1 / u;
  ctx.stroke();
  for (let i = 1; i < s.width; i++)
    for (let j = 1; j < s.height; j++) circle(i, j, 0.031, "#46586a");
  const [hx, hy] = s.body[0];
  if (vision) {
    ctx.fillStyle = "#64ecca0d";
    ctx.fillRect(hx - 3, hy - 3, 7, 7);
    ctx.strokeStyle = "#6aeac588";
    ctx.setLineDash([0.14, 0.11]);
    ctx.lineWidth = 0.036;
    ctx.strokeRect(hx - 3, hy - 3, 7, 7);
    ctx.setLineDash([]);
  }
  for (const [x, y] of s.obstacles) {
    ctx.save();
    box(x + 0.075, y + 0.075, 0.85, 0.85, 0.155, "#45556d");
    ctx.strokeStyle = "#73839a";
    ctx.lineWidth = 0.035;
    ctx.stroke();
    ctx.clip();
    ctx.beginPath();
    for (let t = -1; t < 1; t += 0.22) {
      ctx.moveTo(x + t, y + 1);
      ctx.lineTo(x + t + 1, y);
    }
    ctx.strokeStyle = "#8190a9";
    ctx.lineWidth = 0.069;
    ctx.stroke();
    ctx.restore();
  }
  // Each segment is connected only to its two actual neighbours.
  for (let i = s.body.length - 1; i >= 1; i--) {
    const [x, y] = s.body[i],
      [nx, ny] = s.body[i - 1];
    const t = i / s.body.length;
    const color = `hsl(${155 + t * 10} 70% ${57 - 24 * t}%)`;
    box(
      x + 0.27 + (nx - x) * 0.5,
      y + 0.27 + (ny - y) * 0.5,
      0.46,
      0.46,
      0,
      color,
    );
    box(x + 0.082, y + 0.082, 0.836, 0.836, 0.215, color);
    box(x + 0.16, y + 0.12, 0.66, 0.09, 0.04, "#ffffff24");
  }
  if (document.body.classList.contains("evolved") && s.body.length > 1) {
    const [x, y] = s.body[s.body.length - 1],
      [a, b] = s.body[s.body.length - 2];
    ctx.save();
    ctx.translate(x + 0.5, y + 0.5);
    ctx.rotate(Math.atan2(b - y, a - x));
    ctx.beginPath();
    ctx.moveTo(0.16, -0.21);
    ctx.lineTo(-0.18, 0);
    ctx.lineTo(0.16, 0.21);
    ctx.lineWidth = 0.105;
    ctx.strokeStyle = "#caffdf";
    ctx.stroke();
    ctx.restore();
  }
  if (s.target) {
    const [x, y] = s.target;
    glow(x + 0.5, y + 0.5, 1.05, "#ff625547");
    circle(x + 0.5, y + 0.51, 0.395, "#ff958233");
    circle(x + 0.5, y + 0.51, 0.309, "#ff665f");
    circle(x + 0.415, y + 0.42, 0.078, "#ffc3a9");
    ctx.beginPath();
    ctx.ellipse(x + 0.58, y + 0.152, 0.137, 0.06, -0.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffac89";
    ctx.fill();
  }
  ctx.save();
  ctx.translate(hx + 0.5, hy + 0.5);
  ctx.rotate((s.direction * Math.PI) / 2);
  glow(0, 0, 0.98, "#87ffcd3a");
  box(-0.46, -0.46, 0.93, 0.92, 0.278, "#baffd7");
  for (const y of [-0.206, 0.206]) {
    circle(0.14, y, 0.099, "#0e3836");
    circle(0.17, y - 0.03, 0.028, "#fff");
  }
  ctx.restore();
  if (action !== undefined && !s.end_reason) {
    const dir = facing(s.direction, action),
      [dx, dy] = delta[dir];
    const outside =
      hx + dx < 0 || hx + dx >= s.width || hy + dy < 0 || hy + dy >= s.height;
    ctx.save();
    ctx.translate(hx + 0.5, hy + 0.5);
    ctx.rotate((dir * Math.PI) / 2);
    ctx.translate(outside ? 0.29 : 1, 0);
    if (outside) ctx.scale(0.52, 0.52);
    ctx.beginPath();
    ctx.moveTo(-0.29, 0);
    ctx.lineTo(0.26, 0);
    ctx.moveTo(0.03, -0.23);
    ctx.lineTo(0.26, 0);
    ctx.lineTo(0.03, 0.23);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.19;
    ctx.strokeStyle = "#091824aa";
    ctx.stroke();
    ctx.lineWidth = 0.097;
    ctx.strokeStyle = "#e3fff2";
    ctx.stroke();
    ctx.restore();
  }
}
