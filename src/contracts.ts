/** SI units. Positive cart displacement and positive pendulum tilt point right. */
export interface State {
  readonly x: number; // m, relative to the cart origin
  readonly v: number; // m/s
  readonly phi: number; // rad, zero upright and pi downward
  readonly omega: number; // rad/s
}

export interface Rail {
  readonly min: number; // m
  readonly max: number; // m
}

export interface Mechanics {
  readonly cartMass: number; // kg
  readonly pendulumMass: number; // kg
  readonly rodLength: number; // m, full length
  readonly comDistance: number; // m, pivot to center of mass
  readonly comInertia: number; // kg m^2
  readonly cartDamping: number; // N s/m
  readonly pivotDamping: number; // N m s/rad
  readonly gravity: number; // m/s^2
}

export interface ForceCommand { readonly kind: "force"; readonly value: number } // N
export interface VelocityCommand { readonly kind: "velocity"; readonly value: number } // m/s
export interface AccelerationCommand { readonly kind: "acceleration"; readonly value: number } // m/s^2
export type StandCommand = VelocityCommand | AccelerationCommand;
export type Command = ForceCommand | StandCommand;

export interface Disturbance {
  readonly force: number; // N, applied to the force-driven cart
  readonly torque: number; // N m, positive in the direction of phi
}

export interface Observation extends State {
  readonly leftLimit: boolean;
  readonly rightLimit: boolean;
  readonly positionSource: "true-state" | "encoder" | "steps";
}

export type Limit = "force" | "speed" | "acceleration" | "left-switch" | "right-switch" |
  "left-block" | "right-block" | "rail-left" | "rail-right";

export interface StepResult {
  readonly state: State;
  readonly limits: readonly Limit[]; // active during this physics step
  readonly appliedForce?: number; // N, theory only, excluding external force
  readonly cartAcceleration: number; // m/s^2
  readonly targetVelocity?: number; // m/s, drive target after limits
  readonly stepRate?: number; // signed steps/s, mean emitted rate over this step
  readonly stepPosition?: number; // signed count accumulated from the initial position
  readonly stopped?: boolean; // physical rail boundary
}

export interface Plant<C extends Command> {
  reset(initial: State): void;
  observe(state: State, time: number): Observation;
  setCommand(command: C, controlPeriod: number): void;
  step(state: State, dt: number, disturbance: Disturbance): StepResult;
}

export type Phase = "open-loop" | "swing-up" | "hold";
export interface ControlInput {
  readonly observation: Observation;
  readonly targetX: number;
  readonly period: number; // s
  readonly time: number; // s
}

export interface ControlOutput<C extends Command> {
  readonly command: C;
  readonly phase: Phase;
}

export interface Controller<C extends Command> {
  reset(): void;
  update(input: ControlInput): ControlOutput<C>;
}

export interface SimulationOptions<C extends Command> {
  readonly plant: Plant<C>;
  readonly controller: Controller<C>;
  readonly initial: State;
  readonly physicsStep: number; // s
  readonly controlPeriod: number; // s, whole number of physics steps
  readonly targetX?: number; // m
  readonly disturbance?: (time: number, state: State) => Disturbance;
  readonly controlObservation?: (measured: Observation, state: State) => Observation;
}

export interface Sample<C extends Command = Command> {
  readonly time: number; // s, end of physics step
  readonly state: State;
  readonly observation: Observation;
  readonly command: C; // held request used during this step
  readonly phase: Phase;
  readonly disturbance: Disturbance;
  readonly applied: StepResult;
}

export type SimulationEvent =
  | { readonly time: number; readonly kind: "phase"; readonly phase: Phase }
  | { readonly time: number; readonly kind: "disturbance"; readonly active: boolean }
  | { readonly time: number; readonly kind: "error"; readonly message: string }
  | { readonly time: number; readonly kind: "limit"; readonly limit: Limit };

export const NO_DISTURBANCE: Disturbance = { force: 0, torque: 0 };
export const UPRIGHT: State = { x: 0, v: 0, phi: 0, omega: 0 };
export const DOWNWARD: State = { ...UPRIGHT, phi: Math.PI };

export function wrapAngle(phi: number): number {
  const wrapped = phi % (2 * Math.PI);
  if (wrapped > Math.PI) return wrapped - 2 * Math.PI;
  if (wrapped <= -Math.PI) return wrapped + 2 * Math.PI;
  return wrapped;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
