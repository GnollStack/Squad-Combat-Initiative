import test from "node:test";
import assert from "node:assert/strict";
import { trackerParty } from "../tools/tracker-party.mjs";

test("the party comparison runs while the known encounter is active and cleans all three views", () => {
  const s = trackerParty();
  assert.deepEqual(s.requires.roles, {gm:4,player:1,assistant:3});
  const collect = s.steps.findIndex(step => step.evaluate?.code.includes("actions.collectClientDiagnostics"));
  const hide = s.steps.findIndex(step => step.evaluate?.code.includes("api.toggleGroupVisibility"));
  assert.ok(collect>0 && collect<hide);
  assert.equal(s.steps.at(-1).on, "assistant");
  assert.deepEqual(s.expectCleanup.filter(c => c.on==="assistant").map(c => c.clientState),
    ["scene","camera","selection","targets"]);
  assert.ok(s.cleanup.some(step => step.evaluate?.code.includes("cleanupFixtures")));
});
