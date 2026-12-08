import {
  DOWNWARD,
  NO_DISTURBANCE,
  UPRIGHT,
  wrapAngle,
  type Disturbance,
  type Limit,
  type Phase,
  type Sample,
  type SimulationEvent,
  type State,
} from "../src/contracts.ts";
import {
  createDemoSimulation,
  standDemoProfile,
  theoryDemoProfile,
  type DemoControl,
  type DemoModel,
} from "../src/demo.ts";

const DEGREES = 180 / Math.PI;
const ANGLE_BAND = 2 / DEGREES;
const HOLD_SECONDS = 2;
const RECOVERY_SECONDS = 5;
const SWING_TRANSITION_SECONDS = 15;
const POSITION_BAND = 0.02;
const EPSILON = 1e-9;

export const TORQUE_PULSE = { start: 1, end: 1.1, torque: 0.15 } as const;

export interface Scenario {
  readonly model: DemoModel;
  readonly control: DemoControl;
  readonly name: string;
  readonly initial: State;
  readonly targetX: number;
  readonly duration: number;
  readonly pulse?: typeof TORQUE_PULSE;
  readonly checkPosition?: boolean;
  readonly requireUprightThroughout?: boolean;
}

export interface HoldInterval {
  readonly start: number;
  readonly end: number;
}

export interface ScenarioResult {
  readonly samples: readonly Sample[];
  readonly events: readonly SimulationEvent[];
  readonly transition?: number;
  readonly hold?: HoldInterval;
  readonly maxAngleDegrees: number;
  readonly maxAbsPosition: number;
  readonly maxFinalPositionError?: number;
  readonly failures: readonly string[];
}

function findHold(
  samples: readonly Sample[],
  start: number,
  initial: State,
  initialIsEligible: boolean,
): HoldInterval | undefined {
  let intervalStart = initialIsEligible && Math.abs(wrapAngle(initial.phi)) <= ANGLE_BAND ? 0 : undefined;
  let previousTime = 0;
  for (const sample of samples) {
    if (
      sample.time + EPSILON >= start &&
      sample.phase === "hold" &&
      Math.abs(wrapAngle(sample.state.phi)) <= ANGLE_BAND
    ) {
      intervalStart ??= sample.time;
    } else {
      if (intervalStart !== undefined && previousTime - intervalStart + EPSILON >= HOLD_SECONDS) {
        return { start: intervalStart, end: previousTime };
      }
      intervalStart = undefined;
    }
    previousTime = sample.time;
  }
  if (intervalStart !== undefined && previousTime - intervalStart + EPSILON >= HOLD_SECONDS) {
    return { start: intervalStart, end: previousTime };
  }
  return undefined;
}

const models: readonly DemoModel[] = ["theory", "stand"];
const balanceControls: readonly DemoControl[] = ["pid", "lqr"];

export const acceptanceScenarios: readonly Scenario[] = models.flatMap((model) => {
  const balance = balanceControls.flatMap((control): Scenario[] => {
    const base = { model, control, targetX: 0 };
    return [
      { ...base, name: "exact upright", initial: UPRIGHT, duration: RECOVERY_SECONDS + HOLD_SECONDS, requireUprightThroughout: true },
      { ...base, name: "+5 deg", initial: { ...UPRIGHT, phi: 5 / DEGREES }, duration: RECOVERY_SECONDS + HOLD_SECONDS },
      { ...base, name: "-5 deg", initial: { ...UPRIGHT, phi: -5 / DEGREES }, duration: RECOVERY_SECONDS + HOLD_SECONDS },
      { ...base, name: "torque pulse", initial: UPRIGHT, duration: TORQUE_PULSE.end + RECOVERY_SECONDS + HOLD_SECONDS, pulse: TORQUE_PULSE },
      { ...base, name: "cart return", initial: { ...UPRIGHT, x: 0.10 }, duration: 12, checkPosition: true },
    ];
  });
  return [...balance, { model, control: "swing-up", name: "downward at rest", initial: DOWNWARD, targetX: 0, duration: 20 }];
});

export function runScenario(scenario: Scenario): ScenarioResult {
  const { model, control, initial, targetX, duration, pulse, checkPosition, requireUprightThroughout } = scenario;
  const disturbance = (time: number): Disturbance => {
    if (pulse && time + EPSILON >= pulse.start && time + EPSILON < pulse.end) {
      return { force: 0, torque: pulse.torque };
    }
    return NO_DISTURBANCE;
  };
  const simulation = createDemoSimulation(model, control, { initial, targetX, disturbance });
  const samples: Sample[] = [];
  const failures: string[] = [];
  let maxAngleDegrees = Math.abs(wrapAngle(initial.phi)) * DEGREES;
  let maxAbsPosition = Math.abs(initial.x);
  let angularImpulse = 0;
  while (simulation.time + EPSILON < duration) {
    const previousTime = simulation.time;
    let sample: Sample | undefined;
    try {
      sample = simulation.step();
    } catch (error) {
      failures.push(`simulation error at ${previousTime.toFixed(3)} s: ${error instanceof Error ? error.message : String(error)}`);
      break;
    }
    if (!sample) break;
    samples.push(sample);
    maxAngleDegrees = Math.max(maxAngleDegrees, Math.abs(wrapAngle(sample.state.phi)) * DEGREES);
    maxAbsPosition = Math.max(maxAbsPosition, Math.abs(sample.state.x));
    angularImpulse += (sample.time - previousTime) * sample.disturbance.torque;
  }

  const events = [...simulation.events];
  const transition = control === "swing-up"
    ? events.find((event) => event.kind === "phase" && event.phase === "hold")?.time
    : undefined;
  const recoveryStart = pulse?.end ?? 0;
  const hold = findHold(
    samples,
    control === "swing-up" ? transition ?? Infinity : recoveryStart,
    initial,
    control !== "swing-up" && recoveryStart === 0,
  );

  if (events.some((event) => event.kind === "limit" && (event.limit === "rail-left" || event.limit === "rail-right"))) {
    failures.push("physical rail contact");
  }
  const { rail } = model === "theory" ? theoryDemoProfile : standDemoProfile;
  const outsideRail = (x: number) => x <= rail.min || x >= rail.max;
  const boundarySample = samples.find(({ state }) => outsideRail(state.x));
  if (outsideRail(initial.x)) {
    failures.push(`initial true position ${initial.x.toFixed(3)} m reached a rail boundary`);
  } else if (boundarySample) {
    failures.push(`true position ${boundarySample.state.x.toFixed(3)} m reached a rail boundary at ${boundarySample.time.toFixed(3)} s`);
  }
  if (simulation.stopped || simulation.time + EPSILON < duration) {
    failures.push(`simulation stopped at ${simulation.time.toFixed(3)} s, planned ${duration.toFixed(3)} s`);
  }
  if (samples.some(({ state }) => ![state.x, state.v, state.phi, state.omega].every(Number.isFinite))) {
    failures.push("non-finite true state");
  }
  if (control === "swing-up" && (transition === undefined || transition > SWING_TRANSITION_SECONDS + EPSILON)) {
    failures.push(`no transition to hold by ${SWING_TRANSITION_SECONDS} s`);
  }
  if (!hold) {
    failures.push(`no continuous ${HOLD_SECONDS} s inside +/-2 deg in hold phase`);
  } else if (control !== "swing-up" && hold.start - recoveryStart > RECOVERY_SECONDS + EPSILON) {
    failures.push(`entered +/-2 deg ${(hold.start - recoveryStart).toFixed(3)} s after the start of recovery, limit ${RECOVERY_SECONDS} s`);
  }
  if (requireUprightThroughout && maxAngleDegrees > 2) {
    failures.push("upright run left +/-2 deg");
  }
  if (pulse && Math.abs(angularImpulse - (pulse.end - pulse.start) * pulse.torque) > EPSILON) {
    failures.push(`delivered angular impulse ${angularImpulse.toFixed(6)} N m s differs from the prescribed pulse`);
  }
  let maxFinalPositionError: number | undefined;
  if (checkPosition) {
    for (const { time, state } of samples) {
      if (time + EPSILON >= duration - HOLD_SECONDS) {
        maxFinalPositionError = Math.max(maxFinalPositionError ?? 0, Math.abs(state.x - targetX));
      }
    }
    if (maxFinalPositionError === undefined) {
      failures.push("no cart telemetry in the final position assessment window");
    } else if (maxFinalPositionError > POSITION_BAND) {
      failures.push(`cart position error reached ${maxFinalPositionError.toFixed(3)} m over the final ${HOLD_SECONDS} s, limit ${POSITION_BAND} m`);
    }
  }

  return { samples, events, transition, hold, maxAngleDegrees, maxAbsPosition, maxFinalPositionError, failures };
}

function statusAt(sample: Sample): string {
  const { time, phase, state, command } = sample;
  return `t=${time.toFixed(3)} s ${phase}, phi=${(wrapAngle(state.phi) * DEGREES).toFixed(2)} deg, ` +
    `omega=${state.omega.toFixed(3)} rad/s, x=${state.x.toFixed(3)} m, v=${state.v.toFixed(3)} m/s, ` +
    `${command.kind} command=${command.value.toFixed(3)}`;
}

export function formatScenario(scenario: Scenario, result: ScenarioResult): string {
  const { model, control, name, pulse, duration } = scenario;
  const { transition, hold, maxAngleDegrees, maxAbsPosition, maxFinalPositionError, failures, samples, events } = result;
  const stage = failures.length ? "FAIL" : "PASS";
  const lines = [
    `${stage} ${model} / ${control} / ${name}`,
    `  peak |phi|=${maxAngleDegrees.toFixed(2)} deg, peak |x|=${maxAbsPosition.toFixed(3)} m`,
  ];
  if (control === "swing-up") {
    lines.push(`  transition to hold ${transition === undefined ? "missing" : `at ${transition.toFixed(3)} s`}`);
  }
  if (hold) {
    const recovery = pulse ? ` (${(hold.start - pulse.end).toFixed(3)} s after pulse)` : "";
    lines.push(`  entered +/-2 deg at ${hold.start.toFixed(3)} s${recovery}, held for ${(hold.end - hold.start).toFixed(3)} s`);
  }

  if (maxFinalPositionError !== undefined) {
    lines.push(`  final ${HOLD_SECONDS} s peak position error ${maxFinalPositionError.toFixed(3)} m`);
  }

  const limits = new Map<Limit, string[]>();
  const phases = new Map<Phase, string[]>();
  for (const event of events) {
    const times = event.kind === "limit" ? limits.get(event.limit) : phases.get(event.phase);
    const time = event.time.toFixed(3);
    if (times) times.push(time);
    else if (event.kind === "limit") limits.set(event.limit, [time]);
    else phases.set(event.phase, [time]);
  }
  if (!limits.size) lines.push("  limits none");
  for (const [limit, times] of limits) lines.push(`  ${limit} at ${times.join(", ")} s`);

  if (failures.length) {
    for (const failure of failures) lines.push(`  ${failure}`);
    for (const [phase, times] of phases) lines.push(`  phase ${phase} at ${times.join(", ")} s`);
    const deadline = control === "swing-up" ? SWING_TRANSITION_SECONDS : (pulse?.end ?? 0) + RECOVERY_SECONDS;
    const atDeadline = samples.find((sample) => sample.time + EPSILON >= Math.min(deadline, duration));
    if (atDeadline) lines.push(`  at deadline ${statusAt(atDeadline)}`);
    const last = samples.at(-1);
    if (last) lines.push(`  last sample ${statusAt(last)}`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  let failed = false;
  for (const scenario of acceptanceScenarios) {
    const result = runScenario(scenario);
    console.log(formatScenario(scenario, result));
    failed ||= result.failures.length > 0;
  }
  if (failed) process.exitCode = 1;
}
