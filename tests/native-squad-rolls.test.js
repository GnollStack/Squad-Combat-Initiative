import test from "node:test";
import assert from "node:assert/strict";
import { environment, combat, MID } from "./fixtures.js";
import { finalizeNativeGroups } from "../scripts/group-initiative.js";
import { enqueueCombatMutation } from "../scripts/mutation-authority.js";

environment();
const { GroupManager } = await import("../scripts/group-manager.js");

function encounter() {
  environment();
  const doc = combat();
  const updates = [], chat = [];
  const update = doc.updateEmbeddedDocuments.bind(doc);
  doc.updateEmbeddedDocuments = async (...args) => {
    updates.push(args[1]);
    return update(...args);
  };
  ChatMessage.create = async data => { chat.push(data); return data; };
  return { doc, updates, chat, finish: () => finalizeNativeGroups(GroupManager, doc, new Set(["a", "b"])) };
}

test("a native roll saves two complete squads together with separate GM summaries and no re-roll", async () => {
  const { doc, updates, chat, finish } = encounter();
  const active = doc.combatant.id;
  doc.flags[MID].groups.a.initiativeMode = "captain";
  doc.flags[MID].groups.a.captainId = "a2";
  doc.combatants[2].initiative = 19;
  for (const m of doc.combatants) m.actor.getInitiativeRoll = () => assert.fail("no reroll");
  assert.equal(await finish(), true);
  assert.deepEqual(updates.map(u => u.length), [3]);
  assert.equal(doc.writes.filter(w => Object.keys(w.changes).some(k => k.includes(".groups."))).length, 1);
  assert.equal(doc.combatant.id, active);
  assert.equal(doc.getFlag(MID, "groups.a.initiative"), 10);
  assert.equal(doc.getFlag(MID, "groups.b.initiative"), 19);
  assert.equal(doc.getFlag(MID, "groups.a.initiativeSource"), "computed");
  assert.deepEqual(doc.combatants.map(c => c.getFlag(MID, "rawInitiative")), [20, 10, 19]);
  assert.equal(chat.length, 2);
  for (const data of chat) {
    assert.equal(data.blind, true);
    assert.deepEqual(data.whisper, game.users.filter(u => u.isGM).map(u => u.id));
    assert.ok(data.whisper.length);
  }
  assert.equal(await finish(), true);
  assert.equal(chat.length, 2);
  assert.equal(updates.length, 1);
});

test("a mixed roll falls back before writing any ordinary squad", async () => {
  for (const exceptional of ["shared", "partial", "manual", "missing"]) {
    const { doc, updates, chat, finish } = encounter();
    const groups = doc.flags[MID].groups;
    if (exceptional === "shared") groups.b.initiativeMode = "shared";
    if (exceptional === "manual") groups.b.initiativeSource = "manual";
    if (exceptional === "partial") doc.combatants[2].initiative = null;
    if (exceptional === "missing") delete groups.b;
    assert.equal(await finish(), false, exceptional);
    assert.deepEqual([updates.length, chat.length, doc.writes.length], [0, 0, 0]);
  }
});

test("an edit during the raw write invalidates the result before scores and summaries", async () => {
  const { doc, updates, chat, finish } = encounter();
  const write = doc.updateEmbeddedDocuments;
  doc.updateEmbeddedDocuments = async (...args) => {
    const result = await write(...args);
    doc.combatants[0].initiative = 1;
    return result;
  };
  assert.equal(await finish(), false);
  assert.deepEqual([updates.length, chat.length], [1, 0]);
  // Restoring the active combatant can write a corrected turn index.
  assert.ok(doc.writes.every(w => Object.keys(w.changes).every(k => k === "turn")));
  assert.equal(doc.combatant.id, "a1");
  await GroupManager.finalizeGroupInitiative(doc, "a");
  assert.equal(doc.getFlag(MID, "groups.a.initiative"), 6);
});

test("native bookkeeping reads after queued mutations and stops on authority loss", async () => {
  const { doc, updates, chat, finish } = encounter();
  const previous = enqueueCombatMutation(doc, async () => {
    await Promise.resolve();
    doc.combatants[0].initiative = 6;
  });
  const pending = finish();
  await previous;
  assert.equal(await pending, true);
  assert.equal(doc.getFlag(MID, "groups.a.initiative"), 8);
  const next = finish();
  game.user.isActiveGM = false;
  await assert.rejects(next);
  assert.deepEqual([updates.length, chat.length], [1, 2]);
});

test("a failed combined write is reported once and sends no summaries", async () => {
  const { doc, chat, finish } = encounter();
  let writes = 0;
  doc.updateEmbeddedDocuments = async () => { writes++; throw new Error("lost acknowledgement"); };
  await assert.rejects(finish(), /lost acknowledgement/);
  assert.equal(writes, 1);
  assert.equal(chat.length, 0);
});

test("a late manual score wins over a native plan", async () => {
  const { doc, chat, finish } = encounter();
  const write = doc.updateEmbeddedDocuments;
  doc.updateEmbeddedDocuments = async (...args) => {
    const result = await write(...args);
    Object.assign(doc.flags[MID].groups.b, { initiativeSource: "manual", initiative: 25 });
    return result;
  };
  assert.equal(await finish(), false);
  assert.equal(doc.getFlag(MID, "groups.b.initiative"), 25);
  assert.equal(chat.length, 0);
});

test("the native wrapper preserves one delegate, recovery, return value and error propagation", async () => {
  const { doc, chat, updates } = encounter();
  const { overrideRollMethods } = await import("../scripts/rolling-overrides.js");
  const wrappers = new Map();
  globalThis.Combat = class {};
  globalThis.dnd5e = { documents: { Combat5e: Combat } };
  globalThis.libWrapper = { register(_id, path, fn) { wrappers.set(path, fn); } };
  game.modules = new Map([["lib-wrapper", { active: true }]]);
  overrideRollMethods();
  for (const name of ["rollNPC", "rollAll"]) {
    const roll = wrappers.get("dnd5e.documents.Combat5e.prototype." + name);
    const response = {};
    const options = { messageMode: "gm" };
    let calls = 0;
    const outcome = await roll.call(doc, async data => {
      calls++;
      assert.equal(data, options);
      assert.ok(GroupManager.isBulkRollInProgress(doc));
      for (const member of doc.combatants) member.initiative++;
      await Promise.resolve();
      assert.equal(chat.length, name === "rollNPC" ? 0 : 2);
      return response;
    }, options);
    assert.equal(outcome, response);
    assert.equal(calls, 1);
    assert.equal(GroupManager.isBulkRollInProgress(doc), false);
    const error = new Error("interrupted");
    await assert.rejects(roll.call(doc, async () => { throw error; }), e => e === error);
    assert.equal(GroupManager.isBulkRollInProgress(doc), false);
  }
  assert.equal(chat.length, 4);
  assert.equal(updates.length, 2);
});
