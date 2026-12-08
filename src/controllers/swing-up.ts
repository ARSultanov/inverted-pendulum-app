import { clamp, wrapAngle } from "../contracts.ts";
import type { Command, Controller, Mechanics, State } from "../contracts.ts";

export interface SwingSettings {
  readonly energyGain: number;
  readonly positionGain: number;
  readonly velocityGain: number;
  readonly maxAcceleration: number;
  readonly kickAcceleration: number;
  readonly kickDuration: number;
  readonly captureAngle: number; // rad
  readonly captureSpeed: number; // rad/s
}

export function makeSwingUp<C extends Command>(
  mechanics: Mechanics,
  settings: SwingSettings,
  hold: Controller<C>,
  toCommand: (state: State, acceleration: number) => C,
): Controller<C> {
  const gravityMoment = mechanics.pendulumMass * mechanics.gravity * mechanics.comDistance;
  const pivotInertia = mechanics.comInertia + mechanics.pendulumMass * mechanics.comDistance ** 2;
  let holding = false;
  let kick = false;
  return {
    reset() {
      hold.reset();
      holding = false;
      kick = false;
    },
    update(input) {
      const { observation, targetX, time } = input;
      const { x, v, phi, omega } = observation;
      const angle = wrapAngle(phi);
      if (holding || (Math.abs(angle) <= settings.captureAngle && Math.abs(omega) <= settings.captureSpeed)) {
        holding = true;
        return hold.update(input);
      }
      if (time === 0) {
        kick = Math.abs(Math.abs(angle) - Math.PI) < 0.02 && Math.abs(omega) < 0.1;
      }
      // Target energy is the zero-velocity upright energy. Cart acceleration changes it
      // at a rate proportional to -acceleration * omega * cos(phi).
      const energyError = (0.5 * pivotInertia * omega ** 2 +
        gravityMoment * (Math.cos(phi) - 1)) / gravityMoment;
      const pump = kick && time < settings.kickDuration
        ? settings.kickAcceleration
        : settings.energyGain * energyError * omega * Math.cos(phi);
      const acceleration = clamp(
        pump - settings.positionGain * (x - targetX) - settings.velocityGain * v,
        -settings.maxAcceleration,
        settings.maxAcceleration,
      );
      return { command: toCommand(observation, acceleration), phase: "swing-up" };
    },
  };
}
