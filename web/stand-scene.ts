import { clamp, type Sample, type State } from "../src/contracts.ts";
import { stepsPerMetre } from "../src/stand.ts";
import { segment, surface } from "./canvas.ts";
import type { BenchProfile } from "./stand-experiment.ts";

type Point = [number, number, number];
type Face = { points: Point[]; fill: string };
const frame = ["#304557", "#3c5368", "#68849b"];
const metal = ["#438394", "#58a7ae", "#8dd4cd"];
const green = ["#348575", "#52b697", "#83e6bd"];
const amber = ["#73592d", "#aa8645", "#f7c77b"];
const motor = ["#414e65", "#4d5d78", "#7083a4"];
const belt = ["#253342", "#3b4e60", "#536b81"];

function box(faces: Face[], [x, y, z]: Point, [length, height, depth]: Point, colors: readonly string[], angle = 0) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const point = (a: number, b: number, d: number): Point => [x + a * c + b * s, y - a * s + b * c, z + d];
  const corners = [
    point(-length / 2, -height / 2, -depth / 2), point(length / 2, -height / 2, -depth / 2),
    point(length / 2, height / 2, -depth / 2), point(-length / 2, height / 2, -depth / 2),
    point(-length / 2, -height / 2, depth / 2), point(length / 2, -height / 2, depth / 2),
    point(length / 2, height / 2, depth / 2), point(-length / 2, height / 2, depth / 2),
  ];
  for (const [indices, color] of [
    [[0, 1, 2, 3], 0], [[4, 5, 6, 7], 0], [[0, 4, 7, 3], 1], [[1, 5, 6, 2], 1], [[0, 1, 5, 4], 1], [[3, 2, 6, 7], 2],
  ] as const) faces.push({ points: indices.map(index => corners[index]), fill: colors[color] });
}

function wheel(faces: Face[], [x, y, z]: Point, radius: number, depth: number, angle: number, colors: readonly string[]) {
  const ring = (offset: number) => Array.from({ length: 16 }, (_, index): Point => {
    const theta = angle + index * Math.PI / 8;
    return [x + radius * Math.cos(theta), y + radius * Math.sin(theta), z + offset];
  });
  const back = ring(-depth / 2), front = ring(depth / 2);
  faces.push({ points: back, fill: colors[1] }, { points: front, fill: colors[2] });
  for (let index = 0; index < 16; index++) {
    const next = (index + 1) % 16;
    faces.push({ points: [back[index], back[next], front[next], front[index]], fill: colors[index === 0 ? 2 : 0] });
  }
  const tip = front[0];
  faces.push({ points: [[x, y, z + depth / 2 + .001], [tip[0], tip[1], tip[2] + .001], [front[1][0], front[1][1], tip[2] + .001]], fill: "#172d39" });
}

export class StandScene {
  #yaw = -.36;
  #pitch = .39;
  #zoom = 1;
  #drag?: { id: number; x: number; y: number };

  constructor(canvas: HTMLCanvasElement) {
    canvas.addEventListener("pointerdown", (event) => {
      if (canvas.dataset.model !== "stand") return;
      this.#drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      const drag = this.#drag;
      if (!drag || drag.id !== event.pointerId) return;
      this.#yaw += (event.clientX - drag.x) * .009;
      this.#pitch = clamp(this.#pitch + (event.clientY - drag.y) * .009, -.85, 1.15);
      drag.x = event.clientX;
      drag.y = event.clientY;
    });
    canvas.addEventListener("lostpointercapture", () => { this.#drag = undefined; });
    canvas.addEventListener("wheel", (event) => {
      if (canvas.dataset.model !== "stand") return;
      event.preventDefault();
      this.zoom(event.deltaY < 0 ? 1.1 : 1 / 1.1);
    }, { passive: false });
    canvas.addEventListener("keydown", (event) => {
      if (canvas.dataset.model !== "stand") return;
      const step = .13;
      switch (event.key) {
        case "ArrowLeft": this.#yaw -= step; break;
        case "ArrowRight": this.#yaw += step; break;
        case "ArrowUp": this.#pitch = clamp(this.#pitch - step, -.85, 1.15); break;
        case "ArrowDown": this.#pitch = clamp(this.#pitch + step, -.85, 1.15); break;
        case "+": case "=": this.zoom(1.17); break;
        case "-": this.zoom(1 / 1.17); break;
        case "Home": this.reset(); break;
        default: return;
      }
      event.preventDefault();
    });
  }

  zoom(factor: number) { this.#zoom = clamp(this.#zoom * factor, .5, 3); }
  reset() { this.#yaw = -.36; this.#pitch = .39; this.#zoom = 1; }

  draw(canvas: HTMLCanvasElement, { x, phi }: State, profile: BenchProfile, sample?: Sample) {
    const screen = surface(canvas);
    if (!screen) return;
    const { ctx, width, height } = screen;
    const { rail, mechanics, view, switches, transmission } = profile;
    const centre = (rail.max + rail.min) / 2;
    const span = view.railLength;
    const trackLeft = centre - span / 2, trackRight = centre + span / 2;
    const scale = this.#zoom * Math.min((width - 65) / (span + view.motorLength + view.cartLength), height / (2.5 * (mechanics.rodLength + view.pivotHeight)));
    const yawCos = Math.cos(this.#yaw), yawSin = Math.sin(this.#yaw);
    const pitchCos = Math.cos(this.#pitch), pitchSin = Math.sin(this.#pitch);
    const project = ([worldX, worldY, z]: Point): Point => {
      const localX = worldX - centre, y = worldY - view.pivotHeight / 2;
      const depth = localX * yawSin + z * yawCos;
      return [
        width / 2 + scale * (localX * yawCos - z * yawSin),
        height / 2 - scale * (y * pitchCos - depth * pitchSin),
        y * pitchSin + depth * pitchCos,
      ];
    };
    ctx.fillStyle = "#0e1721";
    ctx.fillRect(0, 0, width, height);
    for (let line = 0; line <= 12; line++) {
      const gridX = trackLeft + line * span / 12;
      const [x1, y1] = project([gridX, -.113, -view.railWidth * 2]);
      const [x2, y2] = project([gridX, -.113, view.railWidth * 2]);
      segment(ctx, x1, y1, x2, y2, "#283949");
    }
    for (let line = -4; line <= 4; line++) {
      const z = line * view.railWidth / 2;
      const [x1, y1] = project([trackLeft, -.113, z]);
      const [x2, y2] = project([trackRight, -.113, z]);
      segment(ctx, x1, y1, x2, y2, "#283949");
    }
    const faces: Face[] = [];
    box(faces, [centre, -.064, 0], [span, .04, view.railWidth], frame);
    for (const sign of [-1, 1]) box(faces, [centre, -.032, sign * view.railWidth * .29], [span, .026, .016], metal);
    const radius = "effectiveRadius" in transmission ? transmission.effectiveRadius : transmission.toothPitch * transmission.pulleyTeeth / (2 * Math.PI);
    const beltZ = view.railWidth * .68;
    const displacement = (sample?.applied.stepPosition ?? 0) / stepsPerMetre(profile);
    wheel(faces, [trackLeft, -.034, beltZ], radius, view.beltWidth, displacement / radius, motor);
    wheel(faces, [trackRight, -.034, beltZ], view.idlerRadius, view.beltWidth, displacement / view.idlerRadius, metal);
    box(faces, [trackLeft - view.motorLength / 2, -.035, beltZ + .025], [view.motorLength, .082, .07], motor);
    for (const sign of [-1, 1]) {
      const difference = view.idlerRadius - radius;
      box(faces, [centre, -.034 + sign * (radius + view.idlerRadius) / 2, beltZ], [Math.hypot(span, difference), .005, view.beltWidth], belt, -Math.atan2(sign * difference, span));
    }
    const left = sample?.observation.leftLimit ?? x <= switches.left;
    const right = sample?.observation.rightLimit ?? x >= switches.right;
    box(faces, [switches.left, .006, -view.railWidth * .6], [.033, .027, .035], left ? amber : motor);
    box(faces, [switches.right, .006, -view.railWidth * .6], [.033, .027, .035], right ? amber : motor);
    box(faces, [x, .003, 0], [view.cartLength, .033, view.cartWidth], metal);
    box(faces, [x, view.pivotHeight / 2, 0], [.027, view.pivotHeight, .032], metal);
    const pendulumPoint = (length: number): Point => [x + Math.sin(phi) * length, view.pivotHeight + Math.cos(phi) * length, .027];
    box(faces, pendulumPoint(mechanics.rodLength / 2), [.019, mechanics.rodLength, .016], green, phi);
    box(faces, pendulumPoint(mechanics.comDistance), [.028, .028, .025], amber);
    wheel(faces, [x, view.pivotHeight, .031], .023, .017, phi, frame);
    const polygons = faces.map(({ points, fill }) => {
      const projected = points.map(project);
      return { fill, projected, depth: projected.reduce((sum, point) => sum + point[2], 0) / projected.length };
    });
    polygons.sort((a, b) => a.depth - b.depth);
    for (const { fill, projected } of polygons) {
      ctx.beginPath();
      projected.forEach(([px, py], index) => index ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = "#1c2a38";
      ctx.lineWidth = .65;
      ctx.stroke();
    }
    ctx.font = "12px system-ui";
    ctx.fillStyle = left ? "#f7c77b" : "#b3c2d2";
    ctx.fillText("Левый концевик · " + (left ? "активен" : "свободен"), 12, 21);
    ctx.fillStyle = right ? "#f7c77b" : "#b3c2d2";
    ctx.fillText("Правый концевик · " + (right ? "активен" : "свободен"), 12, 40);
  }
}
