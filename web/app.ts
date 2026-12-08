import { clamp, NO_DISTURBANCE, wrapAngle } from "../src/contracts.ts";
import type { Disturbance, State } from "../src/contracts.ts";
import { compileFormula } from "../src/controllers/formula.ts";
import type { DemoControl } from "../src/demo.ts";
import { drawTheory, theoryGeometry } from "./canvas.ts";
import { createTheory, defaultTheory, DEG, physicsStep, Run } from "./experiment.ts";
import { byId, checked, number, numberFields, setNumber } from "./fields.ts";
import { readGains, readInitial, readMechanics, showGains, showInitial, showMechanics } from "./theory-settings.ts";
import { applyStandScenario, createStand, defaultStand, type BenchProfile, type StandExperiment } from "./stand-experiment.ts";
import { formatStandFile, parseStandFile } from "./stand-files.ts";
import { readStandSettings, showStandSettings, value } from "./stand-settings.ts";
import { StandScene } from "./stand-scene.ts";
import { buildGraphs, download, eventDescription, format, phases, readings, standCsv } from "./results.ts";

const canvas = byId<HTMLCanvasElement>("scene");
const play = byId<HTMLButtonElement>("play");
const step = byId<HTMLButtonElement>("step");
const replayButton = byId<HTMLButtonElement>("replay");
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
let customSelected = false;
let profileKey = "demo";
const profiles = new Map<string, BenchProfile>([[profileKey, defaultStand().profile]]);
let model: "theory" | "stand" = "theory";
const isStand = () => model === "stand";
const active = () => isStand() ? stand : config;
const standScene = new StandScene(canvas);
let initial = config.initial;
let theoryPulse = false;
let replay: readonly Disturbance[] | undefined;
let replayLength: number | undefined;
let running = false, previousFrame = 0, budget = 0;
let result = "";
let drag: { id: number; part: "cart" | "pendulum"; x: number; y: number; offset: number } | undefined;
let run = new Run(createTheory(config, disturbance));

const driveCheck = () => stand.pulse === "left-switch" || stand.pulse === "right-switch";
let graphs = buildGraphs(model, false);
let graphModel = model as "theory" | "stand";
let graphVelocity = false;
const outputs = readings(byId("readings"), ["Положение", "Угол", "Скорость", "Угловая скорость"]);
const metrics = readings(byId("metrics"), ["Макс. отклонение", "Вход в ±2°", "Удержание ±2°", "Переход на LQR", "Ограничения"]);
const comparisons: string[][] = [];
let renderedEvents = 0;

function say(text: string) { message.textContent = text; }

function canonicalProfile(profile: Partial<BenchProfile>) {
  return JSON.stringify(profile, (_, value) => value && typeof value === "object" ?
    Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
}

function setRunning(value: boolean) {
  running = value;
  budget = 0;
  play.textContent = running ? "Пауза" : "Старт";
  step.disabled = running;
  replayButton.disabled = running || !run.latest;
  controller.disabled = running;
  for (const id of ["level", "scenario", "profile-choice", "theory-scenario"]) byId<HTMLSelectElement>(id).disabled = running;
  byId<HTMLFieldSetElement>("parameter-fields").disabled = running;
  if (value) previousFrame = performance.now();
}

function note() {
  if (isStand()) {
    const demo = defaultStand();
    const modelParameters = ({ mechanics, rail, transmission, drive, angleSensor, positionSensor, switches }: BenchProfile) =>
      ({ mechanics, rail, transmission, drive, angleSensor, positionSensor, switches });
    const changed = stand.controlPeriod !== demo.controlPeriod ||
      canonicalProfile(modelParameters(stand.profile)) !== canonicalProfile(modelParameters(demo.profile));
    const explanation = customSelected ? (stand.formula ? "Пользовательские формулы. " +
      (stand.formula.input === "true-state" ? "Входы из точного состояния · отладка." : "Входы от виртуальных датчиков.") :
      "Введите формулы или загрузите пример, затем примените настройки.") :
      driveCheck() ? "Сначала привод движется к концевику, затем отъезжает. Команда скорости ±0,3 м/с." :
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

function reset(recording?: readonly Disturbance[], length?: number) {
  setRunning(false);
  drag = undefined;
  result = "";
  replay = recording;
  replayLength = length;
  say("");
  initial = active().initial;
  run = new Run(isStand() ? createStand(stand) : createTheory(config, disturbance));
  replayButton.disabled = true;
  byId("event-list").replaceChildren();
  renderedEvents = 0;
  refreshGraphs();
  note();
}

function refreshGraphs() {
  const velocity = isStand() && (driveCheck() || (stand.formula ? compileFormula(stand.formula.source).kind === "velocity" : false));
  if (graphModel === model && graphVelocity === velocity) return;
  graphModel = model;
  graphVelocity = velocity;
  graphs = buildGraphs(model, velocity);
}

function geometry(state: State) {
  const { width, height } = canvas.getBoundingClientRect();
  return theoryGeometry(width, height, state, config.mechanics, config.rail);
}

function disturbance(time: number, state: State): Disturbance {
  if (replay) return replay[Math.round(time / physicsStep)] ?? NO_DISTURBANCE;
  const pulse = theoryPulse && time >= 1 && time < 1.1 ? .15 : 0;
  if (!drag || interaction.value !== "disturbance") return pulse === 0 ? NO_DISTURBANCE : { force: 0, torque: pulse };
  const g = geometry(state);
  if (drag.part === "cart") {
    const displacement = (drag.x - drag.offset - g.x) / g.scale;
    return { force: clamp(42 * displacement - 5 * state.v, -20, 20), torque: pulse };
  }
  const target = Math.atan2(drag.x - g.x, g.y - drag.y);
  return { force: 0, torque: pulse + clamp(1.7 * wrapAngle(target - state.phi) - .07 * state.omega, -2, 2) };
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
  if (isStand() || replay) return;
  const positioning = interaction.value === "initial";
  if (positioning && running) return;
  const state = run.simulation.state;
  const g = geometry(state);
  const x = event.offsetX, y = event.offsetY;
  const dx = x - g.x, dy = y - g.y;
  const projection = clamp(dx * g.sine - dy * g.cosine, 0, g.length);
  const cart = Math.abs(dx) <= 27 && dy >= -12 && dy <= 23;
  if (!cart && Math.hypot(dx - g.sine * projection, dy + g.cosine * projection) > 16) return;
  if (positioning) {
    initial = { ...config.initial, x: state.x, phi: wrapAngle(state.phi) };
    const speeds = readInitial();
    if (Number.isFinite(speeds.v) && Number.isFinite(speeds.omega)) {
      initial = { ...initial, v: clamp(speeds.v, -20, 20), omega: clamp(speeds.omega, -20 * Math.PI, 20 * Math.PI) };
    }
    setNumber("initial-x", initial.x);
    setNumber("initial-phi", initial.phi * DEG);
  }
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
      showFields();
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
    } else if (replayLength !== undefined && run.history.length >= replayLength) {
      result = "Повтор прогона завершён.";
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
  const shown = drag && !running && interaction.value === "initial" ? initial : state;
  if (isStand()) standScene.draw(canvas, shown, stand.profile, latest);
  else drawTheory(canvas, shown, config.mechanics, config.rail,
    result ? NO_DISTURBANCE : disturbance(time, shown), latest?.applied.appliedForce ?? 0, checked("tangent"), checked("radial"));
  put(byId("clock"), format(time) + " с");
  const phase = result ? "Прогон завершён" : latest ? phases[latest.phase] : "Пауза";
  const debug = isStand() && stand.formula?.input === "true-state" ? " · точное состояние" : "";
  put(byId("phase"), phase + (!running && time && !result ? " · пауза" : "") + debug);
  const values = [format(shown.x) + " м", format(wrapAngle(shown.phi) * DEG, 1) + "°", format(shown.v) + " м/с", format(shown.omega * DEG, 1) + " °/с"];
  outputs.forEach((output, index) => put(output, values[index]));
  const data = runMetrics();
  metrics.forEach((output, index) => put(output, data[index]));
  put(byId("verdict"), verdict());
  replayButton.disabled = running || !latest;
  for (const event of events.slice(renderedEvents)) {
    const item = document.createElement("li");
    item.textContent = `${format(event.time)} с · ${eventDescription(event)}`;
    byId("event-list").append(item);
  }
  renderedEvents = events.length;
  for (const graph of graphs) graph.draw(run.plot, events, time);
}

function verdict() {
  if (!run.latest || (isStand() && (driveCheck() || customSelected))) return "";
  if (run.latest.applied.stopped) return "Достигнут физический край рельса.";
  if (active().control === "swing-up") {
    if (run.capture === undefined) return result ? "Захват верхней вертикали не произошёл." : "Цель подъёма — переключение на LQR за 15 с.";
    if (run.settledAt !== undefined) return "Захват выполнен. Маятник оставался в полосе ±2° не менее 2 с.";
    return result ? "После захвата удержание в полосе ±2° длилось менее 2 с." : "Захват выполнен. Идёт проверка удержания в полосе ±2°.";
  }
  if (active().control === "off") return "";
  if (run.latest.disturbance.force || run.latest.disturbance.torque) return "Идёт возмущение. Отсчёт времени восстановления начнётся после его окончания.";
  if (run.settledAt !== undefined && run.settledAt - run.goalStart <= 5 + 1e-10) {
    return "Маятник вошёл в полосу ±2° за 5 с или раньше и оставался в ней не менее 2 с.";
  }
  if (run.simulation.time - run.goalStart >= 7) return "Критерий удержания не выполнен за отведённое время.";
  return "Цель удержания — войти в полосу ±2° за 5 с и оставаться в ней не менее 2 с.";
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
  if (advanced && customSelected) {
    numberFields(byId("gain-fields"), [{ id: "target-x", label: "Опорное положение · м", value: stand.targetX, min: rail.min, max: rail.max }]);
  }
  byId("gains-default").hidden = advanced && customSelected;
  byId("formula-panel").hidden = !(advanced && customSelected);
  byId("model-fields").replaceChildren();
  byId("stand-model-fields").replaceChildren();
  byId("sources-fields").replaceChildren();
  if (!standMode) showMechanics(config);
  if (advanced) showStandSettings(stand);
  byId("stand-model").hidden = byId("stand-sources").hidden = !advanced;
  controller.value = standMode && customSelected ? "custom" : active().control;
  for (const option of controller.options) {
    option.hidden = option.value === "custom" && !advanced;
    option.disabled = option.hidden || (standMode && (driveCheck() ? option.value !== "off" : stand.level === 1 && option.value !== "pid"));
  }
  const choice = byId<HTMLSelectElement>("profile-choice");
  choice.replaceChildren(...[...profiles].map(([key, profile]) => new Option(profile.name, key)));
  choice.value = profileKey;
  byId<HTMLSelectElement>("level").value = String(stand.level);
  byId<HTMLSelectElement>("scenario").value = stand.pulse;
}

function apply() {
  if (!form.reportValidity()) return false;
  try {
    if (isStand()) {
      let next = { ...stand, initial: readInitial() };
      if (customSelected) {
        const source = formulaEditor().value;
        compileFormula(source);
        const input = value("formula-input") === "true-state" ? "true-state" : "sensor";
        next = { ...next, targetX: number("target-x"), formula: { source, input } };
      } else {
        next = readGains(next);
      }
      const withGains = next;
      const updated = stand.level === 3 ? readStandSettings(withGains) : withGains;
      const { rail } = updated.profile;
      if (updated.initial.x < rail.min || updated.initial.x > rail.max || updated.targetX < rail.min || updated.targetX > rail.max) {
        throw new RangeError("Начальное и опорное положения должны лежать в пределах хода.");
      }
      stand = updated;
      if (stand.level === 3) rememberProfile(stand.profile);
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
replayButton.addEventListener("click", () => {
  if (running || !run.latest) return;
  const recording = isStand() ? undefined : run.history.map(sample => sample.disturbance);
  reset(recording, run.history.length);
  showFields();
  setRunning(true);
});
byId("theory-scenario").addEventListener("change", () => {
  theoryPulse = value("theory-scenario") === "torque";
  reset();
});
controller.addEventListener("change", () => {
  const custom = controller.value === "custom";
  const control = custom ? "off" : controller.value as DemoControl;
  const old = active();
  const newInitial = control === "swing-up" || old.control === "swing-up" ? defaultTheory(control).initial : old.initial;
  if (isStand()) {
    customSelected = custom;
    stand = { ...stand, control, initial: newInitial, formula: undefined };
  }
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
  if (level !== 3 && customSelected) {
    customSelected = false;
    stand = { ...stand, formula: undefined, control: "lqr" };
  }
  stand = { ...stand, level, ...(level === 1 ? { control: "pid", pulse: "none" } : {}) };
  finishStandChange();
});
byId("scenario").addEventListener("change", () => {
  stand = applyStandScenario(stand, value("scenario") as StandExperiment["pulse"]);
  if (driveCheck()) customSelected = false;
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
  comparisons.push([stand.profile.name, byId<HTMLSelectElement>("scenario").selectedOptions[0].textContent ?? stand.pulse,
    label, format(run.simulation.time) + " с", ...runMetrics()]);
  const table = document.createElement("table");
  const head = table.createTHead().insertRow();
  for (const label of ["Профиль", "Сценарий", "Регулятор", "Время", "Макс. угол", "Вход в ±2°", "Удержание", "Переход", "Ограничения"]) {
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
}

function rememberProfile(profile: BenchProfile, force = false) {
  const serialized = canonicalProfile(profile);
  const known = [...profiles].find(([, candidate]) => canonicalProfile(candidate) === serialized);
  if (known) profileKey = known[0];
  else {
    if (profileKey === "demo" || force) profileKey = "profile-" + profiles.size;
    profiles.set(profileKey, structuredClone(profile));
  }
}

function chooseProfile(profile: BenchProfile) {
  const { min, max } = profile.rail;
  stand = {
    ...stand, profile,
    initial: { ...stand.initial, x: clamp(stand.initial.x, min, max) },
    targetX: clamp(stand.targetX, min, max),
  };
  if (driveCheck()) stand = applyStandScenario(stand, stand.pulse);
}

byId("profile-choice").addEventListener("change", () => {
  profileKey = value("profile-choice");
  chooseProfile(profiles.get(profileKey)!);
  finishStandChange();
});

function formulaEditor() { return byId<HTMLTextAreaElement>("formula-source"); }

async function openFile(input: HTMLInputElement, maximum: number) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (file.size > maximum) throw new RangeError(`Размер файла превышает ${maximum / 1024} КиБ.`);
  return (await file.text()).replace(/^\uFEFF/, "");
}

byId("formula-example").addEventListener("click", async () => {
  try {
    const response = await fetch("/examples/controller.json");
    if (!response.ok) throw new Error("Не удалось загрузить пример.");
    formulaEditor().value = await response.text();
    say("Пример загружен в редактор.");
  } catch (error) { say((error as Error).message); }
});
byId("formula-import").addEventListener("change", async (event) => {
  try {
    const source = await openFile(event.currentTarget as HTMLInputElement, 16384);
    if (source !== undefined) {
      formulaEditor().value = source;
      compileFormula(source);
      say("Формулы загружены и проверены. Примените настройки.");
    }
  } catch (error) { say((error as Error).message); }
});
byId("formula-validate").addEventListener("click", () => {
  try { compileFormula(formulaEditor().value); say("Синтаксис, имена и единицы команды проверены."); }
  catch (error) { say((error as Error).message); }
});
byId("formula-export").addEventListener("click", () => {
  try {
    const source = formulaEditor().value;
    compileFormula(source);
    download("pendulum-controller.json", source, "application/json;charset=utf-8");
  } catch (error) { say((error as Error).message); }
});
byId("stand-import").addEventListener("change", async (event) => {
  try {
    const source = await openFile(event.currentTarget as HTMLInputElement, 128 * 1024);
    if (source === undefined) return;
    const file = parseStandFile(source, stand.profile.rail);
    if (file.kind === "profile") {
      rememberProfile(file.data, true);
      chooseProfile(file.data);
    } else if (file.kind === "experiment") {
      stand = file.data;
      rememberProfile(stand.profile, true);
      customSelected = !!stand.formula;
      if (stand.formula) {
        formulaEditor().value = stand.formula.source;
        byId<HTMLSelectElement>("formula-input").value = stand.formula.input;
      }
    } else {
      const { pid, targetX } = file.data;
      customSelected = false;
      stand = { ...stand, pid, targetX, control: "pid", pulse: "none", formula: undefined };
    }
    finishStandChange();
    say(file.kind === "pid" && file.data.profileName !== stand.profile.name ?
      `Пресет рассчитан для профиля «${file.data.profileName}». Проверьте коэффициенты.` : "Настройки загружены.");
  } catch (error) { say((error as Error).message); }
});
const jsonType = "application/json;charset=utf-8";
byId("profile-export").addEventListener("click", () => {
  download("pendulum-profile.json", formatStandFile({ version: 1, kind: "profile", data: stand.profile }), jsonType);
});
byId("experiment-export").addEventListener("click", () => {
  download("pendulum-experiment.json", formatStandFile({ version: 1, kind: "experiment", data: stand }), jsonType);
});
byId("pid-export").addEventListener("click", () => {
  const { pid, targetX, profile } = stand;
  download("pendulum-pid.json", formatStandFile({ version: 1, kind: "pid", data: { pid, targetX, profileName: profile.name } }), jsonType);
});

function showMode() {
  model = location.hash === "#stand" ? "stand" : "theory";
  const standMode = isStand();
  canvas.dataset.model = model;
  canvas.tabIndex = standMode ? 0 : -1;
  canvas.setAttribute("aria-label", standMode ? "Трёхмерная сцена стенда" : "Каретка с маятником");
  byId("mode-title").textContent = standMode ? "Мой стенд" : "Теория";
  byId("profile-label").textContent = standMode ? stand.profile.name : "Демонстрационный профиль";
  for (const id of ["stand-results", "stand-controls", "stand-notes", "stand-files", "camera"]) byId(id).hidden = !standMode;
  for (const id of ["interaction-label", "theory-model", "theory-notes", "theory-scenario-label"]) byId(id).hidden = standMode;
  byId("comparisons").hidden = !standMode || !comparisons.length;
  byId("tab-" + model).setAttribute("aria-current", "page");
  byId("tab-" + (standMode ? "theory" : "stand")).removeAttribute("aria-current");
  finishStandChange();
}

window.addEventListener("hashchange", showMode);
showMode();
requestAnimationFrame(frame);
