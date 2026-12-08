import { stepsPerMetre } from "../src/stand.ts";
import { byId, number, numberFields } from "./fields.ts";
import { sourceGroups, type BenchProfile, type Source, type StandExperiment } from "./stand-experiment.ts";

const mechanics = [
  ["cartMass", "Масса каретки · кг", .01, 100],
  ["pendulumMass", "Масса маятника · кг", .01, 100],
  ["rodLength", "Полная длина · м", .01, 5],
  ["comDistance", "Плечо ЦМ · м", .001, 5],
  ["comInertia", "Инерция в ЦМ · кг·м²", .000001, 100],
  ["cartDamping", "Трение каретки · Н·с/м", 0, 10],
  ["pivotDamping", "Трение шарнира · Н·м·с/рад", 0, .1],
  ["gravity", "Свободное падение · м/с²", .1, 100],
] as const;
const views = [
  ["railWidth", "Ширина рельса · м"],
  ["cartLength", "Длина каретки · м"],
  ["cartWidth", "Ширина каретки · м"],
  ["pivotHeight", "Высота шарнира · м"],
  ["idlerRadius", "Радиус ведомого шкива · м"],
  ["beltWidth", "Ширина ремня · м"],
  ["motorLength", "Длина корпуса мотора · м"],
] as const;

const sourceLabels = { example: "Демо", measured: "Измерено", estimated: "Оценено" };
export function select(parent: HTMLElement, id: string, label: string, options: Record<string, string>, value: string) {
  const row = document.createElement("label");
  const input = document.createElement("select");
  input.id = id;
  for (const [key, title] of Object.entries(options)) input.add(new Option(title, key));
  input.value = value;
  row.append(label, input);
  parent.append(row);
  return input;
}

export function value(id: string) { return byId<HTMLSelectElement>(id).value; }

export function showStandSettings(config: StandExperiment) {
  const profile = config.profile;
  const { rail, transmission, drive, switches, angleSensor, positionSensor, sources } = profile;
  const fields = byId("stand-model-fields");
  const pitch = "toothPitch" in transmission;
  const steps = stepsPerMetre(profile);
  numberFields(fields, [
    { id: "track", label: "Полезный ход · м", value: rail.max - rail.min, min: .1, max: 30 },
    { id: "origin", label: "Ноль от левого края · м", value: -rail.min, min: 0, max: 30 },
    { id: "rail-length", label: "Длина корпуса рельса · м", value: profile.view.railLength, min: .1, max: 40 },
    ...mechanics.map(([id, label, min, max]) => ({ id, label, min, max, value: profile.mechanics[id] })),
    ...views.map(([id, label]) => ({ id, label, min: .001, max: 5, value: profile.view[id] })),
    { id: "radius", label: "Радиус ведущего шкива · м", value: pitch ? transmission.toothPitch * transmission.pulleyTeeth / (2 * Math.PI) : transmission.effectiveRadius, min: .001, max: 1 },
    { id: "pitch", label: "Шаг ремня · м", value: pitch ? transmission.toothPitch : .002, min: .0001, max: .1 },
    { id: "teeth", label: "Зубьев ведущего шкива", value: pitch ? transmission.pulleyTeeth : 63, min: 4, max: 1000, step: 1 },
    { id: "ratio", label: "Обороты мотора / шкива", value: transmission.motorTurnsPerPulleyTurn, min: .01, max: 100 },
    { id: "full-steps", label: "Полных шагов / оборот", value: drive.fullStepsPerTurn, min: 1, max: 10000, step: 1 },
    { id: "microsteps", label: "Микрошагов / шаг", value: drive.microsteps, min: 1, max: 1024, step: 1 },
    { id: "max-speed", label: "Максимальная скорость · м/с", value: Math.min(30, Math.max(.001, drive.maxStepRate / steps)), min: .001, max: 30 },
    { id: "max-accel", label: "Предельный разгон · м/с²", value: Math.min(100, Math.max(.001, drive.maxStepAcceleration / steps)), min: .001, max: 100 },
    { id: "period", label: "Такт управления · мс", value: Math.round(config.controlPeriod * 1000), min: 1, max: 1000, step: 1 },
    { id: "left-limit", label: "Левая зона · м", value: switches.left, min: -30, max: 30 },
    { id: "right-limit", label: "Правая зона · м", value: switches.right, min: -30, max: 30 },
    { id: "angle-counts", label: "Отсчётов / оборот", value: angleSensor.countsPerTurn, min: 2, max: 1e7, step: 1 },
    { id: "angle-zero", label: "Текущий нуль · отсчёты", value: angleSensor.zeroCount, min: -1e7, max: 1e7, step: 1 },
    { id: "angle-raw", label: "Отсчёт в верхней точке", value: angleSensor.rawUprightCount ?? 0, min: -1e7, max: 1e7, step: 1 },
    { id: "angle-period", label: "Период датчика угла · мс", value: angleSensor.period * 1000, min: 1, max: 1000 },
    { id: "position-resolution", label: "Дискретность положения · м", value: positionSensor.kind === "encoder" ? positionSensor.resolution : .00002, min: 1e-8, max: 1 },
    { id: "position-period", label: "Период датчика каретки · мс", value: positionSensor.period * 1000, min: 1, max: 1000 },
  ]);
  const nameRow = document.createElement("label");
  const name = document.createElement("input");
  name.type = "text";
  name.id = "profile-name";
  name.value = profile.name;
  name.maxLength = 100;
  name.required = true;
  nameRow.append("Имя профиля", name);
  fields.prepend(nameRow);
  const transmissionMode = select(fields, "transmission", "Пересчёт ремня", { radius: "По радиусу", pitch: "По зубьям" }, pitch ? "pitch" : "radius");
  select(fields, "angle-kind", "Энкодер угла", { as5600: "AS5600", shaft: "Валовый" }, angleSensor.kind);
  select(fields, "angle-direction", "Направление отсчёта", { 1: "Прямое", "-1": "Обратное" }, String(angleSensor.direction));
  const positionKind = select(fields, "position-kind", "Датчик каретки", { encoder: "Энкодер", steps: "Микрошаги" }, positionSensor.kind);
  const update = () => {
    byId<HTMLInputElement>("radius").disabled = transmissionMode.value === "pitch";
    byId<HTMLInputElement>("pitch").disabled = transmissionMode.value === "radius";
    byId<HTMLInputElement>("teeth").disabled = transmissionMode.value === "radius";
    byId<HTMLInputElement>("position-resolution").disabled = positionKind.value === "steps";
  };
  transmissionMode.addEventListener("change", update);
  positionKind.addEventListener("change", update);
  update();
  const provenance = byId("sources-fields");
  provenance.replaceChildren();
  for (const [key, label] of Object.entries(sourceGroups)) {
    select(provenance, "source-" + key, label, sourceLabels, sources[key] ?? "example");
  }
}

export function readStandSettings(config: StandExperiment): StandExperiment {
  const old = config.profile;
  const profile: BenchProfile = {
    ...old,
    name: byId<HTMLInputElement>("profile-name").value.trim(),
    mechanics: { ...old.mechanics },
    view: { ...old.view },
    rail: { min: -number("origin"), max: number("track") - number("origin") },
    switches: { left: number("left-limit"), right: number("right-limit") },
    transmission: {
      motorTurnsPerPulleyTurn: number("ratio"),
      ...(value("transmission") === "pitch" ? { toothPitch: number("pitch"), pulleyTeeth: number("teeth") } : { effectiveRadius: number("radius") }),
    },
    drive: { fullStepsPerTurn: number("full-steps"), microsteps: number("microsteps"), maxStepRate: 1, maxStepAcceleration: 1 },
    angleSensor: {
      kind: value("angle-kind") === "shaft" ? "shaft" : "as5600",
      countsPerTurn: number("angle-counts"),
      direction: value("angle-direction") === "-1" ? -1 : 1,
      zeroCount: number("angle-zero"), rawUprightCount: number("angle-raw"),
      period: number("angle-period") / 1000,
    },
    positionSensor: {
      period: number("position-period") / 1000,
      ...(value("position-kind") === "steps" ? { kind: "steps" } : { kind: "encoder", resolution: number("position-resolution") }),
    },
    sources: Object.fromEntries([...byId("sources-fields").querySelectorAll<HTMLSelectElement>("select")].map((input) => [input.id.slice(7), input.value as Source])),
  };
  const physical = { ...profile.mechanics };
  for (const [key] of mechanics) physical[key] = number(key);
  const view = { ...profile.view };
  view.railLength = number("rail-length");
  for (const [key] of views) view[key] = number(key);
  const multiplier = stepsPerMetre(profile);
  const drive = { ...profile.drive, maxStepRate: number("max-speed") * multiplier, maxStepAcceleration: number("max-accel") * multiplier };
  const updated = { ...profile, mechanics: physical, view, drive };
  validateStandGeometry(updated);
  return { ...config, profile: updated, controlPeriod: number("period") / 1000 };
}

export function validateStandGeometry(profile: BenchProfile) {
  const { rail, switches, mechanics } = profile;
  if (!profile.name) throw new RangeError("Введите имя профиля.");
  if (!(rail.min <= 0 && rail.max >= 0 && rail.min < rail.max)) throw new RangeError("Ноль каретки должен находиться на рельсе.");
  if (rail.max - rail.min > profile.view.railLength + 1e-10) throw new RangeError("Полезный ход не должен превышать длину корпуса рельса.");
  if (!(rail.min < switches.left && switches.left < switches.right && switches.right < rail.max)) {
    throw new RangeError("Концевики должны идти слева направо внутри физического хода.");
  }
  if (mechanics.comDistance > mechanics.rodLength) throw new RangeError("Центр масс должен находиться на стержне.");
}
