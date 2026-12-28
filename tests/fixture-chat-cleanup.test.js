import test from "node:test";
import assert from "node:assert/strict";
import { environment } from "./fixtures.js";

environment();
const { cleanupFixtures } = await import("../scripts/diagnostics-automation.js");

test("cleanup verifies a masked chat speaker independently and reports unverified marked messages", async () => {
  const marker = { runId: "run1", sceneId: "scene", worldId: game.world.id, fixtureName: "SCI-MCP-FIXTURE run1" };
  const actor = { id: "fixture", name: marker.fixtureName, getFlag: () => marker, async delete() {} };
  const other = { id: "other", name: marker.fixtureName, getFlag: () => ({ ...marker, runId: "other" }) };
  game.actors = Object.assign([actor, other], { get(id) { return this.find(entry => entry.id === id); } });
  globalThis.canvas = { ready: true, scene: { id: "scene", tokens: [] } };
  const message = (id, actorId, flag) => ({
    id, documentName: "ChatMessage", speaker: { actor: actorId, alias: "Unknown" },
    getFlag: () => flag,
    async delete() { game.messages.splice(game.messages.indexOf(this), 1); }
  });
  game.messages = [
    message("confirmed", "fixture", marker), message("wrong-run-speaker", "other", marker),
    message("unmarked", "fixture", null), message("missing-speaker", "missing", marker)
  ];
  const result = await cleanupFixtures({ runId: "run1" });
  assert.deepEqual(game.messages.map(m => m.id), ["wrong-run-speaker", "unmarked", "missing-speaker"]);
  assert.equal(result.deleted.chatMessages, 1);
  assert.equal(result.remainingFixtures.chatMessages, 2);
  assert.equal(result.success,false);
  assert.equal(result.cleanupVerified,false);
});

test("cleanup refuses missing, blank or implicitly converted IDs before inventory access",async()=>{
  globalThis.canvas={ready:true,scene:{id:"scene",tokens:[]}};
  for(const runId of [undefined,null,"","   ",["other"]," run1 "])
    await assert.rejects(cleanupFixtures({runId}),/runId|run ID/);
});
