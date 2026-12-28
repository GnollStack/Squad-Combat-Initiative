import test from "node:test";
import assert from "node:assert/strict";
import { combat, environment, MID, settings } from "./fixtures.js";
environment();
const { GroupManager: G, rosterSignature } = await import("../scripts/group-manager.js");
const { MoraleManager: M } = await import("../scripts/morale.js");
const { CombatEvents } = await import("../scripts/combat-events.js");
const { planSquads } = await import("../scripts/auto-group.js");
const { moraleReport } = await import("../scripts/squad-tools.js");
const { turnProgress, getSquadCardModel, indexSquads } = await import("../scripts/squad-card-renderer.js");

function setup() {
  environment();
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const doc = combat();
  return { doc, groups: doc.flags[MID].groups, members: doc.combatants };
}

test("merging preserves combined casualties, origin rolls and one captain", async () => {
  const { doc, groups, members } = setup();
  Object.assign(groups.a, { startingSize: 4, deletedCount: 2, deletedCombatantIds: ["one","two"] });
  Object.assign(groups.b, { startingSize: 3, deletedCount: 2, deletedCombatantIds: ["three","four"] });
  await G.editGroup(doc, "a", { initiativeMode: "shared", captainId: "a2" });
  await G.arrangeRoster(doc, "b", "merge", {
    expected: rosterSignature(doc, "b"), sourceId:"a", sourceExpected:rosterSignature(doc,"a"),
  });
  assert.equal(groups.a, undefined);
  assert.equal(groups.b.captainId, "a2");
  assert.equal(groups.b.startingSize, 7);
  assert.equal(M.getCasualtyCount(doc, "b"), 4);
  assert.equal(groups.b.deletedCombatantIds.length, 4);
  assert.deepEqual(members.map(c => c.initiative), [20,10,12]);
});

test("splitting off a captain follows the selected members, leaves losses and does not double-count", async () => {
  const { doc, groups } = setup();
  Object.assign(groups.a, { startingSize:4, deletedCount:2, captainId:"a1", discipline:"elite" });
  const id = await G.arrangeRoster(doc, "a", "split", { ids:["a1"], name:"Flank", expected:rosterSignature(doc,"a") });
  assert.deepEqual([groups.a.captainId, groups[id].captainId], [null,"a1"]);
  assert.deepEqual([groups.a.startingSize, groups[id].startingSize], [3,1]);
  assert.equal(groups[id].discipline, "elite");
  assert.equal(M.getCasualtyCount(doc, "a"),2);
  assert.equal(M.getCasualtyCount(doc,id),0);
});

test("refuse stale split proposals and commands from players before writing", async () => {
  const {doc,groups} = setup();
  const proposal = { expected:rosterSignature(doc,"a"), name:"Split", ids:["a1"] };
  groups.a.captainId="a2";
  await assert.rejects(G.arrangeRoster(doc,"a","split",proposal),/RosterChanged/);
  game.user.isGM=false;
  await assert.rejects(G.arrangeRoster(doc,"a","split",proposal),/ManagerRequired/);
  assert.equal(doc.writes.length,0);
});

test("preview and apply share size, exclusion, preset and stale-change rules", async () => {
  const {doc,members} = setup();
  for (const c of members) delete c.flags[MID].groupId;
  const presetId = await G.savePreset("Defenders",{ initiativeMode:"highest",discipline:"elite" });
  const options = {groupBy:"disposition", includeSingletons:true, maxSize:2, presetId};
  const plan=planSquads(doc,options);
  assert.deepEqual(plan.groups.map(g=>g.members.length),[2,1]);
  assert.equal(doc.writes.length,0);
  const result=await G.autoGroupCombatants(doc,{...options,expected:plan.signature,excluded:[1]});
  assert.equal(result.skipped,1);
  assert.equal(doc.getFlag(MID,"groups."+result.groupIds[0]).initiative,20);
  assert.equal(doc.getFlag(MID,"groups."+result.groupIds[0]).discipline,"elite");
  await assert.rejects(G.autoGroupCombatants(doc,{...options,expected:plan.signature}),/RosterChanged/);
  assert.throws(()=>planSquads(doc,{maxSize:1}),/InvalidSize/);
});

test("empty squads do not prompt and a second fallen captain clears without a second morale check", async () => {
  const {doc,groups,members} = setup();
  members[0].defeated=members[1].defeated=true;
  assert.equal(M.shouldAutoPrompt(doc,"a"),false);
  Object.assign(groups.a,{captainDeathTriggered:true,captainId:"a1"});
  await CombatEvents.casualty(doc,"a");
  assert.equal(groups.a.captainId,null);
});

test("check remaining retains broken members and an expired Fleeing effect stays out of selection", async () => {
  const {doc,groups,members} = setup();
  const c=members[0];
  c.flags[MID].moraleStatus="failed";
  c.actor.statuses=new Set(["fleeing"]);
  const effect=await c.actor.createEmbeddedDocuments("ActiveEffect", [{flags:{[MID]:{...M.effectOrigin(c),moraleEffectStatus:"fleeing",moraleEffect:true}}}]);
  assert.deepEqual(moraleReport(doc,"a").fleeing,[c]);
  effect[0].duration={expired:true};
  assert.deepEqual(moraleReport(doc,"a").fleeing,[]);
  groups.a.discipline="fearless";
  await M.markGroupPrompted(doc,"a","prompt1");
  assert.equal(await M.checkRemaining(doc,"a","expired"),null);
  await M.checkRemaining(doc,"a","prompt1");
  assert.equal(c.getFlag(MID,"moraleStatus"),"failed");
  assert.equal(members[1].getFlag(MID,"moraleStatus"),"passed");
  assert.equal(await M.checkRemaining(doc,"a","prompt1"),null);
});

test("player turn progress omits hidden members and upcoming hidden squads", () => {
  const {doc,groups,members}=setup();
  game.user={isGM:false,role:1};
  members[1].hidden=true;
  groups.b.hidden=true;
  const info=turnProgress(doc,getSquadCardModel(doc,"a"),indexSquads(doc));
  assert.deepEqual(info,{current:"a1",remaining:0,next:""});
});

test("reinforcements inherit Shared initiative, increase strength and stay hidden on the tracker", async () => {
  const { doc, groups, members } = setup();
  await G.editGroup(doc, "a", { initiativeMode: "shared" });
  groups.a.hidden = true;
  settings.set("visibilitySyncMode", "trackerOnly");
  const scene = { id: "scene", tokens: new Map() };
  const token = { id:"new", actor:members[2].actor, parent:scene, uuid:"Scene.scene.Token.new", hidden:false };
  scene.tokens.set(token.id,token);
  doc.createEmbeddedDocuments = async (type, data, options) => {
    assert.equal(type,"Combatant");
    assert.equal(options.turnEvents,false);
    const [entry] = data;
    assert.equal(entry.hidden,true);
    const added = { ...members[2], id:"newMember", actor:token.actor, token, tokenId:token.id,
      hidden:entry.hidden, initiative:null, flags:{[MID]:{groupId:entry["flags."+MID+".groupId"]}} };
    members.push(added);
    doc.setupTurns();
    return [added];
  };
  await G.arrangeRoster(doc,"a","reinforce",{tokens:[token], moving:[], expected:rosterSignature(doc,"a")});
  assert.equal(groups.a.startingSize,3);
  assert.equal(members[3].initiative,groups.a.initiative);
  assert.equal(token.hidden,false);
  assert.equal(members[3].hidden,true);
});

test("reinforcement rejects a token reassigned by another manager since preview", async () => {
  const {doc,members} = setup();
  const token = {id:"already", parent:{id:"s",tokens:new Map()}, actor:members[2].actor, uuid:"Scene.s.Token.already"};
  token.parent.tokens.set(token.id,token);
  members[2].token=token;
  await assert.rejects(G.arrangeRoster(doc,"a","reinforce",{
    expected:rosterSignature(doc,"a"), moving:["b1"], origins:{b1:"elsewhere"}, tokens:[token],
  }),/RosterChanged/);
  assert.equal(doc.writes.length,0);
});

test("an old casualty chat confirmation cannot reroll an already resolved squad", async () => {
  const {doc,groups,members}=setup();
  groups.a.discipline="fearless";
  await M.markGroupPrompted(doc,"a","token");
  const outcomes=await Promise.all([M.checkRemaining(doc,"a","token"),M.checkRemaining(doc,"a","token")]);
  assert.equal(outcomes.filter(Boolean).length,1);
  assert.equal(members[0].getFlag(MID,"moraleStatus"),"passed");
  assert.equal(groups.a.moralePromptId,null);
});
