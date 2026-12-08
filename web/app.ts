import { clamp, NO_DISTURBANCE, wrapAngle } from "../src/contracts.ts";
import type { Disturbance, Sample, State } from "../src/contracts.ts";
import type { DemoControl } from "../src/demo.ts";
import { drawTheory, makeGraph, theoryGeometry } from "./canvas.ts";
import { createTheory, defaultTheory, DEG, physicsStep, Run } from "./experiment.ts";
import { byId, checked, setNumber } from "./fields.ts";
import { readGains, readInitial, readMechanics, showGains, showInitial, showMechanics } from "./theory-settings.ts";

const canvas = byId<HTMLCanvasElement>("scene");
const play = byId<HTMLButtonElement>("play");
const step = byId<HTMLButtonElement>("step");
const controller = byId<HTMLSelectElement>("controller");
const form = byId<HTMLFormElement>("parameters");
const interaction = byId<HTMLSelectElement>("interaction");
const message = byId("message");
const notes = {
  off: "Команда силы равна нулю. Проверьте, как растёт небольшое отклонение от верхней вертикали.",
  pid: "P реагирует на разность между углом и заданным наклоном, I на её накопление, D на угловую скорость. При отключённом контуре положения каретка может смещаться вдоль рельса.",
  lqr: "LQR использует x, v, φ и ω. Веса Q штрафуют отклонения состояния, R — усилие. Пресет demo-theory-v1 линеаризован около верхней вертикали.",
  "swing-up": "Каретка изменяет энергию маятника. Захват LQR происходит в пределах 10° от вертикали при |ω| ≤ 1,4 рад/с.",
};
const phases = { "open-loop": "Без управления", hold: "Удержание", "swing-up": "Подъём" };
let config = defaultTheory();
let initial = config.initial;
let running = false, previousFrame = 0, budget = 0;
let result = "";
let drag: { id: number; part: "cart" | "pendulum"; x: number; y: number; offset: number } | undefined;
let run = new Run(createTheory(config, disturbance));

const graphParent = byId("graphs");
const series = (label: string, value: (sample: Sample) => number, color = "#6de6bd") => ({ label, value, color });
const graphs = [
  makeGraph(graphParent, "Положение каретки", "м", [series("Положение", s => s.state.x)]),
  makeGraph(graphParent, "Скорость каретки", "м/с", [series("Скорость", s => s.state.v)]),
  makeGraph(graphParent, "Угол маятника", "°", [series("Угол", s => wrapAngle(s.state.phi) * DEG)]),
  makeGraph(graphParent, "Угловая скорость", "°/с", [series("Скорость", s => s.state.omega * DEG)]),
  makeGraph(graphParent, "Горизонтальная сила", "Н", [
    series("Рука", s => s.disturbance.force, "#f7c77b"),
    series("Команда", s => s.command.value, "#82b8ff"),
    series("Фактическая", s => s.applied.appliedForce ?? 0),
  ]),
  makeGraph(graphParent, "Ручной момент", "Н·м", [series("Момент", s => s.disturbance.torque, "#f7c77b")]),
];

const readingNames = ["Положение", "Угол", "Скорость", "Угловая скорость"];
const outputs = readingNames.map((name) => {
  const tile = document.createElement("div");
  tile.className = "reading";
  const title = document.createElement("span");
  title.textContent = name;
  const value = document.createElement("output");
  tile.append(title, value);
  byId("readings").append(tile);
  return value;
});

function say(text: string) { message.textContent = text; }

function setRunning(value: boolean) {
  running = value;
  budget = 0;
  play.textContent = running ? "Пауза" : "Старт";
  step.disabled = running;
  controller.disabled = running;
  byId<HTMLFieldSetElement>("parameter-fields").disabled = running;
  if (value) previousFrame = performance.now();
}

function note() {
  const changed = Object.entries(defaultTheory().mechanics).some(([key, value]) => config.mechanics[key as keyof typeof config.mechanics] !== value) ||
    config.maxForce !== defaultTheory().maxForce;
  byId("control-note").textContent = notes[config.control] +
    (changed && config.control !== "off" ? " Модель изменена. Проверьте сохранённые коэффициенты." : "");
}

function reset() {
  setRunning(false);
  drag = undefined;
  result = "";
  say("");
  initial = config.initial;
  run = new Run(createTheory(config, disturbance));
  note();
}

function geometry(state: State) {
  const { width, height } = canvas.getBoundingClientRect();
  return theoryGeometry(width, height, state, config.mechanics, config.rail);
}

function disturbance(_time: number, state: State): Disturbance {
  if (!drag || interaction.value !== "disturbance") return NO_DISTURBANCE;
  const g = geometry(state);
  if (drag.part === "cart") {
    const displacement = (drag.x - drag.offset - g.x) / g.scale;
    return { force: clamp(42 * displacement - 5 * state.v, -20, 20), torque: 0 };
  }
  const target = Math.atan2(drag.x - g.x, g.y - drag.y);
  return { force: 0, torque: clamp(1.7 * wrapAngle(target - state.phi) - .07 * state.omega, -2, 2) };
}

function setInitialFromDrag() {
  if (!drag) return;
  const { x, y, scale } = geometry(initial);
  if (drag.part === "pendulum") {
    initial = { ...initial, phi: Math.atan2(drag.x - x, y - drag.y) };
    setNumber("initial-phi", initial.phi * DEG);
  } else {
    const { min, max } = config.rail;
    initial = { ...initial, x: clamp(initial.x + (drag.x - drag.offset - x) / scale, min + 1e-5, max - 1e-5) };
    setNumber("initial-x", initial.x);
  }
}

canvas.addEventListener("pointerdown", (event) => {
  const positioning = interaction.value === "initial";
  if (positioning && running) return;
  const g = geometry(positioning ? initial : run.simulation.state);
  const x = event.offsetX, y = event.offsetY;
  const dx = x - g.x, dy = y - g.y;
  const projection = clamp(dx * g.sine - dy * g.cosine, 0, g.length);
  const cart = Math.abs(dx) <= 27 && dy >= -12 && dy <= 23;
  if (!cart && Math.hypot(dx - g.sine * projection, dy + g.cosine * projection) > 16) return;
  drag = { id: event.pointerId, part: cart ? "cart" : "pendulum", x, y, offset: dx };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  if (!drag || event.pointerId !== drag.id) return;
  drag.x = event.offsetX;
  drag.y = event.offsetY;
  if (interaction.value === "initial" && !running) setInitialFromDrag();
});
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
  canvas.addEventListener(name, () => {
    if (drag && interaction.value === "initial" && !running) {
      config = { ...config, initial };
      reset();
    }
    drag = undefined;
  });
}
interaction.addEventListener("change", () => { drag = undefined; });

function advance() {
  if (result) return;
  try {
    run.step();
    const { simulation } = run;
    if (simulation.stopped) result = "Достигнута физическая граница рельса.";
    else if (config.control === "swing-up" && simulation.time >= 15 && run.capture === undefined) {
      result = "За 15 с захват верхней вертикали не произошёл.";
    } else if (simulation.time >= 60) {
      result = "Прогон завершён через 60 с.";
    }
  } catch (error) {
    result = `Ошибка при t = ${run.simulation.time.toFixed(3)} с. ${(error as Error).message}`;
  }
  if (result) { setRunning(false); say(result); }
}

const format = (value: number, digits = 3) => value.toLocaleString("ru-RU", { minimumFractionDigits: digits, maximumFractionDigits: digits });
function put(element: HTMLElement, value: string) {
  if (element.textContent !== value) element.textContent = value;
}

function render() {
  const { state, time, events } = run.simulation;
  const latest = run.latest;
  const shown = !running && interaction.value === "initial" ? initial : state;
  drawTheory(canvas, shown, config.mechanics, config.rail, disturbance(time, shown), latest?.applied.appliedForce ?? 0, checked("tangent"), checked("radial"));
  put(byId("clock"), format(time) + " с");
  const phase = result ? "Прогон завершён" : latest ? phases[latest.phase] : "Пауза";
  put(byId("phase"), !running && time && !result ? phase + " · пауза" : phase);
  const readings = [format(shown.x) + " м", format(wrapAngle(shown.phi) * DEG, 1) + "°", format(shown.v) + " м/с", format(shown.omega * DEG, 1) + " °/с"];
  outputs.forEach((output, index) => put(output, readings[index]));
  for (const graph of graphs) graph.draw(run.plot, events, time);
}

function frame(timestamp: number) {
  if (running) {
    const speed = Number(byId<HTMLSelectElement>("speed").value);
    budget += Math.min(.1, Math.max(0, (timestamp - previousFrame) / 1000)) * speed;
    const count = Math.floor(budget / physicsStep);
    budget -= count * physicsStep;
    for (let index = 0; index < count && running; index++) advance();
    previousFrame = timestamp;
  }
  render();
  requestAnimationFrame(frame);
}

function showFields() {
  showInitial(config.initial, config.rail);
  showGains(config);
  showMechanics(config);
}

function apply() {
  if (!form.reportValidity()) return false;
  try {
    config = readMechanics(readGains({ ...config, initial: readInitial() }));
    reset();
    return true;
  } catch (error) {
    say((error as Error).message);
    return false;
  }
}

form.addEventListener("submit", (event) => { event.preventDefault(); apply(); });
play.addEventListener("click", () => {
  if (running) { setRunning(false); return; }
  if (result) reset();
  if (run.simulation.time === 0 && !apply()) return;
  setRunning(true);
});
step.addEventListener("click", () => {
  if (run.simulation.time === 0 && !apply()) return;
  advance();
});
byId("reset").addEventListener("click", () => { reset(); showFields(); });
controller.addEventListener("change", () => {
  const control = controller.value as DemoControl;
  const newInitial = control === "swing-up" || config.control === "swing-up" ? defaultTheory(control).initial : config.initial;
  config = { ...config, control, initial: newInitial };
  reset();
  showFields();
});
byId("gains-default").addEventListener("click", () => {
  const { pid, gains, targetX } = defaultTheory();
  showGains({ ...config, pid, gains, targetX });
});
byId("model-default").addEventListener("click", () => showMechanics(defaultTheory()));
showFields();
note();
requestAnimationFrame(frame);
