import { DOWNWARD, type Controller, type Disturbance, type StandCommand, type State } from "../src/contracts.ts";
import { makeLqr } from "../src/controllers/lqr.ts";
import { makePid } from "../src/controllers/pid.ts";
import { makeSwingUp } from "../src/controllers/swing-up.ts";
import { compileFormula } from "../src/controllers/formula.ts";
import { demoLqr, demoPid, demoSwing, demoTiming, standDemoProfile, type DemoControl } from "../src/demo.ts";
import { Simulation } from "../src/simulation.ts";
import { makeStandPlant, type StandProfile } from "../src/stand.ts";
import { DEG, type TheoryExperiment } from "./experiment.ts";

export type Source = "example" | "measured" | "estimated";
export const sourceGroups = {
  mechanics: "Механика", transmission: "Передача", drive: "Привод", angleSensor: "Энкодер угла",
  positionSensor: "Положение каретки", switches: "Концевики", view: "Размеры сцены",
};
export type StandView = {
  railLength: number;
  railWidth: number;
  cartLength: number;
  cartWidth: number;
  pivotHeight: number;
  idlerRadius: number;
  beltWidth: number;
  motorLength: number;
};
export interface BenchProfile extends StandProfile {
  name: string;
  view: StandView;
  sources: Record<string, Source>;
}
export interface StandExperiment extends Pick<TheoryExperiment, "initial" | "control" | "targetX" | "pid" | "gains"> {
  model: "stand";
  profile: BenchProfile;
  controlPeriod: number;
  level: 1 | 2 | 3;
  pulse: "none" | "torque" | "left-switch" | "right-switch";
  formula?: { source: string; input: "sensor" | "true-state" };
}

export function defaultStand(control: DemoControl = "lqr"): StandExperiment {
  const { id: _id, ...profile } = structuredClone(standDemoProfile);
  return {
    model: "stand",
    profile: {
      ...profile,
      name: "Демонстрационный стенд",
      angleSensor: { ...profile.angleSensor, rawUprightCount: 0 },
      view: { railLength: profile.rail.max - profile.rail.min, railWidth: .16, cartLength: .17, cartWidth: .13,
        pivotHeight: .075, idlerRadius: .019, beltWidth: .012, motorLength: .09 },
      sources: Object.fromEntries(Object.keys(sourceGroups).map(key => [key, "example"] as const)),
    },
    control, controlPeriod: demoTiming.controlPeriod, level: 3, pulse: "none",
    initial: control === "swing-up" ? DOWNWARD : { x: 0, v: 0, phi: 5 / DEG, omega: 0 },
    targetX: 0,
    pid: demoPid.stand,
    gains: [...demoLqr.stand.gains],
  };
}

export function createStand(config: StandExperiment, custom?: Controller<StandCommand>) {
  const { initial, controlPeriod, targetX, profile, pulse } = config;
  const acceleration = (value: number): StandCommand => ({ kind: "acceleration", value });
  const convert = (_state: State, value: number) => acceleration(value);
  const hold = makeLqr({ profile: standDemoProfile.id, gains: config.gains }, acceleration);
  const off: Controller<StandCommand> = { reset() {}, update: () => ({ phase: "open-loop", command: acceleration(0) }) };
  const controllers = {
    off,
    pid: makePid(config.pid, convert),
    lqr: hold,
    "swing-up": makeSwingUp(profile.mechanics, demoSwing, hold, convert),
  };
  const driveCheck = pulse === "left-switch" || pulse === "right-switch";
  const formula = !driveCheck && config.formula ? compileFormula(config.formula.source) : undefined;
  const direction = pulse === "left-switch" ? -1 : 1;
  const check: Controller<StandCommand> = {
    reset() {},
    update: ({ time }) => ({
      phase: "open-loop",
      command: { kind: "velocity", value: time < .6 ? direction * .3 : time < 1.2 ? -direction * .3 : 0 },
    }),
  };
  const disturbance = (time: number): Disturbance => ({ force: 0, torque: pulse === "torque" && time >= 1 && time < 1.1 ? .15 : 0 });
  return new Simulation({
    physicsStep: demoTiming.physicsStep, controlPeriod, initial, targetX, disturbance,
    plant: makeStandPlant(profile), controller: driveCheck ? check : formula?.createController() ?? custom ?? controllers[config.control],
    controlObservation: formula && config.formula?.input === "true-state" ?
      (measured, actual) => ({ ...measured, ...actual, positionSource: "true-state" }) : undefined,
  });
}

export function applyStandScenario(config: StandExperiment, pulse: StandExperiment["pulse"]): StandExperiment {
  if (pulse !== "left-switch" && pulse !== "right-switch") return { ...config, pulse };
  const { rail, switches } = config.profile;
  const x = pulse === "left-switch" ? switches.left + Math.min(.035, (switches.right - switches.left) / 4) :
    switches.right - Math.min(.035, (switches.right - switches.left) / 4);
  return { ...config, pulse, control: "off", formula: undefined, initial: { x: Math.max(rail.min, Math.min(rail.max, x)), v: 0, phi: 0, omega: 0 } };
}
