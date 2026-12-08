import { deepStrictEqual, ok } from "node:assert/strict";
import { test } from "node:test";
import { UPRIGHT } from "../src/contracts.ts";
import { createDemoSimulation } from "../src/demo.ts";
import { acceptanceScenarios, formatScenario, runScenario } from "./scenarios.ts";

for (const scenario of acceptanceScenarios) {
  test(`${scenario.model} / ${scenario.control} / ${scenario.name}`, () => {
    const result = runScenario(scenario);
    deepStrictEqual(runScenario(scenario), result, "true-state, observed, command, and event telemetry must replay exactly");
    ok(result.failures.length === 0, formatScenario(scenario, result));
  });
}

test("stand open loop preserves exact upright equilibrium", () => {
  const simulation = createDemoSimulation("stand", "off", { initial: UPRIGHT });
  while (simulation.time < 1) {
    const sample = simulation.step();
    ok(sample, "rail contact during upright equilibrium");
    const { x, v, phi, omega } = sample.state;
    ok([x, v, phi, omega].every((value) => Math.abs(value) <= 1e-12));
  }
});

test("stand open-loop angular error initially grows with either sign", () => {
  for (const phi of [Math.PI / 180, -Math.PI / 180]) {
    const simulation = createDemoSimulation("stand", "off", { initial: { ...UPRIGHT, phi } });
    const sample = simulation.step();
    ok(sample, "missing the first physics sample");
    ok(Math.abs(sample.state.phi) > Math.abs(phi));
    ok(sample.state.omega * phi > 0);
  }
});
