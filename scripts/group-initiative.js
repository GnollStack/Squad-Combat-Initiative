/** Squad initiative implementation: rolls, aggregates, reconciliation and the per-combat queue. Invoked with GroupManager as `this`. */
import { MODULE_ID, logger, isGM, INITIATIVE_MODE, calculateGroupInitiative, sanitizeColor, sanitizeImagePath, formatModifier, localizeEnumValue, unnamedGroup, TEMPLATES, renderModuleTemplate } from "./shared.js";
import { getRawInitiative, pickSharedInitiative, sharedRepresentative } from "./initiative-ordering.js";
import { assertMutationAuthority, enqueueCombatMutation } from "./mutation-authority.js";
import { updateCombatState, updateMembers } from "./combat-state.js";
import { initiativeInputs, UNGROUPED, INITIATIVE_UPDATE_OPTION, NATIVE_INITIATIVE_FLAG } from "./group-contracts.js";

/** Implementation of GroupManager.setBulkRollInProgress; the facade in group-manager.js carries the public contract. */
export function setBulkRollInProgress(combat, active) {
  if (!combat?.id) return;
  if (active) this._bulkRollCombats.add(combat.id);
  else this._bulkRollCombats.delete(combat.id);
  this._bulkRollInProgress = this._bulkRollCombats.size > 0;
}

/** Implementation of GroupManager.isBulkRollInProgress; the facade in group-manager.js carries the public contract. */
export function isBulkRollInProgress(combat) {
  return !!combat?.id && this._bulkRollCombats.has(combat.id);
}

/** Implementation of GroupManager._enqueueInitiativeOperation; the facade in group-manager.js carries the public contract. */
export function _enqueueInitiativeOperation(combat, operation) {
  if (!combat?.id) return Promise.resolve().then(operation);
  const key = combat.id;
  const previous = this._initiativeQueues.get(key) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(operation);
  const tracked = queued.finally(() => {
    if (this._initiativeQueues.get(key) === tracked) this._initiativeQueues.delete(key);
  });
  this._initiativeQueues.set(key, tracked);
  return tracked;
}

/** Implementation of GroupManager.rollGroupAndApplyInitiative; the facade in group-manager.js carries the public contract. */
export async function rollGroupAndApplyInitiative(combat, groupId, { mode = "normal" } = {}) {
  const log = logger.fn("rollGroupAndApplyInitiative");

  if (!isGM()) {
    log.warn("Non-GM attempted to roll group initiative");
    return;
  }

  const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
  const groupName = groupMeta.name ?? unnamedGroup();

  const members = combat.combatants.filter(
    (c) => c.getFlag(MODULE_ID, "groupId") === groupId
  );
  if (groupMeta.initiativeMode === INITIATIVE_MODE.SHARED && members.length) {
    return rollSharedSquad.call(this, combat, groupId, groupMeta, members, mode);
  }
  const toRoll = members.filter((c) => c.initiative == null);

  if (!toRoll.length) {
    if (!Number.isFinite(groupMeta.initiative) && members.every((c) => Number.isFinite(getRawInitiative(c)))) {
      return this._local.finalizeGroupInitiative(combat, groupId);
    }
    return ui.notifications.info(game.i18n.format("SCI.Notifications.AlreadyRolled", { name: groupName }));
  }

  log.groupStart(`Rolling initiative for "${groupName}"`, {
    groupId,
    mode,
    memberCount: toRoll.length,
  });

  try {
    const rolledSummary = [];
    // Use the system's own message builder and keep separate private rolls.
    // Small batches limit the burst of chat rendering on receiving clients.
    const batchSize = toRoll.length >= 12 && typeof ChatMessage.implementation?.create === "function" ? 6 : 1;
    const messages = [];
    const flush = async () => {
      if (!messages.length) return;
      assertMutationAuthority();
      await ChatMessage.implementation.create(messages.splice(0));
    };

    for (const c of toRoll) {
      const roll = this._getInitiativeRoll(c, mode);
      if (!roll) {
        log.warn(`Could not prepare initiative roll for ${c.name}`);
        continue;
      }
      assertMutationAuthority();
      await roll.evaluate();

      assertMutationAuthority();
      const message = await roll.toMessage({
        speaker: ChatMessage.getSpeaker({ actor: c.actor, token: c.token, alias: c.name }),
        flavor: game.i18n.format("SCI.Chat.InitiativeFlavor", { name: c.name }),
        flags: { "core.initiativeRoll": true },
      }, { messageMode: "gm", create: batchSize === 1 });
      if (batchSize > 1) {
        if (!message || message.id) throw new Error(game.i18n.localize("SCI.Errors.RollInterrupted"));
        messages.push(message);
        if (messages.length === batchSize) await flush();
      }

      const dexValue = c.actor?.system?.abilities?.dex?.value ?? 10;
      rolledSummary.push({
        combatant: c,
        name: c.name,
        init: roll.total,
        dex: dexValue,
      });

      // Verbose: log each roll individually
      log.trace(`Rolled for ${c.name}`, { total: roll.total, dex: dexValue });
    }

    // Normal: single summary of all rolls
    await flush();
    log.debug("Rolled initiative for group", {
      rolls: rolledSummary.map(r => `${r.name}: ${r.init} (DEX ${r.dex})`),
    });

    if (!rolledSummary.length) {
      log.groupEnd("no rolls prepared");
      return;
    }

    await this._enqueueInitiativeOperation(combat, async () => {
      if (rolledSummary.some(({combatant}) => combat.combatants.get(combatant.id) !== combatant
          || combatant.getFlag(MODULE_ID, "groupId") !== groupId || combatant.initiative != null)) {
        throw new Error(game.i18n.localize("SCI.Errors.RollInterrupted"));
      }
      await updateMembers(combat,
        rolledSummary.map(r => ({
          _id: r.combatant.id, initiative: r.init, ["flags." + MODULE_ID + ".rawInitiative"]: r.init,
        })),
        { [INITIATIVE_UPDATE_OPTION]: true }
      );

      // Combat5e performs initiative-period recovery after native tracker rolls.
      // Preserve that lifecycle for the module's actor-aware advantage rolls.
      if (typeof combat._recoverUses === "function") {
        for (const entry of rolledSummary) {
          assertMutationAuthority();
          await combat._recoverUses({ initiative: entry.combatant });
        }
      }

      // A system or another module may have declined one roll. Only a full,
      // current roster can produce a score or a summary.
      await this._reconcileGroupInitiativeNow(combat, groupId, { sendSummary: true });
    });

    log.groupEnd("success");
  } catch (err) {
    log.groupEnd("failed");
    log.errorNotify(game.i18n.format("SCI.Errors.RollGroup", { name: groupName }), err);
    throw err;
  }
}

/** Rolls once for a shared squad, or settles it from a member who has already rolled. */
async function rollSharedSquad(combat, groupId, groupMeta, members, mode) {
  const log = logger.fn("rollSharedSquad");
  const groupName = groupMeta.name ?? unnamedGroup();

  if (members.some((member) => Number.isFinite(member.initiative))) {
    if (members.every((member) => Number.isFinite(member.initiative)) && Number.isFinite(groupMeta.initiative)) {
      return ui.notifications.info(game.i18n.format("SCI.Notifications.AlreadyRolled", { name: groupName }));
    }
    return this._local.finalizeGroupInitiative(combat, groupId);
  }

  const representative = sharedRepresentative(members, groupMeta.captainId);
  const roll = this._getInitiativeRoll(representative, mode);
  if (!roll) {
    log.warn(`Could not prepare initiative roll for ${representative.name}`);
    return;
  }

  try {
    assertMutationAuthority();
    await roll.evaluate();
    assertMutationAuthority();
    await roll.toMessage({
      speaker: ChatMessage.getSpeaker({ actor: representative.actor, token: representative.token, alias: representative.name }),
      flavor: game.i18n.format("SCI.Chat.SharedInitiativeFlavor", { name: representative.name, group: groupName }),
      flags: { "core.initiativeRoll": true },
    }, { messageMode: "gm" });

    await this._enqueueInitiativeOperation(combat, async () => {
      const unrolled = members.filter((member) => !Number.isFinite(member.initiative));
      await updateMembers(combat,
        unrolled.map((member) => ({ _id: member.id, initiative: roll.total })),
        { [INITIATIVE_UPDATE_OPTION]: true }
      );
      await recoverInitiativeUses(combat, unrolled);
      await this._reconcileGroupInitiativeNow(combat, groupId, { sendSummary: true });
    });
  } catch (err) {
    log.errorNotify(game.i18n.format("SCI.Errors.RollGroup", { name: groupName }), err);
    throw err;
  }
}

/** Combat5e performs initiative-period recovery after native rolls; members given a value need it too. */
async function recoverInitiativeUses(combat, members) {
  if (typeof combat._recoverUses !== "function") return;
  for (const member of members) {
    assertMutationAuthority();
    await combat._recoverUses({ initiative: member });
  }
}

/** Gives every member of a shared squad its one value, saving native rolls the value replaces. */
async function normalizeSharedSquad(combat, groupId, members, editedCombatantId = null) {
  const group = combat.getFlag(MODULE_ID, `groups.${groupId}`);
  const value = pickSharedInitiative(members, group, editedCombatantId);
  if (value === null) {
    const saved = members.filter((member) => member.getFlag(MODULE_ID, NATIVE_INITIATIVE_FLAG) !== undefined);
    if (saved.length) {
      await updateMembers(combat, saved.map((member) => ({
        _id: member.id,
        [`flags.${MODULE_ID}.${NATIVE_INITIATIVE_FLAG}`]: new foundry.data.operators.ForcedDeletion(),
      })), { [INITIATIVE_UPDATE_OPTION]: true });
    }
    return;
  }

  const changed = members.filter((member) => member.initiative !== value);
  if (!changed.length) return;
  const unrolled = changed.filter((member) => !Number.isFinite(member.initiative));
  await updateMembers(combat, changed.map((member) => ({
    _id: member.id,
    initiative: value,
    [`flags.${MODULE_ID}.rawInitiative`]: value,
    // After an edit the replaced values are the old squad value, not rolls worth restoring.
    ...(!editedCombatantId && Number.isFinite(member.initiative)
      ? { [`flags.${MODULE_ID}.${NATIVE_INITIATIVE_FLAG}`]: member.initiative }
      : {}),
  })), { [INITIATIVE_UPDATE_OPTION]: true });
  await recoverInitiativeUses(combat, unrolled);
}

/**
 * Returns members to the native rolls saved when they joined a shared value.
 * @param {Combat} combat
 * @param {Combatant[]} members
 */
export async function restoreNativeInitiatives(combat, members) {
  const saved = members.filter((member) => Number.isFinite(member.getFlag(MODULE_ID, NATIVE_INITIATIVE_FLAG)));
  if (!saved.length) return;
  await updateMembers(combat, saved.map((member) => {
    const native = member.getFlag(MODULE_ID, NATIVE_INITIATIVE_FLAG);
    return {
      _id: member.id,
      initiative: native,
      ...(member.getFlag(MODULE_ID, "rawInitiative") !== undefined ? { [`flags.${MODULE_ID}.rawInitiative`]: native } : {}),
      [`flags.${MODULE_ID}.${NATIVE_INITIATIVE_FLAG}`]: new foundry.data.operators.ForcedDeletion(),
    };
  }), { [INITIATIVE_UPDATE_OPTION]: true });
}

/** Implementation of GroupManager.finalizeGroupInitiative; the facade in group-manager.js carries the public contract. */
export async function finalizeGroupInitiative(combat, groupId, { editedCombatantId = null } = {}) {
  if (!combat?.id || !groupId) return false;
  // Each request reads current documents when it reaches the queue. A request
  // arriving during an awaited write must not share the stale computation.
  return this._enqueueInitiativeOperation(combat, () =>
    this._reconcileGroupInitiativeNow(combat, groupId, { sendSummary: true, editedCombatantId }));
}

/** Implementation of GroupManager._getInitiativeRoll; the facade in group-manager.js carries the public contract. */
export function _getInitiativeRoll(combatant, mode = "normal") {
  const advantage = mode === "advantage";
  const disadvantage = mode === "disadvantage";
  const rollOptions = {};
  if (advantage) rollOptions.advantage = true;
  if (disadvantage) rollOptions.disadvantage = true;

  if (combatant.actor && typeof combatant.actor.getInitiativeRoll === "function") {
    return combatant.actor.getInitiativeRoll(rollOptions);
  }

  if (!advantage && !disadvantage && typeof combatant.getInitiativeRoll === "function") {
    return combatant.getInitiativeRoll();
  }

  const dieExpr = advantage ? "2d20kh"
    : disadvantage ? "2d20kl"
      : "1d20";
  const dexMod = combatant.actor?.system?.abilities?.dex?.mod ?? 0;
  const formula = dexMod >= 0 ? `${dieExpr} + ${dexMod}` : `${dieExpr} - ${Math.abs(dexMod)}`;
  return new Roll(formula);
}

/** Implementation of GroupManager._applyGroupOrder; the facade in group-manager.js carries the public contract. */
export async function _applyGroupOrder(
  combat,
  groupId,
  list,
  { sendSummary = false } = {}
) {
  if (!isGM()) return;

  const plan = planGroupOrder(this, combat, groupId, list);
  if (!plan) return;
  await saveOrders(combat, [plan]);
  if (sendSummary) await sendOrderSummary(plan);
}

/**
 * Roll All / Roll NPCs still belong to the system. Once its recovery finishes,
 * ordinary complete squads can share one member write and one combat write.
 * Leave partial, manual and Shared rosters on the original per-squad path.
 */
export function finalizeNativeGroups(manager, combat, groupIds) {
  return enqueueCombatMutation(combat, () => manager._enqueueInitiativeOperation(combat, async () => {
    const rosters = new Map(Array.from(groupIds, id => [id, []]));
    for (const member of combat.combatants) rosters.get(member.getFlag(MODULE_ID, "groupId"))?.push(member);
    const plans = [];
    for (const [id, members] of rosters) {
      const meta = combat.getFlag(MODULE_ID, `groups.${id}`);
      if (!meta || meta.initiativeMode === INITIATIVE_MODE.SHARED || meta.initiativeSource === "manual"
        || !members.length || members.some(c => !Number.isFinite(getRawInitiative(c)))) return false;
      const plan = planGroupOrder(manager, combat, id, members.map(c => manager._shapeOrderEntry(c)));
      if (plan) plans.push(plan);
    }
    if (!plans.length) return true;
    if (!await saveOrders(combat, plans, { verify: true })) return false;
    for (const plan of plans) await sendOrderSummary(plan);
    return true;
  }));
}

function planGroupOrder(manager, combat, groupId, list) {
  const meta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
  const groupName = meta.name ?? unnamedGroup();

  manager._sortOrderList(list);

  const mode = Object.values(INITIATIVE_MODE).includes(meta.initiativeMode)
    ? meta.initiativeMode
    : INITIATIVE_MODE.AVERAGE;
  let captainInit = null;
  if (mode === INITIATIVE_MODE.CAPTAIN && meta.captainId) {
    const captainEntry = list.find(r => r.combatant.id === meta.captainId);
    captainInit = captainEntry?.init ?? null;
  }
  const avgInit = calculateGroupInitiative(list.map(r => r.init), mode, captainInit);

  const memberDexMods = list.map(r => r.combatant.actor?.system?.abilities?.dex?.mod ?? 0);
  const avgDexMod = memberDexMods.length > 0
    ? (memberDexMods.reduce((a, b) => a + b, 0) / memberDexMods.length)
    : 0;

  const rawUpdates = list.filter(entry => entry.combatant.getFlag(MODULE_ID, "rawInitiative") !== entry.init);
  const inputs = initiativeInputs(combat, groupId);
  if (!rawUpdates.length && meta.initiative === avgInit && meta.initiativeTiebreaker === avgDexMod && meta.initiativeInputs === inputs && meta.initiativeSource === "computed") return;

  return {
    groupId, groupName, meta, list, mode, avgInit, avgDexMod, inputs,
    raw: rawUpdates.map(entry => ({
      _id: entry.combatant.id,
      [`flags.${MODULE_ID}.rawInitiative`]: entry.init,
    })),
    changes: {
      [`flags.${MODULE_ID}.groups.${groupId}.initiative`]: avgInit,
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeSource`]: "computed",
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeInputs`]: inputs,
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeTiebreaker`]: avgDexMod,
    },
  };
}

async function saveOrders(combat, plans, { verify = false } = {}) {
  const raw = plans.flatMap(plan => plan.raw);
  if (raw.length) {
    await updateMembers(combat, raw, { [INITIATIVE_UPDATE_OPTION]: true });
    // An external edit may arrive while the write is in flight. Discard the
    // calculation and let the caller reconcile from current rolls, never reroll.
    if (verify && plans.some(({ groupId, inputs }) => {
      const current = combat.getFlag(MODULE_ID, `groups.${groupId}`);
      return !current || current.initiativeSource === "manual" || inputs !== initiativeInputs(combat, groupId);
    })) return false;
  }
  await updateCombatState(combat, Object.assign({}, ...plans.map(plan => plan.changes)));
  return true;
}

async function sendOrderSummary({ groupName, meta, list, mode, avgInit, avgDexMod }) {
  const log = logger.fn("_applyGroupOrder");
  try {
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    // Compute summary stats
    const totalInit = list.reduce((sum, r) => sum + r.init, 0);
    const highRoll = Math.max(...list.map(r => r.init));
    const lowRoll = Math.min(...list.map(r => r.init));
    const content = await renderModuleTemplate(TEMPLATES.CHAT_INITIATIVE_SUMMARY, {
      groupColor: sanitizeColor(meta.color, "#7b68ee"),
      groupImg: sanitizeImagePath(meta.img, "icons/svg/combat.svg"),
      groupName,
      groupInit: avgInit,
      totalInit,
      highRoll,
      lowRoll,
      avgDexMod: formatModifier(Math.round(avgDexMod * 10) / 10),
      memberCount: list.length,
      modeLabel: localizeEnumValue("SCI.InitiativeModeName", mode),
      captainName: mode === INITIATIVE_MODE.CAPTAIN && meta.captainId
        ? (list.find(r => r.combatant.id === meta.captainId)?.name ?? game.i18n.localize("SCI.Unknown"))
        : null,
      rows: list.map((r) => ({
        img: sanitizeImagePath(r.combatant.img || r.combatant.token?.texture?.src || "", ""),
        name: r.name,
        init: r.init,
        dexMod: formatModifier(r.combatant.actor?.system?.abilities?.dex?.mod ?? 0),
      })),
    });

    assertMutationAuthority();
    await ChatMessage.create({
      content,
      whisper: gmIds,
      blind: true,
    });
  } catch (err) {
    log.warn("Failed to create chat summary", { error: err.message });
  }
}

/** Implementation of GroupManager._shapeOrderEntry; the facade in group-manager.js carries the public contract. */
export function _shapeOrderEntry(combatant) {
  return {
    combatant,
    name: combatant.name,
    init: getRawInitiative(combatant),
    dex: combatant.actor?.system?.abilities?.dex?.value ?? 10,
  };
}

/** Implementation of GroupManager._sortOrderList; the facade in group-manager.js carries the public contract. */
export function _sortOrderList(list) {
  list.sort((a, b) =>
    (b.init ?? -Infinity) - (a.init ?? -Infinity)
    || (b.dex ?? 0) - (a.dex ?? 0)
    || String(a.combatant?.id ?? "").localeCompare(String(b.combatant?.id ?? ""))
  );
  return list;
}

/** Implementation of GroupManager._buildNormalizedGroupUpdates; the facade in group-manager.js carries the public contract. */
export function _buildNormalizedGroupUpdates(combat, updatedGroupId = null, updatedBase = null, updatedOrder = null) {
  const allGroups = combat.getFlag(MODULE_ID, "groups") ?? {};
  const entries = [];

  for (const [gid, data] of Object.entries(allGroups)) {
    const members = combat.combatants.filter((c) => c.getFlag(MODULE_ID, "groupId") === gid);
    if (!members.length) continue;

    const base = gid === updatedGroupId ? updatedBase : data.initiative;
    if (!Number.isFinite(base)) continue;

    const order = gid === updatedGroupId && updatedOrder
      ? updatedOrder.map((entry) => ({ ...entry }))
      : members.map((combatant) => this._shapeOrderEntry(combatant));
    if (!order.length || order.some((entry) => !Number.isFinite(entry.init))) continue;

    this._sortOrderList(order);
    const avgDex = members.reduce((sum, c) => sum + (c.actor?.system?.abilities?.dex?.mod ?? 0), 0) / members.length;
    entries.push({ id: gid, initiative: base, avgDex, order });
  }

  entries.sort((a, b) => {
    if (b.initiative !== a.initiative) return b.initiative - a.initiative;
    if (b.avgDex !== a.avgDex) return b.avgDex - a.avgDex;
    return a.id.localeCompare(b.id);
  });

  // Retained for diagnostics/API compatibility. Ordering is now supplied by
  // the Combat comparator wrapper, so normalization never writes documents.
  return { updates: [], entries };
}

/** Implementation of GroupManager.setGroupInitiative; the facade in group-manager.js carries the public contract. */
export async function setGroupInitiative(combat, groupId, value) {
  const log = logger.fn("setGroupInitiative");

  if (!isGM()) {
    log.warn("Non-GM attempted to set group initiative");
    return;
  }
  if (!Number.isFinite(value)) {
    ui.notifications.warn(game.i18n.localize("SCI.Notifications.InvalidInitiative"));
    return;
  }

  await this._enqueueInitiativeOperation(combat, async () => {
    const members = combat.combatants.filter(c => c.getFlag(MODULE_ID, "groupId") === groupId);
    if (!members.length || !combat.getFlag(MODULE_ID, `groups.${groupId}`)) return;
    const avgDexMod = members.reduce((sum, c) => sum + (c.actor?.system?.abilities?.dex?.mod ?? 0), 0) / members.length;
    const shared = combat.getFlag(MODULE_ID, `groups.${groupId}.initiativeMode`) === INITIATIVE_MODE.SHARED;
    await updateMembers(combat, members.map((combatant) => {
      const raw = shared ? value : getRawInitiative(combatant) ?? value;
      return {
        _id: combatant.id,
        ...(shared || !Number.isFinite(combatant.initiative) ? { initiative: raw } : {}),
        [`flags.${MODULE_ID}.rawInitiative`]: raw,
      };
    }), { [INITIATIVE_UPDATE_OPTION]: true });
    await updateCombatState(combat, {
      [`flags.${MODULE_ID}.groups.${groupId}.initiative`]: value,
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeSource`]: "manual",
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeInputs`]: initiativeInputs(combat, groupId),
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeTiebreaker`]: avgDexMod,
    });
  });

  const groupName = combat.getFlag(MODULE_ID, `groups.${groupId}`)?.name ?? unnamedGroup();
  log.debug(`Set group initiative to ${value}`, { groupId, groupName });
}

/** Implementation of GroupManager.resetGroupInitiative; the facade in group-manager.js carries the public contract. */
export async function resetGroupInitiative(combat, groupId) {
  const log = logger.fn("resetGroupInitiative");

  if (!isGM()) {
    log.warn("Non-GM attempted to reset group initiative");
    return;
  }

  const members = combat.combatants.filter(
    (c) => c.getFlag(MODULE_ID, "groupId") === groupId
  );

  const updates = members.map((c) => ({
    _id: c.id,
    initiative: null,
    [`flags.${MODULE_ID}.rawInitiative`]: new foundry.data.operators.ForcedDeletion(),
    [`flags.${MODULE_ID}.${NATIVE_INITIATIVE_FLAG}`]: new foundry.data.operators.ForcedDeletion(),
  }));

  await this._enqueueInitiativeOperation(combat, async () => {
    await updateMembers(combat,
      updates,
      { [INITIATIVE_UPDATE_OPTION]: true }
    );
    await updateCombatState(combat, {
      [`flags.${MODULE_ID}.groups.${groupId}.initiative`]: null,
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeSource`]: "computed",
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeInputs`]: initiativeInputs(combat, groupId),
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeTiebreaker`]: null,
    });
  });

  const groupName = combat.getFlag(MODULE_ID, `groups.${groupId}`)?.name ?? unnamedGroup();
  log.debug(`Reset initiative for "${groupName}"`, { groupId });
}

/** Implementation of GroupManager.reconcileGroupInitiatives; the facade in group-manager.js carries the public contract. */
export async function reconcileGroupInitiatives(combat, groupIds) {
  const ids = [...new Set(Array.from(groupIds ?? []).filter((id) => id && id !== UNGROUPED))];
  if (!combat || !ids.length) return;
  return this._enqueueInitiativeOperation(combat, async () => {
    for (const groupId of ids) await this._reconcileGroupInitiativeNow(combat, groupId);
  });
}

/** Implementation of GroupManager._reconcileGroupInitiativeNow; the facade in group-manager.js carries the public contract. */
export async function _reconcileGroupInitiativeNow(combat, groupId, { sendSummary = false, editedCombatantId = null } = {}) {
  const meta = combat.getFlag(MODULE_ID, `groups.${groupId}`);
  if (!meta) return false;

  const members = combat.combatants.filter(
    (combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId
  );
  if (!members.length) {
    await updateCombatState(combat, {
      [`flags.${MODULE_ID}.groups.${groupId}.initiative`]: null,
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeSource`]: "computed",
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeInputs`]: initiativeInputs(combat, groupId),
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeTiebreaker`]: null,
      [`flags.${MODULE_ID}.groups.${groupId}.captainId`]: null,
    });
    return false;
  }

  if (meta.initiativeMode === INITIATIVE_MODE.SHARED) await normalizeSharedSquad(combat, groupId, members, editedCombatantId);

  if (!members.every((combatant) => Number.isFinite(getRawInitiative(combatant)))) {
    await updateCombatState(combat, {
      [`flags.${MODULE_ID}.groups.${groupId}.initiative`]: null,
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeSource`]: "computed",
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeInputs`]: initiativeInputs(combat, groupId),
      [`flags.${MODULE_ID}.groups.${groupId}.initiativeTiebreaker`]: null,
    });
    return false;
  }

  const group = combat.getFlag(MODULE_ID, `groups.${groupId}`);
  if (group?.initiativeSource === "manual" && group.initiativeInputs === initiativeInputs(combat, groupId)) return true;

  const shaped = members.map((combatant) => this._shapeOrderEntry(combatant));
  await this._applyGroupOrder(combat, groupId, shaped, { sendSummary });
  return true;
}

/** Implementation of GroupManager.skipGroupTurn; the facade in group-manager.js carries the public contract. */
export async function skipGroupTurn(combat, groupId) {
  const turns = combat.turns ?? [];
  if (!combat.round || !Number.isInteger(combat.turn) || combat.combatant?.getFlag(MODULE_ID, "groupId") !== groupId) return false;
  for (let step = 1; step <= turns.length; step += 1) {
    const turn = (combat.turn + step) % turns.length;
    const next = turns[turn];
    if (next.getFlag(MODULE_ID, "groupId") === groupId || combat.settings?.skipDefeated && (next.isDefeated ?? next.defeated)) continue;
    const round = combat.round + (turn <= combat.turn ? 1 : 0);
    const data = { round, turn };
    const options = { direction: 1, worldTime: { delta: combat.getTimeDelta(combat.round, combat.turn, round, turn) } };
    Hooks.callAll(round === combat.round ? "combatTurn" : "combatRound", combat, data, options);
    assertMutationAuthority();
    await combat.update(data, options);
    return true;
  }
  ui.notifications.info(game.i18n.localize("SCI.Notifications.SkipNoTarget"));
  return false;
}

/** Implementation of GroupManager._recalculateGroupIfReady; the facade in group-manager.js carries the public contract. */
export async function _recalculateGroupIfReady(combat, groupId, { sendSummary = false } = {}) {
  return this._enqueueInitiativeOperation(combat, () => this._reconcileGroupInitiativeNow(combat, groupId, { sendSummary }));
}

// Restore the original value in the same update as the membership change.
// Internal updates skip the hooks used for external membership changes.
export function departureFields(member, targetId) {
  const groupId = member.getFlag(MODULE_ID, "groupId");
  if (groupId === targetId || !groupId || groupId === UNGROUPED) return {};
  const saved = member.getFlag(MODULE_ID, NATIVE_INITIATIVE_FLAG);
  if (!Number.isFinite(saved) || member.parent.getFlag(MODULE_ID, 'groups.' + groupId)?.initiativeMode !== INITIATIVE_MODE.SHARED) return {};
  return {
    initiative: saved,
    ['flags.' + MODULE_ID + '.' + NATIVE_INITIATIVE_FLAG]: new foundry.data.operators.ForcedDeletion(),
    ...(targetId ? { ['flags.' + MODULE_ID + '.rawInitiative']: saved } : {}),
  };
}
