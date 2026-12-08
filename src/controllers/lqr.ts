import { wrapAngle } from "../contracts.ts";
import type { Command, Controller } from "../contracts.ts";

export interface LqrSettings {
  readonly profile: string;
  readonly gains: readonly [number, number, number, number]; // x, v, phi, omega
}

export function makeLqr<C extends Command>(
  { gains: [kx, kv, kphi, komega] }: LqrSettings,
  toCommand: (value: number) => C,
): Controller<C> {
  return {
    reset() {},
    update({ observation: { x, v, phi, omega }, targetX }) {
      const value = -(kx * (x - targetX) + kv * v + kphi * wrapAngle(phi) + komega * omega);
      return { command: toCommand(value), phase: "hold" };
    },
  };
}
