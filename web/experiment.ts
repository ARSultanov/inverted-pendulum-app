import { DOWNWARD, wrapAngle } from "../src/contracts.ts";
import type { Command, Disturbance, ForceCommand, Sample, State } from "../src/contracts.ts";
import { demoLqr, demoPid, demoSwing, demoTiming, theoryDemoProfile } from "../src/demo.ts";
import type { DemoControl } from "../src/demo.ts";
import { makeLqr } from "../src/controllers/lqr.ts";
import { makePid } from "../src/controllers/pid.ts";
import type { PidSettings } from "../src/controllers/pid.ts";
import { makeSwingUp } from "../src/controllers/swing-up.ts";
import { Simulation } from "../src/simulation.ts";
import { forceForAcceleration, makeTheoryPlant } from "../src/theory.ts";

export const DEG = 180 / Math.PI;
export const physicsStep = demoTiming.physicsStep;
export type Gains = [number, number, number, number];
export interface TheoryExperiment {
  model: "theory";
  mechanics: typeof theoryDemoProfile.mechanics;
  rail: typeof theoryDemoProfile.rail;
  maxForce: number;
  initial: State;
  control: DemoControl;
  targetX: number;
  pid: PidSettings;
  gains: Gains;
  homogeneous: boolean;
}

export function defaultTheory(control: DemoControl = "lqr"): TheoryExperiment {
  return {
    model: "theory",
    mechanics: { ...theoryDemoProfile.mechanics },
    rail: { ...theoryDemoProfile.rail },
    maxForce: theoryDemoProfile.maxForce,
    initial: control === "swing-up" ? DOWNWARD : { x: 0, v: 0, phi: 5 / DEG, omega: 0 },
    control, targetX: 0,
    pid: demoPid.theory,
    gains: [...demoLqr.theory.gains],
    homogeneous: true,
  };
}

export function createTheory(config: TheoryExperiment, disturbance: (time: number, state: State) => Disturbance) {
  const command = (value: number): ForceCommand => ({ kind: "force", value });
  const convert = (state: State, acceleration: number) => command(forceForAcceleration(config.mechanics, state, acceleration));
  const hold = makeLqr({ profile: theoryDemoProfile.id, gains: config.gains }, command);
  const controllers = {
    off: { reset() {}, update: () => ({ phase: "open-loop" as const, command: command(0) }) },
    pid: makePid(config.pid, convert),
    lqr: hold,
    "swing-up": makeSwingUp(config.mechanics, demoSwing, hold, convert),
  };
  return new Simulation({ ...demoTiming, ...config, disturbance, plant: makeTheoryPlant(config), controller: controllers[config.control] });
}

export class Run {
  readonly simulation: Simulation<Command>;
  readonly history: Sample[] = [];
  readonly plot: Sample[] = [];
  latest?: Sample;
  capture?: number;
  settledAt?: number;
  maximumAngle = 0;
  holdLength = 0;
  #insideSince?: number;
  #lastPlotTime = -1;
  #lastEventCount = 0;
  #disturbed = false;
  goalStart = 0;

  constructor(simulation: Simulation<Command>) {
    this.simulation = simulation;
    this.maximumAngle = Math.abs(wrapAngle(simulation.state.phi)) * DEG;
  }

  step() {
    const sample = this.simulation.step();
    if (!sample) return;
    this.latest = sample;
    this.history.push(sample);
    const eventCount = this.simulation.events.length;
    if (sample.time - this.#lastPlotTime >= .019 || eventCount !== this.#lastEventCount || sample.applied.stopped) {
      this.plot.push(sample);
      this.#lastPlotTime = sample.time;
      while (this.plot.length > 1 && this.plot[0].time < sample.time - 20) this.plot.shift();
    }
    this.#lastEventCount = eventCount;
    if (sample.phase === "hold") {
      this.capture ??= this.simulation.events.find((event) => event.kind === "phase" && event.phase === "hold")?.time;
    }
    const angle = Math.abs(wrapAngle(sample.state.phi)) * DEG;
    this.maximumAngle = Math.max(this.maximumAngle, angle);
    const disturbed = sample.disturbance.force !== 0 || sample.disturbance.torque !== 0;
    if (disturbed !== this.#disturbed) {
      this.goalStart = sample.time - physicsStep;
      this.settledAt = this.#insideSince = undefined;
      this.holdLength = 0;
      this.#disturbed = disturbed;
    }
    if (!disturbed && sample.phase === "hold" && angle <= 2) {
      this.#insideSince ??= sample.time - physicsStep;
      this.holdLength = Math.max(this.holdLength, sample.time - this.#insideSince);
      if (this.holdLength >= 2 - 1e-10) this.settledAt ??= this.#insideSince;
    } else {
      this.#insideSince = undefined;
    }
    return sample;
  }
}
