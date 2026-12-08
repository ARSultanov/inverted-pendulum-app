import { compileFormula } from "../src/controllers/formula.ts";
import type { PidSettings } from "../src/controllers/pid.ts";
import { stepsPerMetre } from "../src/stand.ts";
import type { Gains } from "./experiment.ts";
import { defaultStand, sourceGroups, type BenchProfile, type Source, type StandExperiment } from "./stand-experiment.ts";
import { validateStandGeometry } from "./stand-settings.ts";

type JsonRecord = Record<string, unknown>;
const maxFileSize = 128 * 1024;
const restrictedKeys = ["__proto__", "constructor", "prototype"];
const sources = ["example", "measured", "estimated"] as const;
const controls = ["off", "pid", "lqr", "swing-up"] as const;
const scenarios = ["none", "torque", "left-switch", "right-switch"] as const;
const inputModes = ["sensor", "true-state"] as const;

function problem(field: string, reason: string): never { throw new RangeError(`${field} — ${reason}`); }

function object(value: unknown, field: string): JsonRecord {
  if (!value || Array.isArray(value) || typeof value !== "object") problem(field, "ожидался объект");
  if (Object.keys(value).some(key => restrictedKeys.includes(key))) problem(field, "недопустимый ключ");
  return value as JsonRecord;
}

function numeric(value: unknown, field: string, min: number, max: number, integer = false): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    problem(field, `ожидалось ${integer ? "целое " : ""}число в диапазоне ${min}…${max}`);
  }
  return value;
}

function oneOf<T extends string | number>(value: unknown, field: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) problem(field, `допустимые значения: ${allowed.join(", ")}`);
  return value as T;
}

function text(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) problem(field, `ожидался непустой текст до ${maxLength} символов`);
  return value;
}

function rule(parent: JsonRecord, field: string) {
  const data = object(parent[field], field);
  return (key: string, min: number, max: number, integer = false) => numeric(data[key], field + "." + key, min, max, integer);
}

function profileFrom(value: unknown): BenchProfile {
  const data = object(value, "profile");
  const n = rule(data, "mechanics"), rail = rule(data, "rail"), switches = rule(data, "switches");
  const view = rule(data, "view"), drive = rule(data, "drive");
  const railMin = rail("min", -30, 0), railMax = rail("max", 0, 30);
  const viewData = object(data.view, "view");
  const angle = rule(data, "angleSensor"), position = rule(data, "positionSensor"), transmission = rule(data, "transmission");
  const angleData = object(data.angleSensor, "angleSensor"), positionData = object(data.positionSensor, "positionSensor");
  const transmissionData = object(data.transmission, "transmission");
  const sourceData = object(data.sources, "sources");
  const provenance: Record<string, Source> = {};
  for (const [key, value] of Object.entries(sourceData)) {
    if (!Object.hasOwn(sourceGroups, key)) problem("sources." + key, "неизвестная группа");
    provenance[key] = oneOf(value, "sources." + key, sources);
  }
  const profile: BenchProfile = {
    name: text(data.name, "profile.name", 100), sources: provenance,
    mechanics: {
      cartMass: n("cartMass", .01, 100), pendulumMass: n("pendulumMass", .01, 100),
      rodLength: n("rodLength", .01, 5), comDistance: n("comDistance", .001, 5), comInertia: n("comInertia", .000001, 100),
      cartDamping: n("cartDamping", 0, 10), pivotDamping: n("pivotDamping", 0, .1), gravity: n("gravity", .1, 100),
    },
    rail: { min: railMin, max: railMax },
    switches: { left: switches("left", -30, 30), right: switches("right", -30, 30) },
    transmission: {
      motorTurnsPerPulleyTurn: transmission("motorTurnsPerPulleyTurn", .01, 100),
      ...(Object.hasOwn(transmissionData, "effectiveRadius") ? { effectiveRadius: transmission("effectiveRadius", .001, 1) } :
        { toothPitch: transmission("toothPitch", .0001, .1), pulleyTeeth: transmission("pulleyTeeth", 4, 1000, true) }),
    },
    drive: {
      fullStepsPerTurn: drive("fullStepsPerTurn", 1, 10000, true), microsteps: drive("microsteps", 1, 1024, true),
      maxStepRate: drive("maxStepRate", Number.MIN_VALUE, 1e15), maxStepAcceleration: drive("maxStepAcceleration", Number.MIN_VALUE, 1e15),
    },
    angleSensor: {
      kind: oneOf(angleData.kind, "angleSensor.kind", ["as5600", "shaft"]),
      countsPerTurn: angle("countsPerTurn", 2, 1e7, true), direction: oneOf(angleData.direction, "angleSensor.direction", [1, -1]),
      zeroCount: angle("zeroCount", -1e7, 1e7, true), period: angle("period", .001, 1),
      ...(angleData.rawUprightCount === undefined ? {} : { rawUprightCount: angle("rawUprightCount", -1e7, 1e7, true) }),
    },
    positionSensor: {
      period: position("period", .001, 1),
      ...(oneOf(positionData.kind, "positionSensor.kind", ["steps", "encoder"]) === "steps" ? { kind: "steps" } :
        { kind: "encoder", resolution: position("resolution", 1e-8, 1) }),
    },
    view: {
      railLength: viewData.railLength === undefined ? railMax - railMin : view("railLength", .1, 40),
      railWidth: view("railWidth", .001, 5), cartLength: view("cartLength", .001, 5), cartWidth: view("cartWidth", .001, 5),
      pivotHeight: view("pivotHeight", .001, 5), idlerRadius: view("idlerRadius", .001, 5),
      beltWidth: view("beltWidth", .001, 5), motorLength: view("motorLength", .001, 5),
    },
  };
  validateStandGeometry(profile);
  numeric(profile.rail.max - profile.rail.min, "rail.max - rail.min", .1, 30);
  const multiplier = stepsPerMetre(profile);
  numeric(profile.drive.maxStepRate / multiplier, "drive.maxStepRate / stepsPerMetre", .001 - 1e-12, 30 + 1e-12);
  numeric(profile.drive.maxStepAcceleration / multiplier, "drive.maxStepAcceleration / stepsPerMetre", .001 - 1e-12, 100 + 1e-12);
  return profile;
}

interface PidPreset {
  pid: PidSettings;
  targetX: number;
  profileName: string;
}

function readPid(data: JsonRecord, rail: BenchProfile["rail"]): Pick<PidPreset, "pid" | "targetX"> {
  const n = rule(data, "pid");
  const pidData = object(data.pid, "pid");
  let position: PidSettings["position"];
  if (pidData.position !== undefined) {
    const p = rule(pidData, "position");
    position = { kp: p("kp", -1000, 1000), kd: p("kd", -1000, 1000), tiltLimit: p("tiltLimit", 0, 1.5) };
  }
  return {
    targetX: numeric(data.targetX, "targetX", rail.min, rail.max),
    pid: { kp: n("kp", -10000, 10000), ki: n("ki", -10000, 10000), kd: n("kd", -10000, 10000), integralLimit: n("integralLimit", 0, 100), position },
  };
}

function experimentFrom(value: unknown): StandExperiment {
  const data = object(value, "experiment");
  const profile = profileFrom(data.profile);
  const initial = rule(data, "initial"), { min, max } = profile.rail;
  const level = oneOf(data.level, "level", [1, 2, 3] as const);
  const control = oneOf(data.control, "control", controls);
  const pulse = oneOf(data.pulse, "pulse", scenarios);
  const driveCheck = pulse === "left-switch" || pulse === "right-switch";
  if (level === 1 && (control !== "pid" || driveCheck)) problem("level", "первый уровень предназначен для PID");
  let formula: StandExperiment["formula"];
  if (data.formula !== undefined) {
    if (level !== 3 || control !== "off" || driveCheck) problem("formula", "выберите полный эксперимент с пользовательским регулятором");
    const raw = object(data.formula, "formula");
    const source = text(raw.source, "formula.source", 16384);
    compileFormula(source);
    formula = { source, input: oneOf(raw.input, "formula.input", inputModes) };
  }
  if (!Array.isArray(data.gains) || data.gains.length !== 4) problem("gains", "ожидались четыре коэффициента LQR");
  return {
    ...defaultStand(), ...readPid(data, profile.rail), profile, level, control, pulse, formula,
    controlPeriod: numeric(data.controlPeriod, "controlPeriod", .001, 1),
    initial: { x: initial("x", min, max), v: initial("v", -20, 20), phi: initial("phi", -2 * Math.PI, 2 * Math.PI), omega: initial("omega", -20 * Math.PI, 20 * Math.PI) },
    gains: data.gains.map((gain, index) => numeric(gain, "gains." + index, -10000, 10000)) as Gains,
  };
}

type StandFile =
  | { kind: "profile"; version: 1; data: BenchProfile }
  | { kind: "experiment"; version: 1; data: StandExperiment }
  | { kind: "pid"; version: 1; data: PidPreset };

export function parseStandFile(source: string, rail: BenchProfile["rail"]): StandFile {
  if (new TextEncoder().encode(source).length > maxFileSize) problem("Файл", "размер превышает 128 КиБ");
  const root = object(JSON.parse(source), "Файл");
  if (root.version !== 1) problem("version", "поддерживается версия 1");
  switch (root.kind) {
    case "profile": return { kind: "profile", version: 1, data: profileFrom(root.data) };
    case "experiment": {
      const data = experimentFrom(root.data);
      if (Math.abs(data.controlPeriod * 1000 - Math.round(data.controlPeriod * 1000)) > 1e-9) {
        problem("controlPeriod", "такт должен быть кратен 1 мс");
      }
      return { kind: "experiment", version: 1, data };
    }
    case "pid": {
      const data = object(root.data, "pid");
      return { kind: "pid", version: 1, data: { ...readPid(data, rail), profileName: text(data.profileName, "profileName", 100) } };
    }
    default: return problem("kind", "допустимы profile, experiment и pid");
  }
}

export function formatStandFile(file: StandFile) { return JSON.stringify(file, null, 2) + "\n"; }
