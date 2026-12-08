import { clamp, wrapAngle } from "./contracts.ts";
import type { Limit, Mechanics, Observation, Plant, Rail, StandCommand, State } from "./contracts.ts";

type Transmission = {
  readonly motorTurnsPerPulleyTurn: number;
} & (
  { readonly effectiveRadius: number } |
  { readonly toothPitch: number; readonly pulleyTeeth: number }
);

interface AngleSensor {
  readonly kind: "as5600" | "shaft";
  readonly countsPerTurn: number;
  readonly direction: 1 | -1;
  readonly rawUprightCount?: number; // simulated count at the physical upright
  readonly zeroCount: number; // calibrated count subtracted by the virtual reader
  readonly period: number; // s
}

type PositionSensor = { readonly period: number } & (
  { readonly kind: "encoder"; readonly resolution: number } | // m/count
  { readonly kind: "steps" }
);

export interface StandProfile {
  readonly mechanics: Mechanics;
  readonly rail: Rail;
  readonly transmission: Transmission;
  readonly drive: {
    readonly fullStepsPerTurn: number;
    readonly microsteps: number;
    readonly maxStepRate: number; // microsteps/s
    readonly maxStepAcceleration: number; // microsteps/s^2
  };
  readonly angleSensor: AngleSensor;
  readonly positionSensor: PositionSensor;
  readonly switches: { readonly left: number; readonly right: number }; // m
}

export function stepsPerMetre({ transmission, drive }: StandProfile): number {
  const pitchCircumference = "effectiveRadius" in transmission
    ? 2 * Math.PI * transmission.effectiveRadius
    : transmission.pulleyTeeth * transmission.toothPitch;
  return drive.fullStepsPerTurn * drive.microsteps * transmission.motorTurnsPerPulleyTurn /
    pitchCircumference;
}

function readAngle(sensor: AngleSensor, phi: number): number {
  const radiansPerCount = 2 * Math.PI / sensor.countsPerTurn;
  const rawCount = Math.round((sensor.rawUprightCount ?? 0) + sensor.direction * phi / radiansPerCount);
  const measuredAngle = wrapAngle(sensor.direction * (rawCount - sensor.zeroCount) * radiansPerCount);
  return measuredAngle === 0 ? 0 : measuredAngle;
}

function sampleSensor(
  sensor: { time: number; value: number; rate: number },
  period: number,
  time: number,
  read: (sampleTime: number) => number,
  delta: (value: number, previous: number) => number,
) {
  // A small tolerance keeps equal nominal clock ticks aligned despite rounded time.
  const due = Math.floor((time + 1e-12 - sensor.time) / period);
  if (due < 1) return sensor;
  const sampleTime = sensor.time + due * period;
  const previous = due === 1 ? sensor.value : read(sampleTime - period);
  const value = read(sampleTime);
  return { time: sampleTime, value, rate: delta(value, previous) / period };
}

function advanceAngle(
  state: State,
  mechanics: Mechanics,
  acceleration: number,
  torque: number,
  dt: number,
): Pick<State, "phi" | "omega"> {
  const { pendulumMass, comDistance, comInertia, gravity, pivotDamping } = mechanics;
  const massDistance = pendulumMass * comDistance;
  const inertia = comInertia + massDistance * comDistance;
  const angularAcceleration = (phi: number, omega: number) => {
    const angle = wrapAngle(phi);
    const sine = angle === Math.PI ? 0 : Math.sin(angle);
    return (massDistance * (gravity * sine - acceleration * Math.cos(angle)) -
      pivotDamping * omega + torque) / inertia;
  };

  const k1Phi = state.omega;
  const k1Omega = angularAcceleration(state.phi, state.omega);
  const k2Phi = state.omega + dt * k1Omega / 2;
  const k2Omega = angularAcceleration(state.phi + dt * k1Phi / 2, k2Phi);
  const k3Phi = state.omega + dt * k2Omega / 2;
  const k3Omega = angularAcceleration(state.phi + dt * k2Phi / 2, k3Phi);
  const k4Phi = state.omega + dt * k3Omega;
  const k4Omega = angularAcceleration(state.phi + dt * k3Phi, k4Phi);

  return {
    phi: state.phi + dt * (k1Phi + 2 * k2Phi + 2 * k3Phi + k4Phi) / 6,
    omega: state.omega + dt * (k1Omega + 2 * k2Omega + 2 * k3Omega + k4Omega) / 6,
  };
}

function railLimit(rail: Rail, x: number): "rail-left" | "rail-right" | undefined {
  if (x <= rail.min) return "rail-left";
  if (x >= rail.max) return "rail-right";
  return undefined;
}

function pulsePosition(displacement: number, pulsesPerMetre: number): number {
  const pulses = displacement * pulsesPerMetre;
  const count = Math.floor(Math.abs(pulses) + 1e-10);
  return pulses < 0 && count !== 0 ? -count : count;
}

export function makeStandPlant(profile: StandProfile): Plant<StandCommand> {
  const { rail, mechanics, drive, switches, angleSensor, positionSensor } = profile;
  const pulsesPerMetre = stepsPerMetre(profile);
  const maxVelocity = drive.maxStepRate / pulsesPerMetre;
  const maxAcceleration = drive.maxStepAcceleration / pulsesPerMetre;
  if (![pulsesPerMetre, maxVelocity, maxAcceleration, angleSensor.countsPerTurn, angleSensor.period,
    positionSensor.period].every(value => Number.isFinite(value) && value > 0) ||
    !Number.isInteger(angleSensor.countsPerTurn) ||
    (positionSensor.kind === "encoder" &&
      !(Number.isFinite(positionSensor.resolution) && positionSensor.resolution > 0))) {
    throw new RangeError("Drive and sensor scales must be positive finite values.");
  }
  if (!(rail.min <= switches.left && switches.left < switches.right && switches.right <= rail.max)) {
    throw new RangeError("Switches must be ordered within the physical rail.");
  }

  let startX = 0;
  let actualVelocity = 0;
  let requestedVelocity = 0;
  let requestedAcceleration = maxAcceleration;
  let accelerationCommand = false;
  let stepPosition = 0;
  let observedState: State = { x: 0, v: 0, phi: 0, omega: 0 };
  let observedTime = 0;
  let angle = { time: 0, value: readAngle(angleSensor, 0), rate: 0 };
  let position = { time: 0, value: 0, rate: 0 };

  function readPosition(x: number): number {
    if (positionSensor.kind === "encoder") {
      return Math.round(x / positionSensor.resolution) * positionSensor.resolution;
    }
    return startX + pulsePosition(x - startX, pulsesPerMetre) / pulsesPerMetre;
  }

  return {
    reset(initial) {
      startX = initial.x;
      actualVelocity = initial.v;
      requestedVelocity = 0;
      requestedAcceleration = maxAcceleration;
      accelerationCommand = false;
      stepPosition = 0;
      observedState = initial;
      observedTime = 0;
      angle = { time: 0, value: readAngle(angleSensor, initial.phi), rate: 0 };
      position = { time: 0, value: readPosition(initial.x), rate: 0 };
    },
    observe(state, time): Observation {
      if (time > observedTime) {
        const sampleFraction = (sampleTime: number) =>
          clamp((sampleTime - observedTime) / (time - observedTime), 0, 1);
        angle = sampleSensor(angle, angleSensor.period, time, sampleTime =>
          readAngle(angleSensor, observedState.phi + (state.phi - observedState.phi) * sampleFraction(sampleTime)),
        (value, previous) => wrapAngle(value - previous));
        position = sampleSensor(position, positionSensor.period, time, sampleTime =>
          readPosition(observedState.x + (state.x - observedState.x) * sampleFraction(sampleTime)),
        (value, previous) => value - previous);
        observedState = state;
        observedTime = time;
      }
      return {
        x: position.value,
        v: position.rate,
        phi: angle.value,
        omega: angle.rate,
        leftLimit: state.x <= switches.left,
        rightLimit: state.x >= switches.right,
        positionSource: positionSensor.kind,
      };
    },
    setCommand(command, controlPeriod) {
      accelerationCommand = command.kind === "acceleration";
      requestedVelocity = command.kind === "velocity" ? command.value : actualVelocity + command.value * controlPeriod;
      requestedAcceleration = command.kind === "velocity" ? maxAcceleration : Math.abs(command.value);
    },
    step(state, dt, disturbance) {
      const limits = new Set<Limit>();
      const speedTarget = clamp(requestedVelocity, -maxVelocity, maxVelocity);
      if (speedTarget !== requestedVelocity || Math.abs(state.v) > maxVelocity) limits.add("speed");

      let next = state;
      let targetVelocity = speedTarget;
      let remaining = dt;
      let physicalLimit = railLimit(rail, next.x);

      function applySwitches(x: number) {
        const left = x <= switches.left;
        const right = x >= switches.right;
        if (left) limits.add("left-switch");
        if (right) limits.add("right-switch");
        const blockLeft = left && speedTarget < 0;
        const blockRight = right && speedTarget > 0;
        if (blockLeft) limits.add("left-block");
        if (blockRight) limits.add("right-block");
        targetVelocity = blockLeft || blockRight ? 0 : speedTarget;
        return { left, right, blocked: blockLeft || blockRight };
      }

      while (remaining > 0 && !physicalLimit) {
        const { left, right, blocked } = applySwitches(next.x);
        const braking = blocked || (left && next.v < 0) || (right && next.v > 0) ||
          Math.abs(next.v) > maxVelocity;
        const change = targetVelocity - next.v;
        const applyDriveRamp = braking || !accelerationCommand;
        const neededAcceleration = applyDriveRamp ? Math.abs(change) / remaining : requestedAcceleration;
        const rate = applyDriveRamp ? maxAcceleration : Math.min(maxAcceleration, requestedAcceleration);
        if (change !== 0 && neededAcceleration > maxAcceleration) limits.add("acceleration");

        const acceleration = Math.sign(change) * rate;
        const targetTime = acceleration === 0 ? Infinity : change / acceleration;
        const zeroTime = acceleration * next.v < 0 ? -next.v / acceleration : Infinity;
        let duration = Math.min(remaining, targetTime, zeroTime);

        // A segment cannot reverse direction. Locate the first switch or rail crossing inside it.
        const direction = Math.sign(next.v || acceleration);
        const edge = direction < 0 ? rail.min : rail.max;
        const switchPosition = direction < 0 ? switches.left : switches.right;
        const endX = next.x + (next.v + acceleration * duration / 2) * duration;
        const approachingSwitch = direction * (switchPosition - next.x) > 0;
        const boundary = approachingSwitch ? switchPosition : edge;
        const crosses = direction !== 0 && direction * (endX - boundary) >= 0;
        if (crosses) {
          const distance = direction * (boundary - next.x);
          const initialSpeed = direction * next.v;
          const boundarySpeed = Math.sqrt(Math.max(0, initialSpeed ** 2 + 2 * direction * acceleration * distance));
          duration = Math.min(duration, 2 * distance / (initialSpeed + boundarySpeed));
        }

        const endVelocity = duration === targetTime ? targetVelocity :
          duration === zeroTime ? 0 : next.v + acceleration * duration;
        next = {
          x: crosses ? boundary : endX,
          v: endVelocity,
          ...advanceAngle(next, mechanics, acceleration, disturbance.torque, duration),
        };
        remaining -= duration;
        physicalLimit = railLimit(rail, next.x);
      }
      applySwitches(next.x);

      const cartAcceleration = (next.v - state.v) / dt;
      if (physicalLimit) {
        limits.add(physicalLimit);
        next = { ...next, x: physicalLimit === "rail-left" ? rail.min : rail.max, v: 0 };
      }

      const previousStepPosition = stepPosition;
      stepPosition = pulsePosition(next.x - startX, pulsesPerMetre);
      actualVelocity = next.v;
      return {
        state: next,
        limits: [...limits],
        cartAcceleration,
        targetVelocity,
        stepRate: (stepPosition - previousStepPosition) / dt,
        stepPosition,
        stopped: physicalLimit !== undefined,
      };
    },
  };
}
