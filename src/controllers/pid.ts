import { clamp, wrapAngle } from "../contracts.ts";
import type { Command, Controller, State } from "../contracts.ts";

export interface PidSettings {
  readonly kp: number;
  readonly ki: number;
  readonly kd: number;
  readonly integralLimit: number;
  readonly position?: { readonly kp: number; readonly kd: number; readonly tiltLimit: number };
}

export function makePid<C extends Command>(
  settings: PidSettings,
  toCommand: (state: State, acceleration: number) => C,
): Controller<C> {
  let integral = 0;
  return {
    reset() { integral = 0; },
    update({ observation, targetX, period }) {
      const { x, v, phi, omega } = observation;
      const position = settings.position;
      const tilt = position
        ? clamp(-position.kp * (x - targetX) - position.kd * v, -position.tiltLimit, position.tiltLimit)
        : 0;
      const error = wrapAngle(phi - tilt);
      integral = clamp(integral + error * period, -settings.integralLimit, settings.integralLimit);
      const acceleration = settings.kp * error + settings.ki * integral + settings.kd * omega;
      return { command: toCommand(observation, acceleration), phase: "hold" };
    },
  };
}
