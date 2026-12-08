import { clamp, NO_DISTURBANCE, wrapAngle } from "../src/contracts.ts";
import type { Disturbance, Sample, State } from "../src/contracts.ts";
import type { DemoControl } from "../src/demo.ts";
import { drawTheory, theoryGeometry } from "./canvas.ts";
import { createTheory, defaultTheory, DEG, physicsStep, Run } from "./experiment.ts";
import { byId, checked, setNumber } from "./fields.ts";
import { readGains, readInitial, readMechanics, showGains, showInitial, showMechanics } from "./theory-settings.ts";
import { applyStandScenario, createStand, defaultStand, type StandExperiment } from "./stand-experiment.ts";
import { readStandSettings, showStandSettings, value } from "./stand-settings.ts";
import { StandScene } from "./stand-scene.ts";
import { buildGraphs, download, eventDescription, format, phases, readings, standCsv } from "./results.ts";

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
let config = defaultTheory();
let stand = defaultStand();
let model: "theory" | "stand" = "theory";
const isStand = () => model === "stand";
const active = () => isStand() ? stand : config;
const standScene = new StandScene(canvas);
let initial = config.initial;
let running = false, previousFrame = 0, budget = 0;
let result = "";
let drag: { id: number; part: "cart" | "pendulum"; x: number; y: number; offset: number } | undefined;
let run = new Run(createTheory(config, disturbance));

const driveCheck = () => stand.pulse === "left-switch" || stand.pulse === "right-switch";
let graphs = buildGraphs(model, false);
const outputs = readings(byId("readings"), ["Положение", "Угол", "Скорость", "Угловая скорость"]);
const metrics = readings(byId("metrics"), ["Макс. отклонение", "Вход в ±2°", "Удержание ±2°", "Переход на LQR", "Ограничения"]);
const comparisons: string[][] = [];
let renderedEvents = 0;

function say(text: string) { message.textContent = text; }

function setRunning(value: boolean) {
  running = value;
  budget = 0;
  play.textContent = running ? "Пауза" : "Старт";
  step.disabled = running;
  controller.disabled = running;
  for (const id of ["level", "scenario"]) byId<HTMLSelectElement>(id).disabled = running;
  byId<HTMLFieldSetElement>("parameter-fields").disabled = running;
  if (value) previousFrame = performance.now();
}

function note() {
  if (isStand()) {
    const changed = JSON.stringify(stand.profile.mechanics) !== JSON.stringify(defaultStand().profile.mechanics) ||
      stand.controlPeriod !== defaultStand().controlPeriod ||
      JSON.stringify(stand.profile.transmission) !== JSON.stringify(defaultStand().profile.transmission) ||
      JSON.stringify(stand.profile.drive) !== JSON.stringify(defaultStand().profile.drive);
    const explanation = driveCheck() ? "Сначала привод движется к концевику, затем отъезжает. Команда скорости ±0,3 м/с." :
      stand.control === "off" ? "Управляющая команда равна нулю." :
      stand.control === "lqr" ? "Команда ускорения. LQR рассчитан для demo-stand-v1 при такте 5 мс." :
      notes[stand.control] + " Команда ускорения.";
    byId("control-note").textContent = explanation + (changed && stand.control !== "off" ? " Проверьте коэффициенты для текущего профиля." : "");
    byId("position-source").textContent = stand.profile.positionSensor.kind === "encoder" ?
      "Источник положения — линейный энкодер." : "Источник положения — накопленные микрошаги привода.";
    byId("profile-label").textContent = stand.profile.name;
    return;
  }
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
  initial = active().initial;
  run = new Run(isStand() ? createStand(stand) : createTheory(config, disturbance));
  byId("event-list").replaceChildren();
  renderedEvents = 0;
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
  if (isStand()) return;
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
    else if (isStand() && driveCheck() && simulation.time >= 1.5) {
      result = "Проверка концевика завершена.";
    } else if (active().control === "swing-up" && simulation.time >= 15 && run.capture === undefined) {
      result = "За 15 с захват верхней вертикали не произошёл.";
    } else if (simulation.time >= 60) {
      result = "Прогон завершён через 60 с.";
    }
  } catch (error) {
    result = `Ошибка при t = ${run.simulation.time.toFixed(3)} с. ${(error as Error).message}`;
  }
  if (result) { setRunning(false); say(result); }
}

function put(element: HTMLElement, value: string) {
  if (element.textContent !== value) element.textContent = value;
}

function render() {
  const { state, time, events } = run.simulation;
  const latest = run.latest;
  const shown = !isStand() && !running && interaction.value === "initial" ? initial : state;
  if (isStand()) standScene.draw(canvas, shown, stand.profile, latest);
  else drawTheory(canvas, shown, config.mechanics, config.rail, disturbance(time, shown), latest?.applied.appliedForce ?? 0, checked("tangent"), checked("radial"));
  put(byId("clock"), format(time) + " с");
  const phase = result ? "Прогон завершён" : latest ? phases[latest.phase] : "Пауза";
  put(byId("phase"), !running && time && !result ? phase + " · пауза" : phase);
  const values = [format(shown.x) + " м", format(wrapAngle(shown.phi) * DEG, 1) + "°", format(shown.v) + " м/с", format(shown.omega * DEG, 1) + " °/с"];
  outputs.forEach((output, index) => put(output, values[index]));
  const data = runMetrics();
  metrics.forEach((output, index) => put(output, data[index]));
  for (const event of events.slice(renderedEvents)) {
    const item = document.createElement("li");
    item.textContent = `${format(event.time)} с · ${eventDescription(event)}`;
    byId("event-list").append(item);
  }
  renderedEvents = events.length;
  for (const graph of graphs) graph.draw(run.plot, events, time);
}

function runMetrics() {
  const time = (value: number | undefined) => value === undefined ? "—" : format(value) + " с";
  return [
    format(run.maximumAngle, 1) + "°", time(run.settledAt), time(run.holdLength),
    active().control === "swing-up" ? time(run.capture) : "—",
    String(run.simulation.events.filter(event => event.kind === "limit").length),
  ];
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
  const standMode = isStand();
  const rail = standMode ? stand.profile.rail : config.rail;
  const advanced = standMode && stand.level === 3;
  showInitial(active().initial, rail);
  showGains({ ...active(), rail });
  byId("model-fields").replaceChildren();
  byId("stand-model-fields").replaceChildren();
  byId("sources-fields").replaceChildren();
  if (!standMode) showMechanics(config);
  if (advanced) showStandSettings(stand);
  byId("stand-model").hidden = byId("stand-sources").hidden = !advanced;
  controller.value = active().control;
  for (const option of controller.options) {
    option.disabled = standMode && (driveCheck() ? option.value !== "off" : stand.level === 1 && option.value !== "pid");
  }
  byId<HTMLSelectElement>("level").value = String(stand.level);
  byId<HTMLSelectElement>("scenario").value = stand.pulse;
}

function apply() {
  if (!form.reportValidity()) return false;
  try {
    if (isStand()) {
      const withGains = readGains({ ...stand, initial: readInitial() });
      const updated = stand.level === 3 ? readStandSettings(withGains) : withGains;
      const { rail } = updated.profile;
      if (updated.initial.x < rail.min || updated.initial.x > rail.max || updated.targetX < rail.min || updated.targetX > rail.max) {
        throw new RangeError("Начальное и опорное положения должны лежать в пределах хода.");
      }
      stand = updated;
      showFields();
    } else {
      config = readMechanics(readGains({ ...config, initial: readInitial() }));
    }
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
  const old = active();
  const newInitial = control === "swing-up" || old.control === "swing-up" ? defaultTheory(control).initial : old.initial;
  if (isStand()) stand = { ...stand, control, initial: newInitial };
  else config = { ...config, control, initial: newInitial };
  reset();
  showFields();
});
byId("gains-default").addEventListener("click", () => {
  const { pid, gains, targetX } = isStand() ? defaultStand() : defaultTheory();
  showGains({ ...active(), rail: isStand() ? stand.profile.rail : config.rail, pid, gains, targetX });
});
byId("model-default").addEventListener("click", () => showMechanics(defaultTheory()));
byId("level").addEventListener("change", () => {
  const level = Number(value("level")) as StandExperiment["level"];
  stand = { ...stand, level, ...(level === 1 ? { control: "pid", pulse: "none" } : {}) };
  finishStandChange();
});
byId("scenario").addEventListener("change", () => {
  stand = applyStandScenario(stand, value("scenario") as StandExperiment["pulse"]);
  if (stand.level === 1 && driveCheck()) stand = { ...stand, level: 2 };
  finishStandChange();
});
byId("calibrate").addEventListener("click", () => {
  byId<HTMLInputElement>("angle-zero").value = byId<HTMLInputElement>("angle-raw").value;
  if (apply()) say("Виртуальный нуль установлен в верхней вертикали.");
});
byId("zoom-in").addEventListener("click", () => standScene.zoom(1.17));
byId("zoom-out").addEventListener("click", () => standScene.zoom(1 / 1.17));
byId("camera-reset").addEventListener("click", () => standScene.reset());
byId("save-csv").addEventListener("click", () => {
  if (run.latest) download("pendulum-stand.csv", standCsv(run), "text/csv;charset=utf-8");
  else say("Запустите прогон перед выгрузкой.");
});
byId("compare").addEventListener("click", () => {
  if (!run.latest || running) { say("Приостановите прогон перед сравнением."); return; }
  const label = controller.selectedOptions[0].textContent ?? stand.control;
  comparisons.push([label, format(run.simulation.time) + " с", ...runMetrics()]);
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const label of ["Регулятор", "Время", "Макс. угол", "Вход в ±2°", "Удержание", "Переход", "Ограничения"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }
  const body = table.createTBody();
  for (const values of comparisons) {
    const row = body.insertRow();
    for (const text of values) row.insertCell().textContent = text;
  }
  byId("comparisons").replaceChildren(table);
  byId("comparisons").hidden = false;
});

function finishStandChange() {
  showFields();
  reset();
  graphs = buildGraphs(model, driveCheck());
}

function showMode() {
  model = location.hash === "#stand" ? "stand" : "theory";
  const standMode = isStand();
  canvas.dataset.model = model;
  canvas.setAttribute("aria-label", standMode ? "Трёхмерная сцена стенда" : "Каретка с маятником");
  byId("mode-title").textContent = standMode ? "Мой стенд" : "Теория";
  byId("profile-label").textContent = standMode ? stand.profile.name : "Демонстрационный профиль";
  for (const id of ["stand-results", "stand-controls", "stand-notes", "camera"]) byId(id).hidden = !standMode;
  for (const id of ["interaction-label", "theory-model", "theory-notes"]) byId(id).hidden = standMode;
  byId("comparisons").hidden = !standMode || !comparisons.length;
  byId("tab-" + model).setAttribute("aria-current", "page");
  byId("tab-" + (standMode ? "theory" : "stand")).removeAttribute("aria-current");
  finishStandChange();
}

window.addEventListener("hashchange", showMode);
showMode();
requestAnimationFrame(frame);
