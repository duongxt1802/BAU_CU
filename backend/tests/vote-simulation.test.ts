import assert from "node:assert/strict";
import { test } from "node:test";
import { nextSimulationDelayMs, pickSimulationOutcome, simulationBatchSize } from "../src/modules/system/vote-simulation.worker.js";

test("simulation delay stays between 15 and 20 seconds", () => {
  for (let index = 0; index < 40; index += 1) {
    const delay = nextSimulationDelayMs();
    assert.ok(delay >= 15_000 && delay <= 20_000, `delay ${delay} is outside 15-20 seconds`);
  }
});

test("simulation batch size finishes remaining voters without exceeding the remainder", () => {
  assert.equal(simulationBatchSize(0), 0);
  assert.equal(simulationBatchSize(1), 1);
  assert.equal(simulationBatchSize(12), 1);
  assert.equal(simulationBatchSize(13), 2);
  assert.ok(simulationBatchSize(64) <= 64);
  assert.ok(simulationBatchSize(64) >= 1);
});

test("simulation outcome can be a candidate vote, a blank ballot, or abstention", () => {
  const outcomes = new Set<string>();
  for (let index = 0; index < 200; index += 1) {
    outcomes.add(pickSimulationOutcome());
  }
  assert.deepEqual([...outcomes].sort(), ["abstain", "blank", "candidate"]);
});
