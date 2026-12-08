import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileFormula } from "../src/controllers/formula.ts";
import { wrapAngle } from "../src/contracts.ts";
import { createStand, defaultStand } from "../web/stand-experiment.ts";
import { formatStandFile, parseStandFile } from "../web/stand-files.ts";

const example = readFileSync(new URL("../examples/controller.json", import.meta.url), "utf8");
const describeCommand = (expression: string, inputs: string[] = []) => JSON.stringify({
  version: 1, inputs, command: { kind: "acceleration", unit: "m/s^2", expression },
});

test("the documented formula holds upright and reproduces all samples after an experiment JSON round trip", () => {
  const config = {
    ...defaultStand("off"),
    initial: { x: .1, v: 0, phi: 5 * Math.PI / 180, omega: 0 },
    formula: { source: example, input: "sensor" as const },
  };
  const json = formatStandFile({ version: 1, kind: "experiment", data: config });
  const imported = parseStandFile(json, config.profile.rail);
  assert.equal(imported.kind, "experiment");
  const before = createStand(config), after = createStand(imported.data);
  for (let tick = 0; tick < 7000; tick++) {
    const sample = before.step();
    assert(sample);
    assert.deepEqual(after.step(), sample);
    if (tick >= 5000) assert(Math.abs(wrapAngle(sample.state.phi)) <= 2 * Math.PI / 180);
  }
  assert.deepEqual(after.events, before.events);
});

test("the formula validates input names, syntax, units, and stops on a non-finite result", () => {
  assert.throws(() => compileFormula(describeCommand("1 + )")), /command.expression.*позиция/);
  assert.throws(() => compileFormula(describeCommand("x", ["angle"])), /inputs.*angle/);
  assert.throws(() => compileFormula(describeCommand("x")), /command.expression.*«x»/);
  assert.throws(() => compileFormula(describeCommand("1").replace("m/s^2", "m/s")), /command.unit/);
  const config = { ...defaultStand("off"), formula: { source: describeCommand("1 / 0"), input: "sensor" as const } };
  const sim = createStand(config);
  assert.throws(() => sim.step(), /command.expression.*не является конечным/);
  assert(sim.stopped);
  assert.equal(sim.events[0].kind, "error");
  assert.equal(sim.events[0].time, 0);
});

test("diagnostic input overrides controller state while graph data retains virtual sensor values", () => {
  const config = defaultStand("off");
  const profile = { ...config.profile, angleSensor: { ...config.profile.angleSensor, zeroCount: 128 } };
  const options = { ...config, profile, initial: { x: 0, v: 0, phi: 0, omega: 0 } };
  const source = describeCommand("phi", ["phi"]);
  const measured = createStand({ ...options, formula: { source, input: "sensor" } }).step()!;
  const exact = createStand({ ...options, formula: { source, input: "true-state" } }).step()!;
  assert.notEqual(measured.command.value, 0);
  assert.equal(exact.command.value, 0);
  assert.equal(exact.observation.phi, measured.observation.phi);
});

test("the profile reader rejects unsafe shapes and validates both file variants of the transmission", () => {
  const { profile } = defaultStand();
  const serialize = (data: unknown) => JSON.stringify({ kind: "profile", version: 1, data });
  assert.equal(parseStandFile(serialize(profile), profile.rail).kind, "profile");
  const toothed = { ...profile, transmission: { motorTurnsPerPulleyTurn: 1, pulleyTeeth: 63, toothPitch: .002 } };
  assert.equal(parseStandFile(serialize(toothed), profile.rail).kind, "profile");
  assert.throws(() => parseStandFile(serialize({ ...profile, switches: { left: 1, right: -1 } }), profile.rail), /Концевики/);
  assert.throws(() => parseStandFile(serialize({ ...profile, sources: JSON.parse('{"__proto__":"estimated"}') }), profile.rail), /sources/);
});
