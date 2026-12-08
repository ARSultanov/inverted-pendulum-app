import { clamp, wrapAngle } from "./contracts.ts";
import type {
  Disturbance, ForceCommand, Limit, Mechanics, Plant, Rail, State,
} from "./contracts.ts";

interface TheoryOptions {
  readonly mechanics: Mechanics;
  readonly rail: Rail;
  readonly maxForce: number; // N
}

// The cart and pendulum accelerations share the off-diagonal term m l cos(phi).
function massMatrix(mechanics: Mechanics, phi: number) {
  const angle = wrapAngle(phi);
  const sine = angle === Math.PI ? 0 : Math.sin(angle);
  const massDistance = mechanics.pendulumMass * mechanics.comDistance;
  const totalMass = mechanics.cartMass + mechanics.pendulumMass;
  const pivotInertia = mechanics.comInertia + massDistance * mechanics.comDistance;
  const coupling = massDistance * Math.cos(angle);
  const determinant = mechanics.cartMass * pivotInertia +
    mechanics.pendulumMass * mechanics.comInertia + (massDistance * sine) ** 2;
  return { sine, massDistance, totalMass, pivotInertia, coupling, determinant };
}

/** Controller force for the requested instantaneous acceleration without external disturbances. */
export function forceForAcceleration(mechanics: Mechanics, state: State, acceleration: number): number {
  const { sine, massDistance, pivotInertia, coupling, determinant } = massMatrix(mechanics, state.phi);
  const angularLoad = massDistance * mechanics.gravity * sine - mechanics.pivotDamping * state.omega;
  return (determinant * acceleration + coupling * angularLoad) / pivotInertia +
    mechanics.cartDamping * state.v - massDistance * sine * state.omega ** 2;
}

function derivative(mechanics: Mechanics, state: State, force: number, torque: number): State {
  const { sine, massDistance, totalMass, pivotInertia, coupling, determinant } = massMatrix(mechanics, state.phi);
  const horizontalLoad = force - mechanics.cartDamping * state.v + massDistance * sine * state.omega ** 2;
  const angularLoad = torque + massDistance * mechanics.gravity * sine - mechanics.pivotDamping * state.omega;
  return {
    x: state.v,
    v: (pivotInertia * horizontalLoad - coupling * angularLoad) / determinant,
    phi: state.omega,
    omega: (totalMass * angularLoad - coupling * horizontalLoad) / determinant,
  };
}

function advance(state: State, rate: State, dt: number): State {
  return {
    x: state.x + dt * rate.x,
    v: state.v + dt * rate.v,
    phi: state.phi + dt * rate.phi,
    omega: state.omega + dt * rate.omega,
  };
}

function integrate(mechanics: Mechanics, state: State, dt: number, force: number, torque: number): State {
  const k1 = derivative(mechanics, state, force, torque);
  const k2 = derivative(mechanics, advance(state, k1, dt / 2), force, torque);
  const k3 = derivative(mechanics, advance(state, k2, dt / 2), force, torque);
  const k4 = derivative(mechanics, advance(state, k3, dt), force, torque);
  const meanRate = (a: number, b: number, c: number, d: number) => (a + 2 * b + 2 * c + d) / 6;
  return advance(state, {
    x: meanRate(k1.x, k2.x, k3.x, k4.x),
    v: meanRate(k1.v, k2.v, k3.v, k4.v),
    phi: meanRate(k1.phi, k2.phi, k3.phi, k4.phi),
    omega: meanRate(k1.omega, k2.omega, k3.omega, k4.omega),
  }, dt);
}

function railLimit(rail: Rail, x: number): "rail-left" | "rail-right" | undefined {
  if (x <= rail.min) return "rail-left";
  if (x >= rail.max) return "rail-right";
  return undefined;
}

export function makeTheoryPlant({ mechanics, rail, maxForce }: TheoryOptions): Plant<ForceCommand> {
  let requestedForce = 0;
  return {
    reset() {
      requestedForce = 0;
    },
    observe(state) {
      const limit = railLimit(rail, state.x);
      return {
        ...state,
        leftLimit: limit === "rail-left",
        rightLimit: limit === "rail-right",
        positionSource: "true-state",
      };
    },
    setCommand(command) {
      requestedForce = command.value;
    },
    step(state, dt, disturbance: Disturbance) {
      const appliedForce = clamp(requestedForce, -maxForce, maxForce);
      const limits: Limit[] = [];
      if (appliedForce !== requestedForce) limits.push("force");

      const initialLimit = railLimit(rail, state.x);
      const next = initialLimit
        ? state
        : integrate(mechanics, state, dt, appliedForce + disturbance.force, disturbance.torque);
      const cartAcceleration = (next.v - state.v) / dt;
      const limit = initialLimit ?? railLimit(rail, next.x);

      if (limit) {
        limits.push(limit);
        return {
          state: { ...next, x: limit === "rail-left" ? rail.min : rail.max, v: 0 },
          limits,
          appliedForce,
          cartAcceleration,
          stopped: true,
        };
      }
      return { state: next, limits, appliedForce, cartAcceleration };
    },
  };
}
