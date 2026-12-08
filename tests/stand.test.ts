import assert from "node:assert/strict";
import { test } from "node:test";
import { DOWNWARD, NO_DISTURBANCE, UPRIGHT } from "../src/contracts.ts";
import { makeStandPlant, stepsPerMetre } from "../src/stand.ts";
import type { StandProfile } from "../src/stand.ts";

const profile: StandProfile = {
  mechanics: {
    cartMass: 0.5,
    pendulumMass: 0.2,
    rodLength: 0.6,
    comDistance: 0.3,
    comInertia: 0.006,
    cartDamping: 0.1,
    pivotDamping: 0.01,
    gravity: 9.81,
  },
  rail: { min: -1, max: 1 },
  transmission: { toothPitch: 0.01, pulleyTeeth: 20, motorTurnsPerPulleyTurn: 1 },
  drive: { fullStepsPerTurn: 100, microsteps: 10, maxStepRate: 2_000, maxStepAcceleration: 5_000 },
  angleSensor: { kind: "as5600", countsPerTurn: 4096, direction: 1, zeroCount: 0, period: 0.02 },
  positionSensor: { kind: "steps", period: 0.04 },
  switches: { left: -0.8, right: 0.8 },
};

function close(actual: number, expected: number, tolerance = 1e-10): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected}, received ${actual}`);
}

test("uncommanded stand preserves exact equilibria and amplifies small upright tilts", () => {
  const plant = makeStandPlant(profile);
  for (const initial of [UPRIGHT, DOWNWARD]) {
    plant.reset(initial);
    let state = initial;
    for (let i = 0; i < 1_000; i++) state = plant.step(state, 0.001, NO_DISTURBANCE).state;
    assert.deepEqual(state, initial);
  }

  for (const phi of [-0.01, 0.01]) {
    const initial = { ...UPRIGHT, phi };
    plant.reset(initial);
    const { state } = plant.step(initial, 0.01, NO_DISTURBANCE);
    assert.ok(Math.abs(state.phi) > Math.abs(phi));
    assert.ok(state.omega * phi > 0);
    assert.equal(state.x, 0);
  }
});

test("pulley radius and transmission ratio convert a fixed pulse rate to cart speed", () => {
  const radius = 0.2 / (2 * Math.PI);
  const largerPulley: StandProfile = {
    ...profile,
    transmission: { effectiveRadius: 2 * radius, motorTurnsPerPulleyTurn: 1 },
  };
  close(stepsPerMetre(profile), 5_000);
  close(stepsPerMetre(largerPulley), 2_500);
  close(stepsPerMetre({
    ...largerPulley,
    transmission: { effectiveRadius: 2 * radius, motorTurnsPerPulleyTurn: 2 },
  }), 5_000);

  for (const current of [profile, largerPulley]) {
    const plant = makeStandPlant(current);
    let state = UPRIGHT;
    plant.reset(state);
    plant.setCommand({ kind: "velocity", value: 2 }, 0.02);
    for (let i = 0; i < 50; i++) state = plant.step(state, 0.01, NO_DISTURBANCE).state;
    const result = plant.step(state, 0.01, NO_DISTURBANCE);
    close(result.state.v, current === profile ? 0.4 : 0.8);
    close(result.stepRate!, profile.drive.maxStepRate);
    assert.equal(result.stepPosition, Math.floor(result.state.x * stepsPerMetre(current) + 1e-10));
    assert.ok(result.limits.includes("speed"));
  }
});

test("acceleration commands use the control period and enforce the drive limits", () => {
  const plant = makeStandPlant(profile);
  let state = UPRIGHT;
  plant.reset(state);
  plant.setCommand({ kind: "acceleration", value: 0.5 }, 0.1);

  for (let i = 0; i < 5; i++) {
    const result = plant.step(state, 0.02, NO_DISTURBANCE);
    close(result.targetVelocity!, 0.05);
    close(result.cartAcceleration, 0.5);
    assert.deepEqual(result.limits, []);
    state = result.state;
  }
  close(state.x, 0.0025);
  close(state.v, 0.05);
  assert.ok(state.phi < 0 && state.omega < 0);

  plant.setCommand({ kind: "acceleration", value: 4 }, 0.1);
  const saturated = plant.step(state, 0.02, NO_DISTURBANCE);
  close(saturated.targetVelocity!, 0.4);
  close(saturated.cartAcceleration, 1);
  assert.deepEqual(saturated.limits, ["speed", "acceleration"]);
});

test("both switch zones brake outward commands and permit movement away", () => {
  const plant = makeStandPlant(profile);
  for (const direction of [-1, 1]) {
    const side = direction < 0 ? "left" : "right";
    let state = { ...UPRIGHT, x: direction * 0.795, v: direction * 0.2 };
    plant.reset(state);
    plant.setCommand({ kind: "velocity", value: direction * 0.2 }, 0.05);
    const entered = plant.step(state, 0.05, NO_DISTURBANCE);
    assert.ok(entered.limits.includes(`${side}-switch`));
    assert.ok(entered.limits.includes(`${side}-block`));
    assert.equal(entered.targetVelocity, 0);
    assert.ok(Math.abs(entered.state.v) < Math.abs(state.v));
    assert.equal(entered.stopped, false);
    state = entered.state;

    const observed = plant.observe(state, 0.05);
    assert.equal(observed.leftLimit, direction < 0);
    assert.equal(observed.rightLimit, direction > 0);

    for (let i = 0; i < 5; i++) {
      const result = plant.step(state, 0.05, NO_DISTURBANCE);
      assert.equal(result.stopped, false);
      state = result.state;
    }
    assert.equal(state.v, 0);

    plant.setCommand({ kind: "velocity", value: -direction * 0.2 }, 0.05);
    const retreated = plant.step(state, 0.05, NO_DISTURBANCE);
    assert.ok(retreated.limits.includes(`${side}-switch`));
    assert.ok(!retreated.limits.includes(`${side}-block`));
    assert.ok(retreated.state.v * direction < 0);
    assert.ok(Math.abs(retreated.state.x) < Math.abs(state.x));
  }
});

test("insufficient braking distance stops at either physical edge", () => {
  const plant = makeStandPlant(profile);
  for (const direction of [-1, 1]) {
    const side = direction < 0 ? "left" : "right";
    const state = { ...UPRIGHT, x: direction * 0.995, v: direction * 0.4 };
    plant.reset(state);
    plant.setCommand({ kind: "velocity", value: direction * 0.4 }, 0.05);
    const hit = plant.step(state, 0.02, NO_DISTURBANCE);
    assert.ok(hit.limits.includes(`${side}-switch`));
    assert.ok(hit.limits.includes(`rail-${side}`));
    assert.equal(hit.state.x, direction);
    assert.equal(hit.state.v, 0);
    assert.equal(hit.stopped, true);
    assert.ok(Math.abs(hit.cartAcceleration) <= 1);
  }
});

test("virtual encoders sample independently and angle calibration uses the selected zero count", () => {
  const count = 2 * Math.PI / 1024;
  const shaftProfile: StandProfile = {
    ...profile,
    angleSensor: {
      kind: "shaft", countsPerTurn: 1024, direction: -1, rawUprightCount: 123,
      zeroCount: 123, period: 0.02,
    },
    positionSensor: { kind: "encoder", resolution: 0.01, period: 0.04 },
  };
  const plant = makeStandPlant(shaftProfile);
  plant.reset({ ...UPRIGHT, x: 0.003, v: 0.8, omega: -3 });
  const held = plant.observe({ ...UPRIGHT, x: 0.008, phi: 3 * count }, 0.01);
  assert.deepEqual(held, {
    x: 0, v: 0, phi: 0, omega: 0, leftLimit: false, rightLimit: false, positionSource: "encoder",
  });

  const firstAngle = plant.observe({ ...UPRIGHT, x: 0.016, phi: 4.2 * count }, 0.02);
  close(firstAngle.phi, 4 * count);
  close(firstAngle.omega, 4 * count / 0.02);
  assert.equal(firstAngle.x, 0);

  const firstPosition = plant.observe({ ...UPRIGHT, x: 0.023, phi: 4.2 * count }, 0.04);
  close(firstPosition.x, 0.02);
  close(firstPosition.v, 0.02 / 0.04);
  close(firstPosition.omega, 0);

  const uncalibrated = makeStandPlant({
    ...shaftProfile, angleSensor: { ...shaftProfile.angleSensor, zeroCount: 122 },
  });
  uncalibrated.reset(UPRIGHT);
  close(uncalibrated.observe(UPRIGHT, 0).phi, -count);
});

test("AS5600 readings wrap without a rate jump and steps remain distinct from true position", () => {
  const plant = makeStandPlant(profile);
  const count = 2 * Math.PI / 4096;
  const initial = { ...UPRIGHT, x: 0.01234, phi: Math.PI - count };
  plant.reset(initial);
  const afterWrap = plant.observe({ ...initial, phi: Math.PI + count }, 0.02);
  close(afterWrap.phi, -Math.PI + count);
  close(afterWrap.omega, 2 * count / 0.02);

  plant.reset(initial);
  plant.setCommand({ kind: "acceleration", value: 0.8 }, 0.04);
  const moving = plant.step(initial, 0.04, NO_DISTURBANCE);
  const measured = plant.observe(moving.state, 0.04);
  assert.equal(measured.positionSource, "steps");
  close(measured.x, initial.x + moving.stepPosition! / stepsPerMetre(profile));
  assert.ok(measured.x < moving.state.x);
  assert.ok(moving.state.x - measured.x <= 1 / stepsPerMetre(profile));
});
