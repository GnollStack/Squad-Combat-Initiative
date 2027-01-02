/**
 * @file diagnostics-automation.js
 * @description Gated MCP diagnostics fixture automation and cleanup.
 * @version Foundry V14+
 */

import {
  MODULE_ID,
  INITIATIVE_MODE,
  MORALE_TRIGGER,
  calculateGroupInitiative,
} from "./shared.js";
import { VISIBILITY_SYNC_MODE } from "./settings.js";
import { GroupManager, UNGROUPED } from "./group-manager.js";
import { DISCIPLINE, MoraleManager } from "./morale.js";
import { waitForMutations } from "./mutation-authority.js";
import { onEncounterPlaced } from "./encounter-squads.js";

export const FIXTURE_PREFIX = "SCI-MCP-FIXTURE";
export const FIXTURE_FLAG = "diagnosticsFixture";

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

const MUTATION_SETTING_KEYS = Object.freeze([
  "autoCollapseGroups",
  "defaultGroupPinned",
  "defaultInitiativeMode",
  "encounterSquads",
  "groupTokenHighlight",
  "visibilitySyncMode",
  "moraleEnabled",
  "moraleStatusEffect",
  "moraleMobConfidenceDivisor",
  "moraleEffectDuration",
]);

const DND5E_RECORDED_SETTING_KEYS = Object.freeze([
  "initiativeGroupRoll",
  "initiativeGroupCombatants",
  "initiativeScore",
  "initiativeDexTiebreaker",
  "autoApplyDowned",
  "encounterPlacementBehavior",
  "bloodied",
]);

const DND5E_DERIVATION_SETTING_KEYS = Object.freeze(["initiativeGroupRoll", "initiativeScore"]);

export async function runAutomation(args = {}, context = {}) {
  assertActiveSceneReady();

  const validateData = context.validateData;
  const runId = normalizeRunId(args.runId) ?? foundry.utils.randomID(8);
  // Refuse before entering the cleanup block. An existing run is never
  // permission to remove its documents, even if the caller reused its ID.
  const startingFixtures = getFixtureCounts(canvas.scene, args.cleanupBefore === false ? runId : null);
  if (Object.values(startingFixtures).some(Boolean)) throw Error("Existing SCI fixtures require a separate run-scoped cleanup.");
  const marker = createFixtureMarker(runId, "runAutomation");
  const scene = canvas.scene;
  const cleanupAfter = args.cleanupAfter !== false;
  const cleanupBefore = args.cleanupBefore !== false;
  const previousCombatId = game.combat?.id ?? null;
  const previousSettings = captureSettings(MUTATION_SETTING_KEYS);
  const previousDnd5eSettings = captureSettings(DND5E_RECORDED_SETTING_KEYS, "dnd5e");
  const beforeCounts = getWorldDocumentCounts(scene);
  const steps = [];
  const clock = game.time.worldTime;
  if (!Number.isFinite(clock)) throw Error("World time unavailable.");
  const settings = fixtureSettings(game.settings);
  const setFixtureSetting = settings.set;
  const view = captureFixtureView();
  let clockHook = null;
  const state = {
    runId,
    marker,
    scene,
    actors: [],
    tokens: [],
    combat: null,
    combatants: [],
    groups: [],
    clientAcceptance: null,
    earlierComparisons: [],
  };

  let chatHook = null;
  let cleanupBeforeResult = null;
  let cleanupAfterResult = null;
  let restoreError = null;
  let failure = null;

  try {
    chatHook = installFixtureChatMarker(marker);
    // Real turn changes still drive combat durations. Advancing and later rewinding
    // the shared clock would change unrelated effects and dark-adaptation flags.
    clockHook = Hooks.on("preUpdateCombat", (combat, changes, options, userId) => {
      isolateFixtureClock(combat, options, userId, marker);
    });

    if (cleanupBefore) {
      cleanupBeforeResult = {success:true, runId, remainingFixtures:startingFixtures, checkedOnly:true};
    }

    await runAutomationStep(steps, "configure automation settings", async () => {
      await applyAutomationSettings(setFixtureSetting);
      return { settings: captureSettings(MUTATION_SETTING_KEYS) };
    });

    await runAutomationStep(steps, "create fixture actors and tokens", async () => {
      state.actors = await createFixtureActors(marker);
      state.tokens = await createFixtureTokens(scene, state.actors, marker);
      return {
        actors: state.actors.map((actor) => actor.id),
        tokens: state.tokens.map((token) => token.id),
      };
    });

    await runAutomationStep(steps, "create and activate fixture combat", async () => {
      state.combat = await createFixtureCombat(scene, state.tokens, marker);
      state.combatants = Array.from(state.combat.combatants);
      await state.combat.activate();
      return {
        combatId: state.combat.id,
        combatants: state.combatants.map((combatant) => combatant.id),
        previousCombatId,
      };
    });

    await runAutomationStep(steps, "create group and assign combatants", async () => {
      const groupId = await GroupManager.createGroup(state.combat, {
        name: fixtureName(runId, "Alpha"),
        img: "icons/svg/combat.svg",
        color: "#33aaff",
        pinned: false,
        hidden: false,
        initiativeMode: INITIATIVE_MODE.AVERAGE,
        moraleTrigger: MORALE_TRIGGER.BOTH,
        discipline: DISCIPLINE.STANDARD,
      }, []);
      await markFixtureGroup(state.combat, groupId, marker);
      state.groups.push(groupId);
      await GroupManager.addCombatantsToGroup(
        state.combat,
        groupId,
        state.combatants.slice(0, 2).map((combatant) => combatant.id)
      );
      return { groupId, memberCount: 2 };
    });

    await runAutomationStep(steps, "edit group and set remove and restore captain", async () => {
      const groupId = state.groups[0];
      const captainId = state.combatants[0].id;
      await GroupManager.editGroup(state.combat, groupId, {
        name: fixtureName(runId, "Alpha Edited"),
        color: "#44cc88",
        initiativeMode: INITIATIVE_MODE.HIGHEST,
        moraleTrigger: MORALE_TRIGGER.BOTH,
        discipline: DISCIPLINE.STANDARD,
      });
      await markFixtureGroup(state.combat, groupId, marker);
      await GroupManager.setCaptain(state.combat, groupId, captainId);
      await GroupManager.removeCaptain(state.combat, groupId);
      const removedCaptain = state.combat.getFlag(MODULE_ID, `groups.${groupId}.captainId`);
      assertAutomationCondition(removedCaptain === null, "Captain was not removed from the fixture group.", { removedCaptain });
      await GroupManager.setCaptain(state.combat, groupId, captainId);
      const restoredCaptain = state.combat.getFlag(MODULE_ID, `groups.${groupId}.captainId`);
      assertAutomationCondition(restoredCaptain === captainId, "Captain was not restored on the fixture group.", { restoredCaptain, captainId });
      return { groupId, captainId, removedCaptain, restoredCaptain };
    });

    await runAutomationStep(steps, "set reset and roll group initiative modes", async () => {
      const groupId = state.groups[0];
      await GroupManager.setGroupInitiative(state.combat, groupId, 14);
      const results = [];
      for (const mode of ["normal", "advantage", "disadvantage"]) {
        await GroupManager.resetGroupInitiative(state.combat, groupId);
        await GroupManager.rollGroupAndApplyInitiative(state.combat, groupId, { mode });
        let group = state.combat.getFlag(MODULE_ID, `groups.${groupId}`);
        assertAutomationCondition(Number.isFinite(group?.initiative), "Group initiative roll did not produce a finite initiative.", { mode, initiative: group?.initiative ?? null });
        const members = state.combat.combatants.filter(
          (combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId
        );
        const raw = members.map((combatant) => combatant.initiative);
        assertAutomationCondition(
          members.every((combatant) => combatant.getFlag(MODULE_ID, "rawInitiative") === combatant.initiative),
          "Raw initiative flags did not preserve native member rolls.",
          { mode, raw }
        );
        assertAutomationCondition(group.initiative === Math.max(...raw), "Highest mode did not use original member rolls.", { mode, group: group.initiative, raw });

        await GroupManager.editGroup(state.combat, groupId, { initiativeMode: INITIATIVE_MODE.LOWEST });
        group = state.combat.getFlag(MODULE_ID, `groups.${groupId}`);
        assertAutomationCondition(group.initiative === Math.min(...raw), "Mode switching did not recalculate from original member rolls.", { mode, group: group.initiative, raw });
        assertAutomationCondition(members.every((combatant, index) => combatant.initiative === raw[index]), "Mode switching rewrote native member initiative.", { mode, raw });

        await GroupManager.editGroup(state.combat, groupId, { initiativeMode: INITIATIVE_MODE.HIGHEST });
        results.push({ mode, initiative: Math.max(...raw), raw });
      }
      return { groupId, results };
    });

    await runAutomationStep(steps, "toggle visibility in all sync modes", async () => {
      const groupId = state.groups[0];
      const results = [];
      for (const [mode, expectTokenSync] of [
        [VISIBILITY_SYNC_MODE.BIDIRECTIONAL, true],
        [VISIBILITY_SYNC_MODE.TRACKER_ONLY, false],
        [VISIBILITY_SYNC_MODE.NONE, false],
      ]) {
        await setFixtureSetting(MODULE_ID, "visibilitySyncMode", mode);
        const before = getGroupTokenHiddenStates(state.scene, state.combat, groupId);
        assertTokenHiddenStates(before, false, `Fixture tokens should be visible before ${mode} visibility toggle.`);

        const hidden = await GroupManager.toggleGroupVisibility(state.combat, groupId);
        const afterHide = getGroupTokenHiddenStates(state.scene, state.combat, groupId);
        assertAutomationCondition(hidden === true, "Group visibility toggle did not hide the group.", { mode, hidden });
        assertTokenHiddenStates(afterHide, expectTokenSync, `Unexpected token hidden state after ${mode} hide toggle.`);

        const visible = await GroupManager.toggleGroupVisibility(state.combat, groupId);
        const afterShow = getGroupTokenHiddenStates(state.scene, state.combat, groupId);
        assertAutomationCondition(visible === false, "Group visibility toggle did not show the group.", { mode, visible });
        assertTokenHiddenStates(afterShow, false, `Fixture tokens should be visible after ${mode} show toggle.`);

        results.push({ mode, tokenSyncExpected: expectTokenSync, hiddenResult: hidden, visibleResult: visible });
      }
      await setFixtureSetting(MODULE_ID, "visibilitySyncMode", VISIBILITY_SYNC_MODE.BIDIRECTIONAL);
      return { groupId, results };
    });

    await runAutomationStep(steps, "all aggregate modes preserve native member initiative", async () => {
      const groupId = state.groups[0];
      const members = state.combatants.slice(0, 2);
      const raw = members.map((member) => member.initiative);
      // Shared mode deliberately rewrites members and has its own step.
      const modes = Object.values(INITIATIVE_MODE).filter((mode) => mode !== INITIATIVE_MODE.SHARED);
      for (const mode of modes) {
        await GroupManager.editGroup(state.combat, groupId, { initiativeMode: mode });
        const actual = state.combat.getFlag(MODULE_ID, `groups.${groupId}.initiative`);
        const expected = calculateGroupInitiative(raw, mode, raw[0]);
        assertAutomationCondition(actual === expected, "Aggregate mode did not use the original rolls.", { mode, actual, expected });
        assertAutomationCondition(members.every((member, index) => member.initiative === raw[index]), "Aggregate mode rewrote a member roll.", { mode });
      }
      return { modes, raw };
    });

    await runAutomationStep(steps, "remove combatant and delete a fixture group", async () => {
      const groupId = state.groups[0];
      const transientCombatantId = state.combatants[2].id;
      await GroupManager.addCombatantsToGroup(state.combat, groupId, [transientCombatantId]);
      await GroupManager.removeCombatantFromGroup(state.combat, transientCombatantId);

      const deleteGroupId = await GroupManager.createGroup(state.combat, {
        name: fixtureName(runId, "Delete Me"),
        img: "icons/svg/skull.svg",
        color: "#dd5555",
        pinned: false,
        hidden: false,
      }, []);
      await markFixtureGroup(state.combat, deleteGroupId, marker);
      await GroupManager.addCombatantsToGroup(state.combat, deleteGroupId, [transientCombatantId]);
      const deleted = await GroupManager.deleteGroup(state.combat, deleteGroupId, { confirm: false });
      assertAutomationCondition(deleted && !state.combat.getFlag(MODULE_ID, `groups.${deleteGroupId}`), "Deleted group metadata remains.");
      const removed = state.combat.combatants.get(transientCombatantId);
      assertAutomationCondition(!removed.getFlag(MODULE_ID, "groupId") && !removed.getFlag(MODULE_ID, "rawInitiative"), "Deleted group left membership or raw initiative flags.");
      return { groupId, transientCombatantId, deleteGroupId, deleted };
    });

    await runAutomationStep(steps, "auto-group remaining fixture combatants", async () => {
      const result = await GroupManager.autoGroupCombatants(state.combat, {
        combatants: state.combatants.slice(2),
        groupBy: "disposition",
        includeGrouped: false,
        includeSingletons: true,
      });

      let index = 1;
      for (const groupId of result.groupIds) {
        await GroupManager.editGroup(state.combat, groupId, {
          name: fixtureName(runId, `Auto ${index}`),
          color: "#aa77ff",
        });
        await markFixtureGroup(state.combat, groupId, marker);
        state.groups.push(groupId);
        index += 1;
      }

      return result;
    });

    await runAutomationStep(steps, "bulk rolls preserve dnd5e recovery and contiguous tied squads", async () => {
      const actor = state.combatants[0].actor;
      const [item] = await actor.createEmbeddedDocuments("Item", [withFixtureFlag({
        name: fixtureName(runId, "Initiative Recovery"),
        type: "feat",
        system: { uses: { max: "1", spent: 1, recovery: [{ period: "initiative", type: "recoverAll" }] } },
      }, marker)]);
      for (const method of ["manual", "rollAll", "rollNPC"]) {
        for (const groupId of state.groups) await GroupManager.resetGroupInitiative(state.combat, groupId);
        await item.update({ "system.uses.spent": 1 });
        if (method === "manual") {
          for (const groupId of state.groups) await GroupManager.rollGroupAndApplyInitiative(state.combat, groupId);
        } else {
          const result = await state.combat[method]({ messageMode: "gm" });
          assertAutomationCondition(result === state.combat, "Bulk wrapper did not preserve the system return value.", { method });
        }
        assertAutomationCondition(actor.items.get(item.id).system.uses.spent === 0, "Initiative-period uses were not recovered.", { method });
        assertAutomationCondition(state.combatants.every((member) => Number.isFinite(member.initiative)), "Fixture NPC initiative was not rolled.", { method });
        assertAutomationCondition(!GroupManager.isBulkRollInProgress(state.combat), "Bulk roll guard was not cleared.", { method });
      }
      // Deliberately interleave native initiative across two equally ranked squads.
      await state.combat.updateEmbeddedDocuments("Combatant", state.combatants.map((member, index) => ({
        _id: member.id, initiative: [20, 1, 18, 2][index],
      })), { sciGroupInitiative: true });
      for (const groupId of state.groups) await GroupManager.setGroupInitiative(state.combat, groupId, 10);
      const order = state.combat.turns.map((member) => member.getFlag(MODULE_ID, "groupId"));
      assertAutomationCondition(order[0] === order[1] && order[2] === order[3] && order[0] !== order[2], "Tied squads are not contiguous in the live combat comparator.", { order });
      return { methods: ["manual", "rollAll", "rollNPC"], recovery: true, order };
    });

    await runAutomationStep(steps, "native group roll derivation under SCI", async () => {
      const [alpha, bravo, charlie, delta] = state.actors;
      const previous = captureSettings(DND5E_DERIVATION_SETTING_KEYS, "dnd5e");
      const tokens = await createFixtureTokens(scene, [alpha, alpha, alpha, bravo, bravo, bravo, alpha, charlie, delta], marker);
      // A separate combat keeps the later steps' squad and turn counts unchanged.
      const combat = await createFixtureCombat(scene, tokens, marker);
      try {
        await combat.activate();
        const membersOf = (actor) => tokens
          .filter((token) => token.actorId === actor.id)
          .map((token) => combat.combatants.find((combatant) => combatant.tokenId === token.id));
        const alphas = membersOf(alpha);
        const bravos = membersOf(bravo);
        const others = [...membersOf(charlie), ...membersOf(delta)];
        const members = [...alphas, ...bravos, ...others];
        const memberDetails = () => members.map((member) => ({
          id: member.id,
          actorId: member.actorId,
          groupId: member.getFlag(MODULE_ID, "groupId"),
          initiative: member.initiative,
        }));
        const squadIds = [];
        for (const [label, squad] of [["Same A", alphas.slice(0, 3)], ["Same B", bravos], ["Mixed", [alphas[3], ...others]]]) {
          const groupId = await GroupManager.createGroup(combat, {
            name: fixtureName(runId, `Derivation ${label}`),
            img: "icons/svg/combat.svg",
            color: "#33aaff",
            pinned: false,
            hidden: false,
            initiativeMode: INITIATIVE_MODE.AVERAGE,
          }, []);
          await markFixtureGroup(combat, groupId, marker);
          await GroupManager.addCombatantsToGroup(combat, groupId, squad.map((member) => member.id));
          squadIds.push(groupId);
        }
        const [sameA, sameB, mixed] = squadIds;
        const rollsOf = (groupId) => combat.combatants
          .filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId)
          .map((combatant) => combatant.initiative);
        const resetSquads = async () => {
          for (const groupId of squadIds) await GroupManager.resetGroupInitiative(combat, groupId);
        };
        const assertAggregates = (scenario) => {
          for (const groupId of squadIds) {
            const rolls = rollsOf(groupId);
            const actual = combat.getFlag(MODULE_ID, `groups.${groupId}.initiative`);
            const expected = calculateGroupInitiative(rolls, INITIATIVE_MODE.AVERAGE);
            assertAutomationCondition(rolls.every(Number.isFinite), "A derivation squad member was left unrolled.", { scenario, rolls });
            assertAutomationCondition(actual === expected, "The squad aggregate does not match its member rolls.", { scenario, actual, expected, rolls });
          }
          assertAutomationCondition(
            members.every((member) => member.getFlag(MODULE_ID, "rawInitiative") === member.initiative),
            "Raw initiative flags do not mirror member initiative after rolling.",
            { scenario }
          );
        };
        // Three identical d20 results in both squads is a 1 in 160000 false failure.
        const assertRolledPerMember = (scenario) => {
          const same = [rollsOf(sameA), rollsOf(sameB)];
          assertAutomationCondition(same.some((rolls) => new Set(rolls).size > 1), "Same-actor squads shared one roll where each member should roll.", { scenario, same });
        };
        const rollNative = async () => {
          await resetSquads();
          await combat.rollNPC({ messageMode: "gm" });
          await waitForMutations(combat);
        };
        const rollSquads = async () => {
          await resetSquads();
          for (const groupId of squadIds) await GroupManager.rollGroupAndApplyInitiative(combat, groupId);
          await waitForMutations(combat);
        };
        const snapshot = () => ({ sameA: rollsOf(sameA), sameB: rollsOf(sameB), mixed: rollsOf(mixed) });

        await setFixtureSetting("dnd5e", "initiativeScore", "none");
        await setFixtureSetting("dnd5e", "initiativeGroupRoll", true);

        await rollNative();
        const derivedA = rollsOf(sameA);
        const derivedB = rollsOf(sameB);
        assertAutomationCondition(new Set(derivedA).size === 1 && new Set(derivedB).size === 1, "Roll Once per Creature did not derive one roll per base actor.", { derivedA, derivedB, members: memberDetails() });
        assertAutomationCondition(alphas[3].initiative === derivedA[0], "A mixed-squad member did not derive from its base actor's roll in another squad.", { derived: derivedA[0], members: memberDetails() });
        assertAggregates("native roll, group roll on");
        const nativeOn = snapshot();

        await resetSquads();
        await combat.rollInitiative([alphas[0].id], { messageMode: "gm" });
        await waitForMutations(combat);
        await combat.rollInitiative([alphas[1].id], { messageMode: "gm" });
        await waitForMutations(combat);
        assertAutomationCondition(alphas[0].initiative === alphas[1].initiative, "A lone native roll did not derive from an already rolled match before combat start.", { first: alphas[0].initiative, second: alphas[1].initiative });
        assertAutomationCondition(combat.getFlag(MODULE_ID, `groups.${sameA}.initiative`) === null, "A partially rolled squad acquired an aggregate from lone rolls.");
        const loneOn = [alphas[0].initiative, alphas[1].initiative];

        await rollSquads();
        assertRolledPerMember("squad roll, group roll on");
        assertAggregates("squad roll, group roll on");
        const squadOn = snapshot();

        await setFixtureSetting("dnd5e", "initiativeGroupRoll", false);

        await rollNative();
        assertRolledPerMember("native roll, group roll off");
        assertAggregates("native roll, group roll off");
        const nativeOff = snapshot();

        await rollSquads();
        assertRolledPerMember("squad roll, group roll off");
        assertAggregates("squad roll, group roll off");
        const squadOff = snapshot();

        return { nativeOn, loneOn, squadOn, nativeOff, squadOff };
      } finally {
        for (const [key, value] of Object.entries(previous)) await setFixtureSetting("dnd5e", key, value);
        await combat.delete();
        await scene.deleteEmbeddedDocuments("Token", tokens.map((token) => token.id));
        await state.combat.activate();
      }
    });

    await runAutomationStep(steps, "shared squad carries one initiative value", async () => {
      const tokens = await createFixtureTokens(scene, state.actors, marker);
      const combat = await createFixtureCombat(scene, tokens, marker);
      try {
        await combat.activate();
        const [first, captain, third, joiner] = tokens.map((token) => combat.combatants.find((combatant) => combatant.tokenId === token.id));
        const groupId = await GroupManager.createGroup(combat, {
          name: fixtureName(runId, "Shared"),
          img: "icons/svg/combat.svg",
          color: "#33aaff",
          pinned: false,
          hidden: false,
          initiativeMode: INITIATIVE_MODE.SHARED,
        }, []);
        await markFixtureGroup(combat, groupId, marker);
        await GroupManager.addCombatantsToGroup(combat, groupId, [first.id, captain.id, third.id]);
        await GroupManager.setCaptain(combat, groupId, captain.id);
        const squad = () => combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId);
        const squadValue = () => combat.getFlag(MODULE_ID, `groups.${groupId}.initiative`);
        const assertOneValue = async (scenario, expected = null) => {
          await waitForMutations(combat);
          await waitForCondition(() => {
            const values = new Set(squad().map((member) => member.initiative));
            return values.size === 1 && values.values().next().value === squadValue() && (expected === null || squadValue() === expected);
          });
          const rolls = squad().map((member) => member.initiative);
          assertAutomationCondition(Number.isFinite(squadValue()) && rolls.every((roll) => roll === squadValue()), "A shared squad does not carry one value.", { scenario, rolls, value: squadValue() });
          assertAutomationCondition(expected === null || squadValue() === expected, "A shared squad took the wrong value.", { scenario, expected, value: squadValue() });
          assertAutomationCondition(squad().every((member) => member.getFlag(MODULE_ID, "rawInitiative") === member.initiative), "Raw flags do not mirror the shared value.", { scenario });
          return squadValue();
        };

        const initiativeMessages = () => game.messages.filter((message) => message.getFlag("core", "initiativeRoll") && message.flavor?.includes(fixtureName(runId, "Shared"))).length;
        await GroupManager.rollGroupAndApplyInitiative(combat, groupId, { mode: "advantage" });
        const rolled = await assertOneValue("squad roll");
        assertAutomationCondition(initiativeMessages() === 1, "A shared squad roll did not produce exactly one roll message.", { messages: initiativeMessages() });

        await GroupManager.addCombatantsToGroup(combat, groupId, [joiner.id]);
        await assertOneValue("joiner before start", rolled);
        await GroupManager.removeCombatantFromGroup(combat, joiner.id);
        await waitForMutations(combat);

        await GroupManager.resetGroupInitiative(combat, groupId);
        await combat.rollNPC({ messageMode: "gm" });
        const bulk = await assertOneValue("native bulk roll");
        assertAutomationCondition(captain.getFlag(MODULE_ID, "nativeInitiative") === undefined, "The representative saved a native roll over its own.");
        const saved = [first, third].map((member) => member.getFlag(MODULE_ID, "nativeInitiative") ?? bulk);

        await GroupManager.editGroup(combat, groupId, { initiativeMode: INITIATIVE_MODE.HIGHEST });
        await waitForMutations(combat);
        const restored = [first.initiative, third.initiative];
        assertAutomationCondition(restored.every((roll, index) => roll === saved[index]), "Leaving shared mode did not restore native rolls.", { restored, saved });
        assertAutomationCondition(squad().every((member) => member.getFlag(MODULE_ID, "nativeInitiative") === undefined), "Leaving shared mode left saved native rolls.");
        await GroupManager.editGroup(combat, groupId, { initiativeMode: INITIATIVE_MODE.SHARED });
        await assertOneValue("returning to shared uses the representative", bulk);

        await first.update({ initiative: bulk + 3 });
        const edited = await assertOneValue("edit moves the squad", bulk + 3);

        await GroupManager.resetGroupInitiative(combat, groupId);
        await combat.rollInitiative([third.id], { messageMode: "gm" });
        const lone = await assertOneValue("lone roll");

        await combat.startCombat();
        await GroupManager.addCombatantsToGroup(combat, groupId, [joiner.id]);
        await assertOneValue("joiner after start", lone);
        const validation = await validateData({ combatId: combat.id });
        assertAutomationCondition(!validation.errors.length, "Shared squad data failed validation.", validation.errors);
        return { rolled, bulk, saved, restored, edited, lone };
      } finally {
        await combat.delete();
        await scene.deleteEmbeddedDocuments("Token", tokens.map((token) => token.id));
        await state.combat.activate();
      }
    });

    await runAutomationStep(steps, "placed encounter becomes a squad", async () => {
      const tokens = await createFixtureTokens(scene, state.actors, marker);
      const combat = await createFixtureCombat(scene, tokens, marker);
      try {
        await combat.activate();
        const important = combat.combatants.find((combatant) => combatant.tokenId === tokens[2].id);
        await important.actor.update({ "system.traits.important": true });
        const encounter = { name: fixtureName(runId, "Encounter"), img: "icons/svg/skull.svg" };

        assertAutomationCondition(await onEncounterPlaced(encounter, tokens, { combatBehavior: "none" }) === null, "A placement outside combat created a squad.");
        await setFixtureSetting(MODULE_ID, "encounterSquads", false);
        assertAutomationCondition(await onEncounterPlaced(encounter, tokens, { combatBehavior: "createCombatants" }) === null, "The disabled setting still created a squad.");
        await setFixtureSetting(MODULE_ID, "encounterSquads", true);

        await combat.rollNPC({ messageMode: "gm" });
        const groupId = await onEncounterPlaced(encounter, tokens, { combatBehavior: "rollInitiative" });
        await markFixtureGroup(combat, groupId, marker);
        await waitForMutations(combat);
        const group = combat.getFlag(MODULE_ID, `groups.${groupId}`);
        const rolls = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId).map((combatant) => combatant.initiative);
        assertAutomationCondition(rolls.length === tokens.length, "The placed members did not all join the squad.", { rolls });
        assertAutomationCondition(group.name === encounter.name && group.img === encounter.img, "The squad did not take the Encounter's name and image.", { group });
        assertAutomationCondition(group.captainId === important.id, "The Important NPC is not the captain.", { captainId: group.captainId, important: important.id });
        const expected = calculateGroupInitiative(rolls, group.initiativeMode);
        assertAutomationCondition(group.initiative === expected, "An already rolled placement did not produce an aggregate.", { rolls, initiative: group.initiative, expected });
        return { groupId, captainId: group.captainId, rolls, initiative: group.initiative };
      } finally {
        await combat.delete();
        await scene.deleteEmbeddedDocuments("Token", tokens.map((token) => token.id));
        await state.combat.activate();
      }
    });

    await runAutomationStep(steps, "encounter with no linked scene builds squads and syncs tokens", async () => {
      const combat = await game.combats.documentClass.create(withFixtureFlag({ name: fixtureName(runId, "Unlinked Combat"), active: false }, marker));
      const tokens = await createFixtureTokens(scene, state.actors, marker);
      try {
        await combat.activate();
        assertAutomationCondition(!combat.scene, "The fixture encounter is linked to a scene.");

        const groupId = await GroupManager.createGroup(combat, {
          name: fixtureName(runId, "Unlinked Selected"),
          img: "icons/svg/combat.svg",
          color: "#33aaff",
          pinned: false,
          hidden: false,
        }, tokens.slice(0, 2));
        await markFixtureGroup(combat, groupId, marker);
        await waitForMutations(combat);
        const selected = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId);
        assertAutomationCondition(selected.length === 2 && selected.every((member) => member.sceneId === scene.id), "Selected tokens did not join an unlinked encounter's squad.", { count: selected.length });

        const hidden = await GroupManager.toggleGroupVisibility(combat, groupId);
        assertAutomationCondition(hidden === true && tokens.slice(0, 2).every((token) => token.hidden), "Hiding a squad did not hide its tokens in an unlinked encounter.");
        await GroupManager.toggleGroupVisibility(combat, groupId);
        assertAutomationCondition(tokens.slice(0, 2).every((token) => !token.hidden), "Showing a squad did not show its tokens in an unlinked encounter.");

        // The same call dnd5e's placement makes, which leaves members in the unlinked viewed encounter.
        const placed = tokens.slice(2);
        await TokenDocument.implementation.createCombatants(placed, { combat });
        await waitForMutations(combat);
        const encounterGroupId = await onEncounterPlaced({ name: fixtureName(runId, "Unlinked Encounter"), img: "icons/svg/skull.svg" }, placed, { combatBehavior: "createCombatants" });
        await markFixtureGroup(combat, encounterGroupId, marker);
        await waitForMutations(combat);
        const members = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === encounterGroupId);
        assertAutomationCondition(members.length === placed.length, "A placed encounter's squad came out empty in an unlinked encounter.", { count: members.length });
        return { selected: selected.length, encounterMembers: members.length };
      } finally {
        await combat.delete();
        await scene.deleteEmbeddedDocuments("Token", tokens.map((token) => token.id));
        await state.combat.activate();
      }
    });

    await runAutomationStep(steps, "sidebar pins and squad visibility reach the right clients", async () => {
      const [alpha, bravo, charlie] = state.actors;
      const tokens = await createFixtureTokens(scene, [alpha, alpha, bravo, bravo, charlie], marker);
      const combat = await createFixtureCombat(scene, tokens, marker);
      try {
        await combat.activate();
        const members = tokens.map(token => combat.combatants.find(member => member.tokenId === token.id));
        const createSquad = async (label, squad) => {
          const groupId = await GroupManager.createGroup(combat, {
            name: fixtureName(runId, label), img: "icons/svg/combat.svg", color: "#33aaff", pinned: false, hidden: false,
          }, []);
          await markFixtureGroup(combat, groupId, marker);
          await GroupManager.addCombatantsToGroup(combat, groupId, squad.map(member => member.id));
          return groupId;
        };
        const openId = await createSquad("Open", members.slice(0, 2));
        const hiddenId = await createSquad("Hidden", members.slice(2, 4));
        await GroupManager.toggleGroupVisibility(combat, hiddenId);
        for (const pinned of [false, true]) {
          if (pinned) await GroupManager.editGroup(combat, hiddenId, { pinned });
          await settleFixture(combat, 600);
          const result = await context.collectClientDiagnostics?.({ includeDom: true, expectedNonGMClients: 1, expectedGMClients: 2 });
          state.earlierComparisons.push(comparisonSummary(pinned ? "after pin" : "before pin", result, true));
          for (const snapshot of result?.clientSnapshots ?? []) {
            const cards = snapshot.localUi?.trackerCards;
            if (!Array.isArray(cards)) continue; // Missing evidence is tracked by comparisonSummary.
            const visible = cards.find(card => card.groupId === openId);
            const hidden = cards.find(card => card.groupId === hiddenId);
            if (snapshot.user.isGM) {
              assertAutomationCondition(cards.length === 2 && visible?.canPin && hidden?.canPin && hidden.pinned === pinned,
                "A manager's sidebar is missing a squad or its pin state.");
            } else {
              assertAutomationCondition(cards.length === 1 && visible && !visible.canPin && !hidden,
                "The player sidebar did not respect squad visibility or management permissions.");
            }
          }
        }
        return { checked: ["before pin", "after pin"] };
      } finally {
        await combat.delete();
        await scene.deleteEmbeddedDocuments("Token", tokens.map(token => token.id));
        await state.combat.activate();
      }
    });

    await runAutomationStep(steps, "placing an Encounter runs through the real dnd5e path", async () => {
      const encounterData = dnd5e.dataModels.actor.EncounterData;
      assertAutomationCondition(game.modules.get(MODULE_ID)?.__encounterSquadsRegistered === true, "The Encounter wrapper is not registered.");
      const [alpha, bravo] = state.actors;
      const [encounter] = await Actor.createDocuments([withFixtureFlag({ name: fixtureName(runId, "Encounter Actor"), type: "encounter", img: "icons/svg/skull.svg" }, marker)]);
      const combat = await game.combats.documentClass.create(withFixtureFlag({ name: fixtureName(runId, "Encounter Combat"), active: false }, marker));
      const tokens = await createFixtureTokens(scene, [alpha, alpha, bravo], marker);
      // Only the interactive token placement is replaced. dnd5e's own combat code and the wrapper both run.
      const template = Object.getPrototypeOf(encounterData.prototype);
      const placement = Object.getOwnPropertyDescriptor(template, "placeMembers");
      let placed = tokens;
      template.placeMembers = async () => placed;
      try {
        await combat.activate();
        await tokens[2].actor.update({ "system.traits.important": true });
        await setFixtureSetting(MODULE_ID, "encounterSquads", true);
        const groupsBefore = () => Object.keys(combat.getFlag(MODULE_ID, "groups") ?? {}).length;

        const none = await encounter.system.placeMembers({ combatBehavior: "none" });
        assertAutomationCondition(none === tokens && !combat.combatants.size && !groupsBefore(), "Placement with no combat behavior touched the encounter.", { combatants: combat.combatants.size, groups: groupsBefore() });

        const returned = await encounter.system.placeMembers({ combatBehavior: "rollInitiative" });
        await waitForMutations(combat);
        await waitForCondition(() => groupsBefore() === 1 && combat.getFlag(MODULE_ID, `groups.${Object.keys(combat.getFlag(MODULE_ID, "groups"))[0]}.captainId`));
        assertAutomationCondition(returned === tokens, "The wrapper did not return dnd5e's placed tokens.");
        assertAutomationCondition(groupsBefore() === 1, "Placing the Encounter did not create one squad.", { groups: groupsBefore() });
        const [groupId, group] = Object.entries(combat.getFlag(MODULE_ID, "groups"))[0];
        const members = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId);
        assertAutomationCondition(members.length === tokens.length && members.every((member) => Number.isFinite(member.initiative)), "The placed members did not join the squad with rolled initiative.", { members: members.map((member) => member.initiative) });
        assertAutomationCondition(group.name === encounter.name && group.img === encounter.img, "The squad did not take the Encounter's name and image.", { group });
        const important = combat.combatants.find((combatant) => combatant.tokenId === tokens[2].id);
        assertAutomationCondition(group.captainId === important.id, "The Important NPC is not the captain.", { captainId: group.captainId, important: important.id });
        const rolls = members.map((member) => member.initiative);
        assertAutomationCondition(group.initiative === calculateGroupInitiative(rolls, group.initiativeMode), "The already rolled members did not produce an aggregate.", { rolls, initiative: group.initiative });

        await setFixtureSetting(MODULE_ID, "encounterSquads", false);
        placed = await createFixtureTokens(scene, [bravo], marker);
        await encounter.system.placeMembers({ combatBehavior: "createCombatants" });
        await waitForMutations(combat);
        assertAutomationCondition(groupsBefore() === 1 && combat.combatants.size === tokens.length + 1, "The disabled setting still created a squad, or dnd5e did not add the member.", { groups: groupsBefore(), combatants: combat.combatants.size });
        return { groupId, captain: important.id, rolls, sceneLinked: !!combat.scene };
      } finally {
        if (placement) Object.defineProperty(template, "placeMembers", placement);
        else delete template.placeMembers;
        await setFixtureSetting(MODULE_ID, "encounterSquads", true);
        await combat.delete();
        const fixtureTokens = [...new Set([...tokens, ...placed])];
        await scene.deleteEmbeddedDocuments("Token", fixtureTokens.map((token) => token.id));
        await encounter.delete();
        await state.combat.activate();
      }
    });

    await runAutomationStep(steps, "started encounter preserves active member during reordering and skip", async () => {
      await state.combat.startCombat();
      const activeId = state.combat.combatant.id;
      const groupId = state.combat.combatant.getFlag(MODULE_ID, "groupId");
      await GroupManager.setGroupInitiative(state.combat, groupId, -10);
      assertAutomationCondition(state.combat.combatant.id === activeId, "SCI reordering changed the active combatant.");
      assertAutomationCondition(state.combat.turns.at(-1).getFlag(MODULE_ID, "groupId") === groupId, "Lowering the score left stale turn order.");
      assertAutomationCondition(state.combat._source.turn === state.combat.turn, "Preserved turn index was not persisted.");
      await ui.combat.render({ force: true });
      const root = ui.combat.element;
      const rows = Array.from(root.querySelectorAll("li[data-combatant-id]"));
      ui.combat.renderGroups(root); ui.combat.renderGroups(root);
      assertAutomationCondition(root.querySelectorAll(".sci-combatant-group[data-group-key]").length === state.groups.length, "Repeated rendering duplicated or lost squad cards.");
      assertAutomationCondition(rows.every(row => root.contains(row)), "Card rendering replaced native member rows.");
      await GroupManager.skipGroupTurn(state.combat, groupId);
      assertAutomationCondition(state.combat.combatant.getFlag(MODULE_ID, "groupId") !== groupId, "Skip did not leave the active squad.");
      const tracker = await context.collectClientDiagnostics?.({ includeDom: true, expectedNonGMClients: 1, expectedGMClients: 2 });
      state.earlierComparisons.push(comparisonSummary("tracker", tracker));
      return { activeId, preservedTurn: true, cardCount: state.groups.length, clientStatus: tracker?.status ?? "not-run" };
    });

    await runAutomationStep(steps, "roll morale rally and clear morale", async () => {
      const groupId = state.groups[0];
      await MoraleManager.rollMorale(state.combat, groupId);
      const target = state.combat.combatants.get(state.combatants[0].id);
      await target.setFlag(MODULE_ID, "moraleStatus", "failed");
      await MoraleManager.applyMoraleEffect(target);
      const rallyResult = await MoraleManager.rallyMorale(state.combat, groupId, target.id);
      await MoraleManager.clearMorale(state.combat, groupId);
      return {
        groupId,
        targetId: target.id,
        rallyAttempted: !!rallyResult,
      };
    });

    await runAutomationStep(steps, "morale effects use V14 images and preserve unrelated effects", async () => {
      const target = state.combatants[0];
      const actor = target.actor;
      const results = [];
      for (const status of ["frightened", "prone", "fleeing", "none"]) {
        await setFixtureSetting(MODULE_ID, "moraleStatusEffect", status);
        const [unrelated] = await actor.createEmbeddedDocuments("ActiveEffect", [withFixtureFlag({
          name: fixtureName(runId, `Unrelated ${status}`),
          img: "icons/svg/aura.svg",
          statuses: status === "none" ? [] : [status],
        }, marker)]);
        await MoraleManager.applyMoraleEffect(target);
        const managed = actor.effects.filter((effect) => effect.getFlag(MODULE_ID, "moraleEffect"));
        assertAutomationCondition(managed.length === (status === "none" ? 0 : 1), "Unexpected number of module-owned morale effects.", { status, count: managed.length });
        if (status === "fleeing") {
          assertAutomationCondition(managed[0].img === "icons/svg/terror.svg", "Fleeing effect image was lost during V14 data validation.");
          assertAutomationCondition(managed[0].name === game.i18n.localize("SCI.Effect.Fleeing"), "The registered Fleeing condition name was not localized.", { name: managed[0].name });
        }
        await MoraleManager.clearMoraleEffect(target);
        assertAutomationCondition(actor.effects.has(unrelated.id), "Clearing morale removed an unrelated effect.", { status });
        assertAutomationCondition(!actor.effects.some((effect) => effect.getFlag(MODULE_ID, "moraleEffect")), "Clearing morale left a managed effect.", { status });
        await actor.deleteEmbeddedDocuments("ActiveEffect", [unrelated.id]);
        results.push(status);
      }

      const fleeingCondition = CONFIG.statusEffects.fleeing;
      assertAutomationCondition(fleeingCondition?.hud !== false && CONFIG.DND5E.conditionTypes.fleeing?.name === game.i18n.localize("SCI.Effect.Fleeing"), "Fleeing is not offered as a localized condition.", { fleeingCondition });
      await setFixtureSetting(MODULE_ID, "moraleStatusEffect", "fleeing");
      await actor.update({ "system.traits.ci.value": ["fleeing"] });
      await MoraleManager.applyMoraleEffect(target);
      const immuneEffects = actor.effects.filter((effect) => effect.getFlag(MODULE_ID, "moraleEffect")).length;
      const immuneHasStatus = actor.statuses.has("fleeing");
      await MoraleManager.clearMoraleEffect(target);
      await actor.update({ "system.traits.ci.value": [] });
      await setFixtureSetting(MODULE_ID, "moraleStatusEffect", "none");
      assertAutomationCondition(immuneEffects === 1 && !immuneHasStatus, "A condition-immune actor still gained the Fleeing status.", { immuneEffects, immuneHasStatus });
      return { statuses: results, immuneActorIgnoresFleeing: true };
    });

    await runAutomationStep(steps, "morale effect duration expiry observed in a started combat", async () => {
      const groupId = state.groups[0];
      const target = state.combat.combatants.get(state.combatants[0].id);
      const actor = target.actor;
      const previousStatus = game.settings.get(MODULE_ID, "moraleStatusEffect");
      const position = () => ({ round: state.combat.round, turn: state.combat.turn, combatantId: state.combat.combatant?.id ?? null });
      try {
        const observations = {};
        // Built-in statuses and the custom Fleeing effect build their duration differently.
        for (const status of ["frightened", "fleeing"]) {
          await setFixtureSetting(MODULE_ID, "moraleStatusEffect", status);
          await target.setFlag(MODULE_ID, "moraleStatus", "failed");
          await MoraleManager.applyMoraleEffect(target);
          const effect = actor.effects.find((candidate) => candidate.getFlag(MODULE_ID, "moraleEffect"));
          assertAutomationCondition(effect, "The morale effect was not created in the started combat.", { status });
          const createdAt = position();
          const source = { duration: foundry.utils.deepClone(effect._source.duration), start: foundry.utils.deepClone(effect._source.start) };
          // In combat dnd5e keeps an expired effect, marked and suppressed, so read its state each turn.
          const readOutcome = () => {
            const current = actor.effects.get(effect.id);
            return !current ? "deleted" : current.duration.expired ? "expired" : null;
          };
          // This records the behavior for the 14.4.0 decision; it does not assert a turn.
          const maxTurns = state.combat.turns.length * 3;
          let turnsWalked = 0;
          while (!readOutcome() && turnsWalked < maxTurns) {
            await state.combat.nextTurn();
            await waitForMutations(state.combat);
            await new Promise((resolve) => setTimeout(resolve, 100));
            turnsWalked += 1;
          }
          const outcome = readOutcome();
          const remaining = actor.effects.get(effect.id);
          assertAutomationCondition(source.duration.value === 1 && source.duration.units === "rounds", "The morale effect did not store the configured duration.", { status, source });
          assertAutomationCondition(outcome === "expired", "The timed morale effect did not expire within three rounds.", { status, outcome, turnsWalked });
          assertAutomationCondition(!actor.statuses.has(status), "An expired morale effect still applies its status.", { status });
          const expiredState = { effectActive: remaining?.active ?? null, actorHasStatus: actor.statuses.has(status) };
          await MoraleManager.applyMoraleEffect(target);
          const reapplied = actor.effects.filter((candidate) => candidate.getFlag(MODULE_ID, "moraleEffect"));
          assertAutomationCondition(reapplied.length === 1 && reapplied[0].active && actor.statuses.has(status), "A repeat failure did not reactivate the expired morale effect.", { status, count: reapplied.length });
          observations[status] = {
            source,
            createdAt,
            outcome,
            endedAt: outcome ? position() : null,
            turnsWalked,
            ...expiredState,
            moraleStatusAfter: target.getFlag(MODULE_ID, "moraleStatus") ?? null,
          };
          await MoraleManager.clearMorale(state.combat, groupId);
        }
        return {
          moraleEffectDuration: game.settings.get(MODULE_ID, "moraleEffectDuration"),
          targetId: target.id,
          turnsPerRound: state.combat.turns.length,
          observations,
        };
      } finally {
        await MoraleManager.clearMorale(state.combat, groupId);
        await setFixtureSetting(MODULE_ID, "moraleStatusEffect", previousStatus);
      }
    });

    await runAutomationStep(steps, "unlinked casualty does not kill a captain sharing its base actor", async () => {
      const groupId = state.groups[0];
      const captain = state.combatants[0];
      const casualty = state.combatants[1];
      await casualty.token.update({ actorId: captain.actorId });
      await casualty.update({ actorId: captain.actorId });
      await GroupManager.editGroup(state.combat, groupId, { moraleTrigger: MORALE_TRIGGER.CAPTAIN_DEATH });
      await GroupManager.setCaptain(state.combat, groupId, captain.id);
      await MoraleManager.clearMorale(state.combat, groupId);
      await casualty.actor.update({ "system.attributes.hp.value": 0 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assertAutomationCondition(!MoraleManager.hasCaptainDeathTriggered(state.combat, groupId), "Another unlinked token's HP loss triggered captain death.");
      assertAutomationCondition(state.combat.getFlag(MODULE_ID, `groups.${groupId}.captainId`) === captain.id, "The living captain was cleared.");
      await casualty.actor.update({ "system.attributes.hp.value": 10 });
      await waitForMutations(state.combat);
      const messagesBefore = new Set(game.messages.map(message => message.id));
      const events = await Promise.allSettled([
        captain.actor.update({ "system.attributes.hp.value": 0 }),
        captain.update({ defeated: true }),
      ]);
      for (const event of events) if (event.status === "rejected") throw event.reason;
      const deadline = Date.now() + 2000;
      while (state.combat.getFlag(MODULE_ID, `groups.${groupId}.captainId`) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assertAutomationCondition(MoraleManager.hasCaptainDeathTriggered(state.combat, groupId), "The captain's own HP loss did not trigger morale.");
      assertAutomationCondition(!state.combat.getFlag(MODULE_ID, `groups.${groupId}.captainId`), "The fallen captain was not cleared.");
      await waitForMutations(state.combat);
      const groupName = state.combat.getFlag(MODULE_ID, `groups.${groupId}.name`);
      const newMessages = game.messages.filter(message => !messagesBefore.has(message.id) && message.content.includes(groupName));
      const captainResponses = newMessages.filter(message => message.content.includes(game.i18n.localize("SCI.Chat.CaptainFallenTitle"))).length;
      const moraleResponses = newMessages.filter(message => message.content.includes(game.i18n.format("SCI.Chat.MoraleCheckTitle", { name: groupName }))).length;
      assertAutomationCondition(captainResponses === 1 && moraleResponses === 1, "Simultaneous captain HP/defeat produced duplicate or missing automatic responses.", { captainResponses, moraleResponses });
      return { distinctActorUuids: captain.actor.uuid !== casualty.actor.uuid, actualCaptainDeathTriggered: true, captainResponses, moraleResponses };
    });

    await runAutomationStep(steps, "large tied squads preserve PC filtering with SCI-only grouping", async () => {
      await waitForMutations(state.combat);
      const [pc] = await Actor.createDocuments([withFixtureFlag({
        name: fixtureName(runId, "Player Character"), type: "character", img: "icons/svg/mystery-man.svg",
        ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE, ...Object.fromEntries(game.users.filter(user => !user.isGM).map(user => [user.id, CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER])) },
      }, marker)]);
      const actors = Array.from({ length: 22 }, (_, index) => index === 0 ? pc : state.actors[index % state.actors.length]);
      const tokens = await createFixtureTokens(scene, actors, marker);
      const created = await state.combat.createEmbeddedDocuments("Combatant", tokens.map((token, index) => withFixtureFlag({
        tokenId: token.id, actorId: token.actorId, sceneId: scene.id, hidden: false,
        flags: { [MODULE_ID]: { groupId: index < 20 ? state.groups[index % 2] : UNGROUPED } },
      }, marker)));
      await waitForMutations(state.combat);
      for (const id of state.groups) await GroupManager.resetGroupInitiative(state.combat, id);
      await state.combat.rollNPC({ messageMode: "gm" });
      await waitForMutations(state.combat);
      const playerMember = created.find(c => c.actorId === pc.id);
      assertAutomationCondition(playerMember?.hasPlayerOwner && playerMember.initiative === null, "Roll NPCs rolled a player-owned character.", { id: playerMember?.id, playerOwner: playerMember?.hasPlayerOwner, initiative: playerMember?.initiative });
      assertAutomationCondition(created.filter(c => c.id !== playerMember.id).every(c => Number.isFinite(c.initiative)), "Roll NPCs missed fixture NPCs.");
      const playerGroupId = playerMember.getFlag(MODULE_ID, "groupId");
      assertAutomationCondition(state.combat.getFlag(MODULE_ID, `groups.${playerGroupId}.initiative`) === null, "A partially rolled squad acquired an aggregate.");
      await state.combat.rollAll({ messageMode: "gm" });
      await waitForMutations(state.combat);
      const raw = new Map(state.combat.combatants.map(c => [c.id, c.initiative]));
      for (const id of state.groups) await GroupManager.setGroupInitiative(state.combat, id, 10);
      for (const id of state.groups) {
        const positions = state.combat.turns.flatMap((c, index) => c.getFlag(MODULE_ID, "groupId") === id ? [index] : []);
        assertAutomationCondition(positions.length === 12 && positions.at(-1) - positions[0] === 11, "A tied twelve-member squad is not contiguous.", { id, positions });
      }
      assertAutomationCondition(state.combat.combatants.every(c => c.initiative === raw.get(c.id)), "Tied ordering rewrote native rolls.");
      const nativeMembers = created.filter(c => c.getFlag(MODULE_ID, "groupId") === UNGROUPED);
      const legacyId = foundry.utils.randomID();
      // Materialize saved native data through the real document preparation path.
      // This detached clone never enters the world or dispatches document writes.
      const legacy = state.combat.clone({
        groups: [{ _id: legacyId, name: "SCI legacy preparation fixture", initiative: 99 }],
        combatants: nativeMembers.map(c => ({ ...c.toObject(), group: legacyId })),
      });
      assertAutomationCondition(legacy.groups.has(legacyId), "Saved native group data was removed.");
      assertAutomationCondition(legacy.combatants.every(c => c._source.group === legacyId && c.group === null && c.initiative === raw.get(c.id)), "Saved native membership changed or still overrides member initiative.");
      assertAutomationCondition(legacy.createGroups().size === 0 && state.combat.createGroups().size === 0, "Native automatic grouping remains enabled.");
      const denied = await state.combat.createEmbeddedDocuments("CombatantGroup", [withFixtureFlag({ name: fixtureName(runId, "Disabled Native Group") }, marker)]);
      assertAutomationCondition(denied.length === 0, "Creating a new native group was not prevented.");
      await ui.combat.render({ force: true });
      assertAutomationCondition(!ui.combat.element.querySelector(".combatant-group[data-group-key]"), "A native group header remains visible.");
      if (context.collectClientDiagnostics) state.clientAcceptance = await context.collectClientDiagnostics({ includeDom: true, expectedNonGMClients: 1, expectedGMClients: 2 });
      return { squadSizes: [12, 12], playerFiltering: true, groupingPolicy: "sci-only-preserve-native-data", savedNativeDataPreserved: true, clientStatus: state.clientAcceptance?.status ?? "not-run" };
    });

    await runAutomationStep(steps, "validate fixture combat data", async () => {
      if (typeof validateData !== "function") {
        throw new Error("Fixture validation requires a validateData callback.");
      }
      const validation = await validateData({ combatId: state.combat.id });
      if (validation.errors.length) {
        assertAutomationCondition(false, `Fixture validation failed with ${validation.errors.length} error(s).`, validation.errors);
      }
      return validation.checked;
    });
  } catch (err) {
    failure = serializeError(err);
  } finally {
    if (clockHook !== null) Hooks.off("preUpdateCombat", clockHook);
    if (chatHook) Hooks.off("preCreateChatMessage", chatHook);

    const restoreErrors = [];
    try {
      await settings.restore();
    } catch (err) {
      restoreErrors.push({ stage: "settings", ...serializeError(err) });
    }
    try {
      await restorePreviousCombat(previousCombatId, state.combat);
    } catch (err) {
      restoreErrors.push({ stage: "combat", ...serializeError(err) });
    }


    if (cleanupAfter) {
      try {
        cleanupAfterResult = await cleanupFixturesInternal({ scene, runId });
      } catch (err) {
        cleanupAfterResult = {
          success: false,
          error: serializeError(err),
        };
      }
    }
    try {
      await restoreFixtureView(view);
    } catch (err) {
      restoreErrors.push({ stage: "view", ...serializeError(err) });
    }
    if (game.time.worldTime !== clock) restoreErrors.push({ stage: "worldTime", message: "World time changed. Check other writers before recovery." });
    if (restoreErrors.length) restoreError = restoreErrors;
  }

  const afterCounts = getWorldDocumentCounts(scene);
  const remainingFixtures = getFixtureCounts(scene,runId);
  const documentCountDelta = getDocumentCountDelta(beforeCounts, afterCounts);
  const cleanupVerified = cleanupAfter && !restoreError && cleanupAfterResult?.success === true && Object.values(remainingFixtures).every((count) => count === 0);
  const restoredSettings = captureSettings(MUTATION_SETTING_KEYS);
  const settingsRestored = settingsMatch(previousSettings, restoredSettings);
  const dnd5eSettingsRestored = settingsMatch(previousDnd5eSettings, captureSettings(DND5E_RECORDED_SETTING_KEYS, "dnd5e"));
  const previousCombatRestored = previousCombatId
    ? game.combat?.id === previousCombatId
    : game.combat?.id !== state.combat?.id;
  const clientAcceptance = withPriorComparisons(state.clientAcceptance, state.earlierComparisons);
  const failedSteps = steps.filter((step) => !step.pass);
  const success = !failure
    && !restoreError
    && !failedSteps.length
    && cleanupAfterResult?.success !== false
    && (!cleanupAfter || cleanupVerified)
    && settingsRestored
    && dnd5eSettingsRestored
    && previousCombatRestored;

  return {
    success,
    gameplayAcceptancePassed: success && cleanupVerified && clientAcceptance.status === "passed",
    clientAcceptance,
    runId,
    fixturePrefix: FIXTURE_PREFIX,
    dnd5eSettings: previousDnd5eSettings,
    beforeCounts,
    afterCounts,
    documentCountDelta,
    cleanupBefore: cleanupBeforeResult,
    cleanupAfter: cleanupAfterResult,
    cleanupVerified,
    remainingFixtures,
    restored: {
      settings: !restoreError && settingsRestored,
      dnd5eSettings: dnd5eSettingsRestored,
      worldTime: game.time.worldTime === clock,
      view: !restoreError?.some(error => error.stage === "view"),
      previousCombatId,
      previousCombat: previousCombatRestored,
    },
    failure,
    restoreError,
    steps,
  };
}

// Preserve every comparison without retaining three additional sets of private snapshots.
export function comparisonSummary(name, result, requireCards = false) {
  const answers = result?.clientSnapshots ?? [];
  const hasRole = isGM => answers.some(s => s?.user?.isGM === isGM && !s.error
    && (!requireCards || Array.isArray(s.localUi?.trackerCards)));
  const assistant = hasRole(true);
  const player = hasRole(false);
  const missing = result?.missingClients?.length ?? 0;
  const status = result?.status === "failed" ? "failed"
    : result?.status === "passed" && player && assistant && !missing ? "passed" : "inconclusive";
  return { name, status, player, assistant, missing };
}

export function withPriorComparisons(final, earlier) {
  const latest = comparisonSummary("large tied squads", final);
  const stages = [...earlier, latest];
  const status = stages.some(s => s.status === "failed") ? "failed"
    : stages.every(s => s.status === "passed") ? "passed" : "inconclusive";
  const assertions = [...(final?.assertions ?? []), ...stages.map(({ name, status, ...details }) =>
    ({ name: "client comparison: " + name, status, details }))];
  return { ...final, status, success: status === "passed", assertions, stages };
}

export async function cleanupFixtures(args = {}) {
  assertActiveSceneReady();

  const scene = canvas?.scene ?? null;
  const runId = normalizeRunId(args.runId);
  if (!runId) throw Error("Cleanup requires an exact runId.");
  return cleanupFixturesInternal({ scene, runId });
}

function assertActiveSceneReady() {
  if (!canvas?.scene) {
    throw new Error("Mutating diagnostics require an active scene.");
  }

  if (!canvas.ready) {
    throw new Error("Mutating diagnostics require the active canvas to be ready.");
  }
}

async function runAutomationStep(steps, name, fn) {
  const startedAt = Date.now();
  try {
    const details = await fn();
    steps.push({
      name,
      pass: true,
      durationMs: Date.now() - startedAt,
      details: details ?? null,
    });
  } catch (err) {
    steps.push({
      name,
      pass: false,
      durationMs: Date.now() - startedAt,
      error: serializeError(err),
    });
    throw err;
  }
}

/** Allow queued document work and the tracker draw to settle before assertions. */
async function settleFixture(combat, delayMs = 150) {
  await waitForMutations(combat);
  await new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function waitForCondition(condition, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
}

function assertAutomationCondition(condition, message, details = null) {
  if (condition) return;
  const error = new Error(message);
  error.details = details;
  throw error;
}

function getGroupTokenHiddenStates(scene, combat, groupId) {
  const members = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId);
  return members.map((combatant) => {
    const token = scene?.tokens?.get?.(combatant.tokenId) ?? null;
    return {
      combatantId: combatant.id,
      tokenId: combatant.tokenId,
      hidden: token?.hidden ?? null,
    };
  });
}

function assertTokenHiddenStates(states, expectedHidden, message) {
  const mismatches = states.filter((state) => state.hidden !== expectedHidden);
  assertAutomationCondition(states.length > 0 && mismatches.length === 0, message, {
    expectedHidden,
    states,
    mismatches,
  });
}

function normalizeRunId(value) {
  if (value === undefined) return null;
  const runId = value;
  if (typeof runId !== "string" || !ID_PATTERN.test(runId)) {
    throw new Error("runId contains unsupported characters.");
  }
  return runId;
}

function fixtureName(runId, label) {
  return `${FIXTURE_PREFIX} ${runId} ${label}`;
}

function createFixtureMarker(runId, action) {
  return {
    runId,
    action,
    fixtureName: fixtureName(runId, action),
    worldId: game.world?.id ?? null,
    sceneId: canvas?.scene?.id ?? null,
    createdAt: new Date().toISOString(),
  };
}

function withFixtureFlag(data, marker) {
  return foundry.utils.mergeObject(data, {
    flags: {
      [MODULE_ID]: {
        [FIXTURE_FLAG]: marker,
      },
    },
  }, { inplace: false });
}

function getSettingValue(key, namespace = MODULE_ID) {
  try {
    return game.settings.get(namespace, key);
  } catch (err) {
    return { error: err.message };
  }
}

function captureSettings(keys, namespace = MODULE_ID) {
  const settings = {};
  for (const key of keys) {
    settings[key] = getSettingValue(key, namespace);
  }
  return settings;
}

async function applyAutomationSettings(setFixtureSetting) {
  const updates = {
    autoCollapseGroups: true,
    defaultGroupPinned: false,
    defaultInitiativeMode: INITIATIVE_MODE.AVERAGE,
    encounterSquads: true,
    visibilitySyncMode: VISIBILITY_SYNC_MODE.BIDIRECTIONAL,
    moraleEnabled: true,
    moraleStatusEffect: "frightened",
    moraleMobConfidenceDivisor: 1,
    moraleEffectDuration: 1,
  };

  for (const [key, value] of Object.entries(updates)) {
    await setFixtureSetting(MODULE_ID, key, value);
  }
}

export function isolateFixtureClock(combat, options, userId, marker) {
  const stored = getFixtureMarker(combat);
  if (!marker?.runId || !marker.createdAt || !game.user?.id || userId !== game.user.id
    || marker.action !== "runAutomation" || stored?.createdAt !== marker.createdAt
    || stored.action !== marker.action || combat.scene?.id !== marker.sceneId
    || !isFixtureDocument(combat, marker.runId, marker.sceneId)) return;
  if (Number.isFinite(options?.worldTime?.delta)) options.worldTime = { ...options.worldTime, delta: 0 };
}

// Each automation writes only primitive world settings. A default value returned by
// Foundry may be backed by a transient Setting with no ID. Preserve that distinction.
export function fixtureSettings(settings) {
  const writes = new Map();
  function read(namespace, key) {
    const doc = settings.get(namespace, key, { document: true });
    if (doc?.key !== namespace + "." + key || doc.user != null || !["string", "boolean", "number"].includes(typeof doc.value)
      || settings.settings.get(doc.key)?.scope !== "world") throw Error("Unexpected fixture setting " + key);
    return { id: doc.id ?? null, value: doc.value, doc };
  }
  const matches = (a, b) => a.id === b.id && a.value === b.value;
  // A real settings form saves through its own handler. Reconcile only the
  // declared edits, including a partial save if the second write throws.
  async function submit(namespace, changes, save) {
    const fields = Object.entries(changes).map(([key, value]) => {
      const current = read(namespace, key);
      const entry = writes.get(current.doc.key) ?? { namespace, key, original: current, last: current };
      if (!matches(current, entry.last)) throw Error("Setting changed before form save " + key);
      return { key, value, entry };
    });
    try {
      await save();
    } finally {
      const conflicts = [];
      for (const {key, value, entry} of fields) {
        const current = read(namespace, key);
        if (matches(current, entry.last)) continue;
        if (!current.id || (entry.last.id && current.id !== entry.last.id) || current.value !== value) {
          conflicts.push(key);
          continue;
        }
        entry.last = current;
        writes.set(current.doc.key, entry);
      }
      if (conflicts.length) throw Error("Unexpected form changes " + conflicts.join(", "));
    }
  }
  async function set(namespace, key, value) {
    const current = read(namespace, key);
    const entry = writes.get(current.doc.key) ?? { namespace, key, original: current, last: current };
    if (!matches(current, entry.last)) throw Error("Setting changed during automation " + key);
    if (current.value === value) return;
    const written = await settings.set(namespace, key, value, { document: true });
    const result = read(namespace, key);
    if (!result.id || result.id !== written?.id || (current.id && current.id !== result.id)
      || result.value !== value) throw Error("Could not verify fixture setting " + key);
    entry.last = result;
    writes.set(current.doc.key, entry);
  }
  async function restore() {
    const failures = [];
    for (const {namespace, key, original, last} of [...writes.values()].reverse()) {
      try {
        const current = read(namespace, key);
        if (!matches(current, last)) throw Error("Setting changed outside this run " + key);
        if (current.value !== original.value) await settings.set(namespace, key, original.value);
        const restored = read(namespace, key);
        if (restored.id !== last.id || restored.value !== original.value) throw Error("Setting reset refused " + key);
        if (original.id === null) await restored.doc.delete();
        if (!matches(read(namespace, key), original)) throw Error("Setting storage differs " + key);
      } catch (error) { failures.push(error.message); }
    }
    if (failures.length) throw Error(failures.join(", "));
  }
  return { set, submit, restore };
}

function captureFixtureView() {
  return {
    scene: canvas.scene, level: canvas.level?.id, user: game.user.id,
    selected: canvas.tokens.controlled.map(t => t.id).sort(), targets: [...game.user.targets].map(t => t.id).sort(),
    x: canvas.stage.pivot.x, y: canvas.stage.pivot.y, scale: canvas.stage.scale.x,
  };
}

async function restoreFixtureView(view) {
  if (game.user.id !== view.user || canvas.scene !== view.scene || canvas.level?.id !== view.level)
    throw Error("Viewer or scene changed during automation.");
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const selected = () => canvas.tokens.controlled.map(t => t.id).sort();
  const targets = () => [...game.user.targets].map(t => t.id).sort();
  if (!same(selected(), view.selected)) {
    if (!view.selected.every(id => canvas.tokens.get(id)?.document?.isOwner)) throw Error("Original selection unavailable.");
    canvas.tokens.releaseAll();
    for (const id of view.selected) canvas.tokens.get(id).control({ releaseOthers: false });
  }
  if (!same(targets(), view.targets)) game.user.updateTokenTargets(view.targets);
  await canvas.pan({ x: view.x, y: view.y, scale: view.scale });
  if (!same(selected(), view.selected) || !same(targets(), view.targets)
    || canvas.stage.pivot.x !== view.x || canvas.stage.pivot.y !== view.y || canvas.stage.scale.x !== view.scale) throw Error("View restoration failed.");
}

function settingsMatch(expected, actual) {
  return Object.entries(expected).every(([key, value]) => {
    if (value && typeof value === "object" && "error" in value) return true;
    return actual[key] === value;
  });
}

function getDocumentCountDelta(beforeCounts, afterCounts) {
  const delta = {};
  for (const key of Object.keys(beforeCounts)) {
    delta[key] = (afterCounts[key] ?? 0) - (beforeCounts[key] ?? 0);
  }
  return delta;
}

function installFixtureChatMarker(marker) {
  const hook = (message, data = {}) => {
    const searchable = [
      data.content,
      data.flavor,
      data.speaker?.alias,
      message?.content,
      message?.flavor,
      message?.speaker?.alias,
    ].filter(Boolean).join(" ");

    if (!searchable.includes(FIXTURE_PREFIX)) return;
    message.updateSource({
      [`flags.${MODULE_ID}.${FIXTURE_FLAG}`]: marker,
    });
  };

  Hooks.on("preCreateChatMessage", hook);
  return hook;
}

async function createFixtureActors(marker) {
  const actorData = [
    { label: "Alpha", dex: 14, wis: 10, hp: 12, cr: 0.25 },
    { label: "Bravo", dex: 12, wis: 12, hp: 11, cr: 0.25 },
    { label: "Charlie", dex: 10, wis: 8, hp: 10, cr: 0.125 },
    { label: "Delta", dex: 16, wis: 10, hp: 9, cr: 0.125 },
  ].map((entry) => withFixtureFlag({
    name: fixtureName(marker.runId, entry.label),
    type: "npc",
    img: "icons/svg/mystery-man.svg",
    system: {
      abilities: {
        dex: { value: entry.dex },
        wis: { value: entry.wis },
      },
      attributes: {
        hp: { value: entry.hp, max: entry.hp },
      },
      details: {
        cr: entry.cr,
      },
    },
  }, marker));

  return Actor.createDocuments(actorData);
}

async function createFixtureTokens(scene, actors, marker) {
  const tokenData = actors.map((actor, index) => withFixtureFlag({
    name: actor.name,
    actorId: actor.id,
    actorLink: false,
    x: 100 + ((index % 6) * 110),
    y: 100 + (Math.floor(index / 6) * 110),
    width: 1,
    height: 1,
    disposition: CONST.TOKEN_DISPOSITIONS.HOSTILE,
    texture: { src: actor.img },
  }, marker));

  // Creation does not always return tokens in request order; grid position restores it.
  const tokens = await scene.createEmbeddedDocuments("Token", tokenData);
  return tokens.sort((a, b) => (a.y - b.y) || (a.x - b.x));
}

async function createFixtureCombat(scene, tokens, marker) {
  const combat = await game.combats.documentClass.create(withFixtureFlag({
    name: fixtureName(marker.runId, "Combat"),
    scene: scene.id,
    active: false,
  }, marker));

  await combat.createEmbeddedDocuments("Combatant", tokens.map((token, index) => withFixtureFlag({
    tokenId: token.id,
    actorId: token.actorId,
    sceneId: scene.id,
    hidden: false,
    sort: (index + 1) * 100,
    flags: {
      [MODULE_ID]: {
        groupId: UNGROUPED,
      },
    },
  }, marker)));

  return combat;
}

async function markFixtureGroup(combat, groupId, marker) {
  if (!combat || !groupId) return;
  await combat.setFlag(MODULE_ID, `groups.${groupId}.${FIXTURE_FLAG}`, marker);
}

async function restorePreviousCombat(previousCombatId, fixtureCombat) {
  const previousCombat = previousCombatId ? game.combats.get(previousCombatId) : null;
  if (previousCombat) {
    await previousCombat.activate();
    return;
  }

  if (fixtureCombat && game.combat?.id === fixtureCombat.id && typeof fixtureCombat.update === "function") {
    await fixtureCombat.update({ active: false });
  }
}

async function cleanupFixturesInternal({ scene = canvas?.scene ?? null, runId = null } = {}) {
  const sceneId = scene?.id ?? null;
  const beforeCounts = getWorldDocumentCounts(scene);
  const deleted = {
    chatMessages: 0,
    groupFlags: 0,
    combats: 0,
    tokens: 0,
    actors: 0,
  };
  const warnings = [];

  const messages = Array.from(game.messages ?? []).filter((message) => isFixtureDocument(message, runId, sceneId));
  for (const message of messages) {
    await message.delete();
    deleted.chatMessages += 1;
  }

  const sceneCombats = getSceneCombats(scene);
  for (const combat of sceneCombats.filter((candidate) => !isFixtureDocument(candidate, runId, sceneId))) {
    const groups = combat.getFlag(MODULE_ID, "groups") ?? {};
    const updateData = {};
    const combatantUpdates = [];

    for (const [groupId, group] of Object.entries(groups)) {
      if (!isFixtureGroup(group, runId, sceneId)) continue;
      updateData[`flags.${MODULE_ID}.groups.${groupId}`] = new foundry.data.operators.ForcedDeletion();
      deleted.groupFlags += 1;

      for (const combatant of combat.combatants.filter((candidate) => candidate.getFlag(MODULE_ID, "groupId") === groupId)) {
        if (isFixtureDocument(combatant, runId, sceneId)) {
          combatantUpdates.push({ _id: combatant.id, [`flags.${MODULE_ID}.groupId`]: new foundry.data.operators.ForcedDeletion() });
        } else {
          warnings.push(`Skipped non-fixture combatant "${combatant.name}" in fixture group "${groupId}".`);
        }
      }
    }

    if (Object.keys(updateData).length) await combat.update(updateData);
    if (combatantUpdates.length) await combat.updateEmbeddedDocuments("Combatant", combatantUpdates);
  }

  const combats = sceneCombats.filter((combat) => isFixtureDocument(combat, runId, sceneId));
  for (const combat of combats) {
    await combat.delete();
    deleted.combats += 1;
  }

  if (scene) {
    const tokenIds = Array.from(scene.tokens ?? [])
      .filter((token) => isFixtureDocument(token, runId, sceneId))
      .map((token) => token.id);
    if (tokenIds.length) {
      await scene.deleteEmbeddedDocuments("Token", tokenIds);
      deleted.tokens += tokenIds.length;
    }
  }

  const actors = Array.from(game.actors ?? []).filter((actor) => isFixtureDocument(actor, runId, sceneId));
  for (const actor of actors) {
    await actor.delete();
    deleted.actors += 1;
  }

  const afterCounts = getWorldDocumentCounts(scene);
  const remainingFixtures = getFixtureCounts(scene,runId);
  const cleanupVerified = Object.values(remainingFixtures).every(count=>count===0);

  return {
    success: cleanupVerified,
    cleanupVerified,
    runId,
    fixturePrefix: FIXTURE_PREFIX,
    beforeCounts,
    afterCounts,
    deleted,
    warnings,
    remainingFixtures,
  };
}

export function getWorldDocumentCounts(scene = canvas?.scene ?? null) {
  return {
    actors: game.actors?.size ?? 0,
    scenes: game.scenes?.size ?? 0,
    combats: game.combats?.size ?? 0,
    activeSceneTokens: scene?.tokens?.size ?? 0,
    chatMessages: game.messages?.size ?? 0,
  };
}

export function getFixtureCounts(scene = canvas?.scene ?? null, runId = null) {
  if (!scene) {
    return {
      actors: 0,
      activeSceneTokens: 0,
      activeSceneCombats: 0,
      chatMessages: 0,
      groupFlags: 0,
    };
  }

  const sceneId = scene.id;
  const sceneCombats = getSceneCombats(scene);

  return {
    actors: Array.from(game.actors ?? []).filter((actor) => isFixtureDocument(actor, runId, sceneId)).length,
    activeSceneTokens: Array.from(scene.tokens ?? []).filter((token) => isFixtureDocument(token, runId, sceneId)).length,
    activeSceneCombats: sceneCombats.filter((combat) => isFixtureDocument(combat, runId, sceneId)).length,
    // Report a surviving scoped marker even when we lack sufficient evidence to delete the message.
    chatMessages: Array.from(game.messages ?? []).filter(message => isFixtureMarker(getFixtureMarker(message), runId, sceneId)).length,
    groupFlags: sceneCombats.reduce((count, combat) => {
      const groups = combat.getFlag(MODULE_ID, "groups") ?? {};
      return count + Object.values(groups).filter((group) => isFixtureGroup(group, runId, sceneId)).length;
    }, 0),
  };
}

function getSceneCombats(scene) {
  if (!scene) return [];
  return Array.from(game.combats?.values?.() ?? []).filter((combat) => {
    const sceneId = combat.scene?.id ?? combat.sceneId ?? combat.scene;
    // Unlinked encounters belong to no scene; the marker still scopes which ones are fixtures.
    return !sceneId || sceneId === scene.id;
  });
}

function getFixtureMarker(document) {
  return document?.getFlag?.(MODULE_ID, FIXTURE_FLAG) ?? null;
}

function isFixtureDocument(document, runId = null, sceneId = null) {
  const marker = getFixtureMarker(document);
  if (!isFixtureMarker(marker, runId, sceneId)) return false;
  if (hasFixturePrefix(document)) return true;
  if (document.documentName !== "ChatMessage") return false;
  // A name resolver can replace the speaker alias and roll flavor. The speaker document
  // must independently carry this same run's marker and fixture prefix.
  const speaker = document.speaker;
  const actor = game.actors?.get(speaker?.actor);
  const token = speaker?.scene === sceneId ? game.scenes?.get(sceneId)?.tokens?.get(speaker.token) : null;
  return [actor, token].some(doc => doc && hasFixturePrefix(doc) && isFixtureMarker(getFixtureMarker(doc), marker.runId, marker.sceneId));
}

function isFixtureGroup(group, runId = null, sceneId = null) {
  const marker = group?.[FIXTURE_FLAG] ?? null;
  if (!isFixtureMarker(marker, runId, sceneId)) return false;
  return String(group?.name ?? "").startsWith(FIXTURE_PREFIX);
}

function isFixtureMarker(marker, runId = null, sceneId = null) {
  if (!marker || typeof marker !== "object") return false;
  if (runId && marker.runId !== runId) return false;
  if (sceneId && marker.sceneId !== sceneId) return false;
  return marker.worldId === (game.world?.id ?? null)
    && String(marker.fixtureName ?? "").startsWith(FIXTURE_PREFIX);
}

function hasFixturePrefix(document) {
  const name = String(document?.name ?? "");
  const content = String(document?.content ?? "");
  const flavor = String(document?.flavor ?? "");
  const alias = String(document?.speaker?.alias ?? "");

  return name.startsWith(FIXTURE_PREFIX)
    || content.includes(FIXTURE_PREFIX)
    || flavor.includes(FIXTURE_PREFIX)
    || alias.includes(FIXTURE_PREFIX);
}

function serializeError(err) {
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      details: err.details ?? null,
      stack: err.stack?.split("\n").slice(0, 6).join("\n"),
    };
  }
  return { message: String(err) };
}
