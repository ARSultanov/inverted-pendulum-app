import { DOWNWARD, UPRIGHT } from "./contracts.ts";
import type { Disturbance, ForceCommand, Mechanics, StandCommand, State } from "./contracts.ts";
import { makeLqr } from "./controllers/lqr.ts";
import { makePid } from "./controllers/pid.ts";
import { makeSwingUp } from "./controllers/swing-up.ts";
import type { SwingSettings } from "./controllers/swing-up.ts";
import { Simulation } from "./simulation.ts";
import { makeStandPlant } from "./stand.ts";
import type { StandProfile } from "./stand.ts";
import { forceForAcceleration, makeTheoryPlant } from "./theory.ts";

export type DemoModel = "theory" | "stand";
export type DemoControl = "off" | "pid" | "lqr" | "swing-up";

interface DemoOptions {
  readonly initial?: State;
  readonly targetX?: number;
  readonly disturbance?: (time: number, state: State) => Disturbance;
}

const rodLength = 0.4;
const pendulumMass = 0.2;
const mechanics: Mechanics = {
  cartMass: 0.6,
  pendulumMass,
  rodLength,
  comDistance: rodLength / 2,
  comInertia: pendulumMass * rodLength ** 2 / 12,
  cartDamping: 0.08,
  pivotDamping: 0.0004,
  gravity: 9.81,
};
const rail = { min: -1.2, max: 1.2 };

export const theoryDemoProfile = {
  id: "demo-theory-v1",
  mechanics,
  rail,
  maxForce: 22,
} as const;

const transmission = { effectiveRadius: 0.02, motorTurnsPerPulleyTurn: 1 };
const fullStepsPerTurn = 200;
const microsteps = 16;
const stepsPerMetreDemo = fullStepsPerTurn * microsteps / (2 * Math.PI * transmission.effectiveRadius);

export const standDemoProfile: StandProfile & { readonly id: string } = {
  id: "demo-stand-v1",
  mechanics,
  rail,
  transmission,
  drive: {
    fullStepsPerTurn,
    microsteps,
    maxStepRate: 3 * stepsPerMetreDemo,
    maxStepAcceleration: 25 * stepsPerMetreDemo,
  },
  angleSensor: { kind: "as5600", countsPerTurn: 4096, direction: 1, zeroCount: 0, period: 0.005 },
  positionSensor: { kind: "encoder", resolution: 0.00002, period: 0.005 },
  switches: { left: -1, right: 1 },
};

export const demoTiming = { physicsStep: 0.001, controlPeriod: 0.005 } as const;

const pidGains = {
  kp: 34.2,
  ki: 0.4,
  kd: 5.65,
  integralLimit: 0.15,
  position: { kp: 0.112, kd: 0.152, tiltLimit: 0.18 },
} as const;

export const demoPid = {
  theory: { ...pidGains, profile: theoryDemoProfile.id, command: "force" },
  stand: { ...pidGains, profile: standDemoProfile.id, command: "acceleration" },
} as const;

export const demoLqr = {
  theory: { profile: theoryDemoProfile.id, command: "force", gains: [-3.7833297, -4.8075876, -31.0197398, -5.0083849] },
  stand: { profile: standDemoProfile.id, command: "acceleration", gains: [-5.3681964, -6.6845349, -42.4090819, -7.1873386] },
} as const;

export const demoSwing: SwingSettings = {
  energyGain: 4.5,
  positionGain: 5,
  velocityGain: 2.5,
  maxAcceleration: 20,
  kickAcceleration: 8,
  kickDuration: 0.15,
  captureAngle: 10 * Math.PI / 180,
  captureSpeed: 1.4,
};

const accelerationCommand = (value: number): StandCommand => ({ kind: "acceleration", value });
const forceCommand = (value: number): ForceCommand => ({ kind: "force", value });

export function createDemoSimulation(model: "theory", control: DemoControl, options?: DemoOptions): Simulation<ForceCommand>;
export function createDemoSimulation(model: "stand", control: DemoControl, options?: DemoOptions): Simulation<StandCommand>;
export function createDemoSimulation(model: DemoModel, control: DemoControl, options?: DemoOptions): Simulation<ForceCommand> | Simulation<StandCommand>;
export function createDemoSimulation(
  model: DemoModel,
  control: DemoControl,
  options: DemoOptions = {},
): Simulation<ForceCommand> | Simulation<StandCommand> {
  const initial = options.initial ?? (control === "swing-up" ? DOWNWARD : UPRIGHT);
  const common = { ...demoTiming, ...options, initial };
  if (model === "theory") {
    const convert = (state: State, acceleration: number) =>
      forceCommand(forceForAcceleration(mechanics, state, acceleration));
    const hold = makeLqr(demoLqr.theory, forceCommand);
    const controllers = {
      off: { reset() {}, update: () => ({ command: forceCommand(0), phase: "open-loop" as const }) },
      pid: makePid(demoPid.theory, convert),
      lqr: hold,
      "swing-up": makeSwingUp(mechanics, demoSwing, hold, convert),
    };
    return new Simulation({ ...common, plant: makeTheoryPlant(theoryDemoProfile), controller: controllers[control] });
  }
  const convert = (_state: State, acceleration: number) => accelerationCommand(acceleration);
  const hold = makeLqr(demoLqr.stand, accelerationCommand);
  const controllers = {
    off: { reset() {}, update: () => ({ command: accelerationCommand(0), phase: "open-loop" as const }) },
    pid: makePid(demoPid.stand, convert),
    lqr: hold,
    "swing-up": makeSwingUp(mechanics, demoSwing, hold, convert),
  };
  return new Simulation({ ...common, plant: makeStandPlant(standDemoProfile), controller: controllers[control] });
}
