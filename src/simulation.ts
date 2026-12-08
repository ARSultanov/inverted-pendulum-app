import { NO_DISTURBANCE } from "./contracts.ts";
import type {
  Command, ControlOutput, Limit, Sample, SimulationEvent, SimulationOptions, State,
} from "./contracts.ts";

export class Simulation<C extends Command> {
  readonly #options: SimulationOptions<C>;
  readonly #controlTicks: number;
  readonly #events: SimulationEvent[] = [];
  #tick = 0;
  #state: State;
  #stopped = false;
  #output?: ControlOutput<C>;
  #activeLimits = new Set<Limit>();
  #disturbed = false;

  constructor(options: SimulationOptions<C>) {
    const { physicsStep, controlPeriod, initial, targetX = 0 } = options;
    const ratio = controlPeriod / physicsStep;
    const controlTicks = Math.round(ratio);
    if (!Number.isFinite(physicsStep) || physicsStep <= 0 ||
        !Number.isSafeInteger(controlTicks) || controlTicks < 1 ||
        Math.abs(ratio - controlTicks) > 1e-9) {
      throw new RangeError("Control period must be a positive whole number of physics steps");
    }
    if (![initial.x, initial.v, initial.phi, initial.omega, targetX].every(Number.isFinite)) {
      throw new RangeError("Initial state and target position must be finite");
    }
    this.#options = options;
    this.#controlTicks = controlTicks;
    this.#state = { ...initial };
    this.reset();
  }

  get time(): number { return this.#tick * this.#options.physicsStep; }
  get state(): State { return this.#state; }
  get stopped(): boolean { return this.#stopped; }
  get events(): readonly SimulationEvent[] { return this.#events; }

  reset(): void {
    this.#tick = 0;
    this.#state = { ...this.#options.initial };
    this.#stopped = false;
    this.#output = undefined;
    this.#events.length = 0;
    this.#activeLimits.clear();
    this.#disturbed = false;
    this.#options.plant.reset(this.#state);
    this.#options.controller.reset();
  }

  step(): Sample<C> | undefined {
    if (this.#stopped) return undefined;
    const { plant, controller, physicsStep, controlPeriod, targetX = 0, disturbance, controlObservation } = this.#options;
    const startTime = this.time;
    if (this.#tick % this.#controlTicks === 0) {
      const observed = plant.observe(this.#state, startTime);
      let next: ControlOutput<C>;
      try {
        next = controller.update({
          observation: controlObservation?.(observed, this.#state) ?? observed,
          targetX,
          period: controlPeriod,
          time: startTime,
        });
        if (!Number.isFinite(next.command.value)) throw new RangeError("Invalid command");
      } catch (error) {
        this.#events.push({ time: startTime, kind: "error", message: (error as Error).message });
        this.#stopped = true;
        throw error;
      }
      plant.setCommand(next.command, controlPeriod);
      if (next.phase !== this.#output?.phase) {
        this.#events.push({ time: startTime, kind: "phase", phase: next.phase });
      }
      this.#output = next;
    }
    const output = this.#output!;
    const external = disturbance?.(startTime, this.#state) ?? NO_DISTURBANCE;
    if (!Number.isFinite(external.force) || !Number.isFinite(external.torque)) {
      throw new RangeError(`Invalid disturbance at t=${startTime} s`);
    }
    const disturbed = external.force !== 0 || external.torque !== 0;
    if (disturbed !== this.#disturbed) {
      this.#events.push({ time: startTime, kind: "disturbance", active: disturbed });
      this.#disturbed = disturbed;
    }
    const applied = plant.step(this.#state, physicsStep, external);
    if (![applied.state.x, applied.state.v, applied.state.phi, applied.state.omega, applied.cartAcceleration].every(Number.isFinite)) {
      const message = "Численный расчёт вышел за пределы конечных значений.";
      this.#events.push({ time: startTime, kind: "error", message });
      this.#stopped = true;
      throw new RangeError(message);
    }
    this.#tick += 1;
    this.#state = applied.state;
    this.#stopped = applied.stopped ?? false;
    const active = new Set(applied.limits);
    for (const limit of active) {
      if (!this.#activeLimits.has(limit)) {
        this.#events.push({ time: this.time, kind: "limit", limit });
      }
    }
    this.#activeLimits = active;
    return {
      time: this.time,
      state: this.#state,
      observation: plant.observe(this.#state, this.time),
      command: output.command,
      phase: output.phase,
      disturbance: external,
      applied,
    };
  }
}
