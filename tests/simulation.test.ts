import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { test } from "node:test";
import { UPRIGHT } from "../src/contracts.ts";
import type { ForceCommand, Plant } from "../src/contracts.ts";
import { Simulation } from "../src/simulation.ts";

test("the shared loop holds commands across physics steps and reads measurements at control ticks", () => {
  const commands: number[] = [];
  const ticks: number[] = [];
  const plant: Plant<ForceCommand> = {
    reset() { commands.length = 0; },
    observe: (state) => ({
      ...state, x: -state.x, positionSource: "encoder", leftLimit: false, rightLimit: false,
    }),
    setCommand({ value }) { commands.push(value); },
    step: (state, dt) => ({
      state: { ...state, x: state.x + dt },
      limits: state.x >= 0.002 ? ["force"] : [],
      cartAcceleration: 0,
    }),
  };
  const simulation = new Simulation({
    initial: UPRIGHT,
    physicsStep: 0.001,
    controlPeriod: 0.003,
    plant,
    controller: {
      reset() { ticks.length = 0; },
      update({ time, observation, period }) {
        equal(period, 0.003);
        ticks.push(time);
        return { phase: "hold", command: { kind: "force", value: observation.x } };
      },
    },
  });
  const samples = Array.from({ length: 7 }, () => simulation.step());
  deepStrictEqual(ticks, [0, 0.003, 0.006]);
  deepStrictEqual(commands, [-0, -0.003, -0.006]);
  for (const [index, sample] of samples.entries()) {
    ok(sample);
    equal(sample.time, (index + 1) * 0.001);
    equal(sample.observation.x, -sample.state.x);
    equal(sample.command.value, commands[Math.floor(index / 3)]);
  }
  deepStrictEqual(simulation.events, [
    { time: 0, kind: "phase", phase: "hold" },
    { time: 0.003, kind: "limit", limit: "force" },
  ]);
  simulation.reset();
  deepStrictEqual(simulation.step(), samples[0]);
});
