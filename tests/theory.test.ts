import assert from "node:assert/strict";
import { test } from "node:test";
import { DOWNWARD, NO_DISTURBANCE, UPRIGHT } from "../src/contracts.ts";
import type { Mechanics } from "../src/contracts.ts";
import { forceForAcceleration, makeTheoryPlant } from "../src/theory.ts";

const mechanics: Mechanics = {
  cartMass: 0.5,
  pendulumMass: 0.2,
  rodLength: 0.6,
  comDistance: 0.3,
  comInertia: 0.006,
  cartDamping: 0.1,
  pivotDamping: 0.01,
  gravity: 9.81,
};
const rail = { min: -1, max: 1 };

test("the unforced plant preserves both exact vertical equilibria", () => {
  const plant = makeTheoryPlant({ mechanics, rail, maxForce: 10 });
  for (const initial of [UPRIGHT, DOWNWARD]) {
    plant.reset(initial);
    let state = initial;
    for (let i = 0; i < 1_000; i++) state = plant.step(state, 0.001, NO_DISTURBANCE).state;
    assert.deepEqual(state, initial);
  }
});

test("small unforced tilts grow away from vertical and a rightward force tilts the pendulum left", () => {
  const plant = makeTheoryPlant({ mechanics, rail, maxForce: 10 });
  for (const phi of [-0.01, 0.01]) {
    const { state, cartAcceleration } = plant.step({ ...UPRIGHT, phi }, 0.001, NO_DISTURBANCE);
    assert.ok(Math.abs(state.phi) > Math.abs(phi));
    assert.ok(state.omega * phi > 0);
    assert.ok(cartAcceleration * phi < 0);
  }

  plant.setCommand({ kind: "force", value: 1 }, 0.01);
  const { state } = plant.step(UPRIGHT, 0.001, NO_DISTURBANCE);
  assert.ok(state.x > 0 && state.v > 0);
  assert.ok(state.phi < 0 && state.omega < 0);
});

test("the requested force saturates independently of the external force and torque", () => {
  const plant = makeTheoryPlant({ mechanics, rail, maxForce: 2 });
  plant.setCommand({ kind: "force", value: 3 }, 0.01);
  const saturated = plant.step(UPRIGHT, 0.001, { force: -2, torque: 0 });
  assert.equal(saturated.appliedForce, 2);
  assert.deepEqual(saturated.limits, ["force"]);
  assert.deepEqual(saturated.state, UPRIGHT);

  plant.reset(UPRIGHT);
  const torqueStep = plant.step(UPRIGHT, 0.001, { force: 0, torque: 0.1 });
  assert.deepEqual(torqueStep.limits, []);
  assert.equal(torqueStep.appliedForce, 0);
  assert.ok(torqueStep.state.omega > 0);
  assert.ok(torqueStep.state.v < 0);
});

test("inverse dynamics produce the requested instantaneous acceleration with damping and coupling", () => {
  const plant = makeTheoryPlant({ mechanics, rail, maxForce: 10 });
  const state = { x: 0, v: 0.2, phi: 0.4, omega: -1.3 };
  const expected = 1.2;
  const force = forceForAcceleration(mechanics, state, expected);
  plant.setCommand({ kind: "force", value: force }, 0.01);
  const { cartAcceleration } = plant.step(state, 0.000001, NO_DISTURBANCE);
  assert.ok(Math.abs(cartAcceleration - expected) < 0.00001);
});

test("crossing either physical rail end stops the plant and reports the active boundary", () => {
  const plant = makeTheoryPlant({ mechanics, rail, maxForce: 10 });
  for (const direction of [-1, 1]) {
    const contact = plant.step({ ...UPRIGHT, x: direction * 0.99, v: direction * 2 }, 0.01, NO_DISTURBANCE);
    assert.equal(contact.stopped, true);
    assert.equal(contact.state.x, direction);
    assert.equal(contact.state.v, 0);
    assert.deepEqual(contact.limits, [direction < 0 ? "rail-left" : "rail-right"]);
    const observation = plant.observe(contact.state, 0.01);
    assert.equal(observation.leftLimit, direction < 0);
    assert.equal(observation.rightLimit, direction > 0);
    assert.equal(observation.positionSource, "true-state");
  }
});
