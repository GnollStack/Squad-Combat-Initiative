import test from "node:test";
import assert from "node:assert/strict";

globalThis.CONST = { TOKEN_DISPOSITIONS: { SECRET: -2, HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1 } };
globalThis.ui = { notifications: { warn() {} }, combat: { render() {} } };
globalThis.foundry = { data: { operators: { ForcedDeletion: class {} } } };
const { onPreCreateCombatant, onCreateCombatant } = await import("../scripts/combat-tracker.js");
const SCI = "squad-combat-initiative";

function fixture() {
  const token = { id: "t", actorId: "a", isOwner: true };
  const scene = { id: "s", tokens: new Map([[token.id, token]]) };
  const combat = { id: "c", scene };
  const user = { id: "owner", isGM: false, isActiveGM: false };
  const gm = { id: "gm", isGM: true, isActiveGM: true };
  globalThis.game = {
    user, users: Object.assign([gm, user], { activeGM: gm }),
    settings: { get: () => "off" }, i18n: { localize: key => key, format: key => key },
    scenes: new Map([[scene.id, scene]]), combats: new Map([[combat.id, combat]])
  };
  const data = { tokenId: token.id, actorId: token.actorId, sceneId: scene.id, hidden: true };
  const options = { render: true };
  const changes = [];
  const member = {
    parent: combat, _source: { ...data, flags: { other: { x: 3 }, [SCI]: { note: "keep" } } },
    updateSource(update) {
      changes.push(update);
      this._source.flags[SCI].groupId = update["flags." + SCI + ".groupId"];
    },
    getFlag(scope, key) { return this._source.flags[scope]?.[key]; }
  };
  const run = (id = game.user.id) => onPreCreateCombatant(member, data, options, id);
  return { gm, token, scene, combat, data, options, changes, member, run };
}

for (const role of ["owner", "gm"]) test("Default once on the pending document for the " + role, async () => {
  const h = fixture();
  if (role === "gm") {
    game.user = h.gm;
    h.token.isOwner = false;
  }
  const before = structuredClone([h.data, h.options, h.member._source]);
  assert.equal(h.run(), undefined);
  assert.equal(h.run(), undefined);
  assert.deepEqual(h.changes, [{ ["flags." + SCI + ".groupId"]: "ungrouped" }]);
  before[2].flags[SCI].groupId = "ungrouped";
  assert.deepEqual([h.data, h.options, h.member._source], before);
});

const skips = {
  "pending squad": h => h.member._source.flags[SCI].groupId = "squad",
  "caller squad": h => h.data.flags = { [SCI]: { groupId: "squad" } },
  "explicit ungrouped": h => h.data.flags = { [SCI]: { groupId: "ungrouped" } },
  "blank": h => h.member._source.flags[SCI].groupId = "",
  "null": h => h.member._source.flags[SCI].groupId = null,
  "pending deletion": h => h.member._source.flags[SCI]["-=groupId"] = null,
  "flat assignment": h => h.data["flags." + SCI + ".groupId"] = "late",
  "flat deletion": h => h.data["flags." + SCI + ".-=groupId"] = null,
  "removed namespace": h => h.data.flags = { ["-=" + SCI]: null },
  "malformed namespace": h => h.member._source.flags[SCI] = [],
  "malformed flags": h => h.data.flags = null,
  "native group": h => h.member._source.group = "saved",
  "native input": h => h.data.group = "saved",
  "not owner": h => h.token.isOwner = false,
  "departed token": h => h.scene.tokens.clear(),
  "stale parent": h => game.combats.set(h.combat.id, { ...h.combat }),
  "replaced actor": h => h.token.actorId = "other",
  "actor only": h => delete h.member._source.tokenId,
  "no scene": h => delete h.member._source.sceneId,
  "compendium": h => h.combat.pack = "compendium",
  "without active GM": () => game.users.activeGM = null,
  "internal": h => h.options.sciGroupInitiative = true,
  "keepId": h => h.options.keepId = true,
  "preserve embedded": h => h.options.keepEmbeddedIds = true,
  "supplied ID": h => h.data._id = "saved",
  "existing member": h => h.member.id = "existing",
  "bypassed hooks": h => h.options.noHook = true
};
for (const [label, mutate] of Object.entries(skips)) test("Leave unchanged for " + label, () => {
  const h = fixture();
  mutate(h);
  const before = structuredClone([h.data, h.options, h.member._source]);
  assert.equal(h.run(), undefined);
  assert.equal(h.changes.length, 0);
  assert.deepEqual([h.data, h.options, h.member._source], before);
});

test("Only the creator initializes a scene-less encounter using the token's scene", () => {
  const h = fixture();
  h.combat.scene = null;
  h.run("other");
  assert.equal(h.changes.length, 0);
  h.run();
  assert.equal(h.changes.length, 1);
});

test("A rejected pending edit leaves creation open and the active GM repairs the committed document", async () => {
  const h = fixture();
  h.member.updateSource = () => { throw Error("fixture rejection"); };
  assert.equal(h.run(), undefined);
  h.member.id = "committed";
  const updates = [];
  Object.assign(h.combat, {
    combatants: [h.member], turns: [h.member], setupTurns() {}, round: 0, turn: null,
    getFlag() {}, async updateEmbeddedDocuments(type, changes) {
      updates.push([type, changes]);
      return [h.member];
    }
  });
  h.combat.combatants.get = () => h.member;
  await onCreateCombatant(h.member);
  assert.equal(updates.length, 0);
  game.user = h.gm;
  await onCreateCombatant(h.member, { sciGroupInitiative: true });
  assert.equal(updates.length, 0);
  await onCreateCombatant(h.member);
  assert.deepEqual(updates, [["Combatant", [{ _id: "committed", ["flags." + SCI + ".groupId"]: "ungrouped" }]]]);
  h.member._source.flags[SCI].groupId = "ungrouped";
  await onCreateCombatant(h.member);
  assert.equal(updates.length, 1);
});
