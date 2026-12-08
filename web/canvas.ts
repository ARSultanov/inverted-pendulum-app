import type { Disturbance, Mechanics, Rail, Sample, SimulationEvent, State } from "../src/contracts.ts";

export function surface(canvas: HTMLCanvasElement) {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const w = Math.round(width * scale), h = Math.round(height * scale);
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

export function segment(ctx: CanvasRenderingContext2D, x: number, y: number, endX: number, endY: number, color: string, width = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(endX, endY);
  ctx.stroke();
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fill();
}

function arrow(ctx: CanvasRenderingContext2D, x: number, y: number, dx: number, dy: number, color: string) {
  const magnitude = Math.hypot(dx, dy);
  if (magnitude < 3) return;
  const length = Math.min(95, magnitude);
  const ux = dx / magnitude, uy = dy / magnitude;
  const tipX = x + length * ux, tipY = y + length * uy;
  segment(ctx, x, y, tipX, tipY, color, 2);
  segment(ctx, tipX, tipY, tipX - 8 * ux + 4 * uy, tipY - 8 * uy - 4 * ux, color, 2);
  segment(ctx, tipX, tipY, tipX - 8 * ux - 4 * uy, tipY - 8 * uy + 4 * ux, color, 2);
}

export function theoryGeometry(width: number, height: number, state: State, mechanics: Mechanics, rail: Rail) {
  const scale = (width - 72) / (rail.max - rail.min);
  const toPx = (metres: number) => 36 + (metres - rail.min) * scale;
  const x = toPx(state.x), y = height / 2;
  const length = Math.min(height * .37, mechanics.rodLength * scale * 1.25);
  const sine = Math.sin(state.phi), cosine = Math.cos(state.phi);
  return { x, y, length, sine, cosine, toPx, scale, tipX: x + length * sine, tipY: y - length * cosine };
}

export function drawTheory(canvas: HTMLCanvasElement, state: State, mechanics: Mechanics, rail: Rail,
  disturbance: Disturbance, force: number, tangent: boolean, radial: boolean) {
  const screen = surface(canvas);
  if (!screen) return;
  const { ctx, width, height } = screen;
  const { x, y, length, sine, cosine, toPx, tipX, tipY } = theoryGeometry(width, height, state, mechanics, rail);
  ctx.fillStyle = "#0e1721";
  ctx.fillRect(0, 0, width, height);
  for (let gx = 16; gx < width; gx += 24) {
    for (let gy = 16; gy < height; gy += 24) dot(ctx, gx, gy, 1, "#263544");
  }
  ctx.font = "11px system-ui";
  ctx.textAlign = "center";
  const left = toPx(rail.min), right = toPx(rail.max);
  segment(ctx, left, y + 22, right, y + 22, "#657992", 5);
  segment(ctx, left, y + 14, left, y + 36, "#879ab0", 3);
  segment(ctx, right, y + 14, right, y + 36, "#879ab0", 3);
  for (let index = 0; index <= 8; index++) {
    const position = rail.min + index / 8 * (rail.max - rail.min);
    const tick = toPx(position);
    segment(ctx, tick, y + 26, tick, y + 34, "#657992");
    if (index % 2 === 0) {
      ctx.fillStyle = "#9faec0";
      ctx.fillText(position.toFixed(1) + " м", tick, y + 49);
    }
  }
  ctx.setLineDash([4, 5]);
  segment(ctx, x, y, x, y - length - 14, "#68809b");
  ctx.setLineDash([]);
  ctx.fillStyle = "#9faec0";
  ctx.fillText("φ = 0", x, y - length - 19);
  ctx.fillStyle = "#315d67";
  ctx.beginPath();
  ctx.roundRect(x - 24, y - 10, 48, 29, 6);
  ctx.fill();
  segment(ctx, x, y, tipX, tipY, "#6de6bd", 5);
  const com = length * mechanics.comDistance / mechanics.rodLength;
  const cx = x + com * sine, cy = y - com * cosine;
  dot(ctx, cx, cy, 5, "#f7c77b");
  dot(ctx, x, y, 5, "#ecf6ff");
  arrow(ctx, x, y + 5, disturbance.force * 6, 0, "#f7c77b");
  arrow(ctx, x, y + 14, force * 6, 0, "#82b8ff");
  if (disturbance.torque) arrow(ctx, tipX, tipY, cosine * disturbance.torque * 50, sine * disturbance.torque * 50, "#f7c77b");
  if (tangent) arrow(ctx, cx, cy, cosine * mechanics.comDistance * state.omega * 35, sine * mechanics.comDistance * state.omega * 35, "#d4a0ff");
  if (radial) arrow(ctx, cx, cy, -sine * mechanics.comDistance * state.omega ** 2 * 8, cosine * mechanics.comDistance * state.omega ** 2 * 8, "#ff9c98");
}

export interface Series {
  label: string;
  color: string;
  value: (sample: Sample) => number;
}

export interface Graph {
  draw(samples: readonly Sample[], events: readonly SimulationEvent[], currentTime: number): void;
}

export function makeGraph(parent: HTMLElement, title: string, units: string, series: readonly Series[]): Graph {
  const panel = document.createElement("section");
  panel.className = "panel graph";
  const heading = document.createElement("h4");
  heading.textContent = `${title} · ${units}`;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", heading.textContent);
  const toggles = document.createElement("div");
  toggles.className = "toggles";
  const status = document.createElement("output");
  panel.append(heading, toggles, canvas, status);
  parent.append(panel);
  const inputs = series.map(({ label, color }) => {
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = true;
    const container = document.createElement("label");
    const swatch = document.createElement("span");
    swatch.style.color = color;
    swatch.textContent = " ● ";
    container.append(toggle, swatch, label);
    toggles.append(container);
    return toggle;
  });
  let cursor: number | undefined;
  canvas.addEventListener("pointermove", (event) => { cursor = event.offsetX; });
  canvas.addEventListener("pointerleave", () => { cursor = undefined; });
  return {
    draw(samples, events, currentTime) {
      const screen = surface(canvas);
      if (!screen) return;
      const { ctx, width, height } = screen;
      const left = 44, right = width - 9, top = 9, bottom = height - 23;
      const end = Math.max(5, currentTime + .12), start = Math.max(0, end - 20);
      const x = (time: number) => left + (time - start) / (end - start) * (right - left);
      const visible = series.filter((_, index) => inputs[index].checked);
      let minimum = 0, maximum = 0;
      for (const sample of samples) {
        if (sample.time < start) continue;
        for (const { value } of visible) {
          const point = value(sample);
          minimum = Math.min(minimum, point);
          maximum = Math.max(maximum, point);
        }
      }
      if (minimum === maximum) { minimum -= 1; maximum += 1; }
      const y = (value: number) => bottom - (value - minimum) / (maximum - minimum) * (bottom - top);
      ctx.font = "10px system-ui";
      ctx.fillStyle = "#9faec0";
      ctx.textAlign = "right";
      for (let tick = 0; tick <= 4; tick++) {
        const value = minimum + tick / 4 * (maximum - minimum);
        segment(ctx, left, y(value), right, y(value), "#293848");
        ctx.fillText(Number(value.toPrecision(3)).toString(), left - 4, y(value) + 3);
      }
      ctx.textAlign = "center";
      for (let tick = 0; tick <= 4; tick++) {
        const time = start + tick / 4 * (end - start);
        ctx.fillText(`${time.toFixed(1)} с`, x(time), height - 5);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top - 1, right - left, bottom - top + 2);
      ctx.clip();
      for (const event of events) {
        if (event.time < start) continue;
        segment(ctx, x(event.time), top, x(event.time), bottom, event.kind === "phase" ? "#487f70" : event.kind === "disturbance" ? "#8f7549" : "#905b59");
      }
      for (const { color, value } of visible) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        for (const sample of samples) {
          if (sample.time < start) continue;
          if (started) ctx.lineTo(x(sample.time), y(value(sample)));
          else ctx.moveTo(x(sample.time), y(value(sample)));
          started = true;
        }
        ctx.stroke();
      }
      segment(ctx, x(currentTime), top, x(currentTime), bottom, "#9faec0");
      if (cursor !== undefined && cursor >= left && cursor <= right) segment(ctx, cursor, top, cursor, bottom, "#f7c77b");
      ctx.restore();
      const target = cursor === undefined ? currentTime : start + (cursor - left) / (right - left) * (end - start);
      const sample = samples.reduce<Sample | undefined>((nearest, point) => !nearest || Math.abs(target - point.time) < Math.abs(target - nearest.time) ? point : nearest, undefined);
      const details = sample ? [sample.time.toFixed(3) + " с", ...visible.map(({ label, value }) => `${label} ${value(sample).toFixed(3)}`)].join(" · ") : "0,000 с";
      if (status.textContent !== details) status.textContent = details;
    },
  };
}
