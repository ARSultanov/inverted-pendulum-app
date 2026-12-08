import { byId, checked, checkbox, number, numberFields } from "./fields.ts";
import { DEG, defaultTheory } from "./experiment.ts";
import type { Gains, TheoryExperiment } from "./experiment.ts";
import type { State } from "../src/contracts.ts";

export function showInitial(initial: State, rail: { min: number; max: number }) {
  numberFields(byId("initial-fields"), [
    { id: "initial-x", label: "Положение · м", value: initial.x, min: rail.min, max: rail.max },
    { id: "initial-phi", label: "Угол · °", value: initial.phi * DEG, min: -360, max: 360 },
    { id: "initial-v", label: "Скорость · м/с", value: initial.v, min: -20, max: 20 },
    { id: "initial-omega", label: "Угловая скорость · °/с", value: initial.omega * DEG, min: -3600, max: 3600 },
  ]);
}

export function readInitial(): State {
  return { x: number("initial-x"), phi: number("initial-phi") / DEG, v: number("initial-v"), omega: number("initial-omega") / DEG };
}

export function showGains(config: Pick<TheoryExperiment, "pid" | "targetX" | "gains" | "control" | "rail">) {
  const { control, pid, gains, targetX, rail } = config;
  const target = { id: "target-x", label: "Опорное положение · м", value: targetX, min: rail.min, max: rail.max };
  const parent = byId("gain-fields");
  if (control === "off") {
    parent.textContent = "Управляющая команда равна нулю.";
    return;
  }
  if (control === "pid") {
    const position = pid.position ?? defaultTheory().pid.position!;
    numberFields(parent, [
      { id: "kp", label: "P · пропорциональный", value: pid.kp, min: -10000, max: 10000 },
      { id: "ki", label: "I · интегральный", value: pid.ki, min: -10000, max: 10000 },
      { id: "kd", label: "D · дифференциальный", value: pid.kd, min: -10000, max: 10000 },
      { id: "integral", label: "Предел интеграла · рад·с", value: pid.integralLimit, min: 0, max: 100 },
      { id: "position-kp", label: "P положения · рад/м", value: position.kp, min: -1000, max: 1000 },
      { id: "position-kd", label: "D положения · рад·с/м", value: position.kd, min: -1000, max: 1000 },
      { id: "tilt-limit", label: "Опорный наклон · рад", value: position.tiltLimit, min: 0, max: 1.5 },
      target,
    ]);
    checkbox(parent, "position-loop", "Контур положения", !!pid.position);
    return;
  }
  numberFields(parent, [
    ...["Положение", "Скорость", "Угол", "Угловая скорость"].map((label, index) => ({
      id: "gain-" + index, label, value: gains[index], min: -10000, max: 10000,
    })),
    target,
  ]);
}

export function readGains<T extends Pick<TheoryExperiment, "pid" | "gains" | "targetX" | "control">>(config: T): T {
  const { control } = config;
  if (control === "off") return config;
  const targetX = number("target-x");
  if (control === "pid") {
    const position = checked("position-loop")
      ? { kp: number("position-kp"), kd: number("position-kd"), tiltLimit: number("tilt-limit") }
      : undefined;
    return { ...config, targetX, pid: { kp: number("kp"), ki: number("ki"), kd: number("kd"), integralLimit: number("integral"), position } };
  }
  const gains = [0, 1, 2, 3].map((index) => number("gain-" + index)) as Gains;
  return { ...config, targetX, gains };
}

const mechanicsFields = [
  { key: "cartMass", label: "Масса каретки · кг", min: .001, max: 100 },
  { key: "pendulumMass", label: "Масса стержня · кг", min: .001, max: 100 },
  { key: "rodLength", label: "Полная длина · м", min: .01, max: 5 },
  { key: "comDistance", label: "Плечо ЦМ · м", min: .001, max: 5 },
  { key: "comInertia", label: "Инерция в ЦМ · кг·м²", min: .000001, max: 100 },
  { key: "cartDamping", label: "Трение каретки · Н·с/м", min: 0, max: 10 },
  { key: "pivotDamping", label: "Трение шарнира · Н·м·с/рад", min: 0, max: .1 },
] as const;

export function showMechanics(config: TheoryExperiment) {
  const parent = byId("model-fields");
  numberFields(parent, [
    ...mechanicsFields.map(({ key, label, min, max }) => ({
      id: key, label, value: config.mechanics[key], min, max,
      disabled: config.homogeneous && (key === "comDistance" || key === "comInertia"),
    })),
    { id: "max-force", label: "Предельная сила · Н", value: config.maxForce, min: .01, max: 500 },
  ]);
  const homogeneous = checkbox(parent, "homogeneous", "Однородный стержень", config.homogeneous);
  const update = () => {
    const length = number("rodLength"), mass = number("pendulumMass");
    const centre = byId<HTMLInputElement>("comDistance"), inertia = byId<HTMLInputElement>("comInertia");
    centre.disabled = inertia.disabled = homogeneous.checked;
    if (homogeneous.checked && Number.isFinite(length) && Number.isFinite(mass)) {
      centre.value = String(length / 2);
      inertia.value = String(mass * length ** 2 / 12);
    }
  };
  homogeneous.addEventListener("change", update);
  byId("rodLength").addEventListener("input", update);
  byId("pendulumMass").addEventListener("input", update);
}

export function readMechanics(config: TheoryExperiment): TheoryExperiment {
  const mechanics = { ...config.mechanics };
  for (const { key } of mechanicsFields) mechanics[key] = number(key);
  if (mechanics.comDistance > mechanics.rodLength) throw new RangeError("Центр масс должен находиться на стержне.");
  return { ...config, mechanics, maxForce: number("max-force"), homogeneous: checked("homogeneous") };
}
