/**
 * @file morale.js
 * @description Squad Morale System - rolling, tracking, status effect application, and chat output.
 * @version Foundry V14+
 */

import {
  MODULE_ID,
  logger,
  isGM,
  MORALE_TRIGGER,
  escapeHtml,
  sanitizeColor,
  sanitizeImagePath,
  formatModifier,
  localizeEnumValue,
  TEMPLATES,
  renderModuleTemplate,
} from "./shared.js";

import { registerCommandOwner, assertMutationAuthority } from "./mutation-authority.js";
import { updateMembers, updateCombatState, setCombatFlag } from "./combat-state.js";

function isCombatantDefeated(combatant) {
  return combatant?.isDefeated ?? combatant?.defeated ?? false;
}

function getCombatantHp(combatant) {
  return combatant?.actor?.system?.attributes?.hp?.value;
}

/**
 * Discipline level enum.
 * @readonly
 * @enum {string}
 */
export const DISCIPLINE = Object.freeze({
  EXPENDABLE: "expendable",
  STANDARD: "standard",
  ELITE: "elite",
  FEARLESS: "fearless",
});

/**
 * In-memory set of groupIds that have already been auto-prompted this combat.
 * Prevents spamming the GM with repeated prompts.
 * @type {Set<string>}
 */
const _promptedGroups = new Set();

/**
 * In-memory set of groupIds that have already triggered captain death morale.
 * Prevents repeated morale checks from the same captain dying.
 * @type {Set<string>}
 */
const _captainDeathPrompted = new Set();

function moraleGateKey(combat, groupId) {
  return `${combat?.id ?? "unknown"}:${groupId}`;
}

const BUILT_IN_MORALE_STATUS_EFFECTS = new Set(["frightened", "prone"]);
const MORALE_EFFECT_FLAG = "moraleEffect";
const MORALE_EFFECT_STATUS_FLAG = "moraleEffectStatus";

function getChatGroupFields(groupMeta) {
  const groupName = groupMeta.name ?? game.i18n.localize("SCI.UnnamedGroup");
  return {
    groupName,
    groupColor: sanitizeColor(groupMeta.color, "#7b68ee"),
    groupImg: sanitizeImagePath(groupMeta.img, "icons/svg/combat.svg"),
  };
}

function getCombatantImage(combatant) {
  return sanitizeImagePath(combatant?.img || combatant?.token?.texture?.src || "", "");
}

/**
 * Wrap a user-controlled name in <strong> for safe insertion into a
 * localized HTML fragment rendered with triple-stash.
 * @param {string} name
 * @returns {string}
 */
function boldName(name) {
  return `<strong>${escapeHtml(name)}</strong>`;
}

function formatMoraleModifiers(entry) {
  return game.i18n.format("SCI.Chat.Modifiers", {
    wis: formatModifier(entry.wisSave),
    cr: formatModifier(entry.cr),
    mob: formatModifier(entry.mobConfidence),
  });
}

function formatDcBreakdown(count) {
  return game.i18n.format("SCI.Chat.DcBreakdown", { count });
}

/**
 * Static class managing morale checks for groups.
 */
export class MoraleManager {
  static effectOrigin(combatant) {
    return {
      moraleCombatUuid: combatant.parent?.uuid ?? `Combat.${combatant.parent?.id}`,
      moraleCombatantUuid: combatant.uuid ?? `Combat.${combatant.parent?.id}.Combatant.${combatant.id}`,
      moraleGroupId: combatant.getFlag(MODULE_ID, "groupId") ?? null,
    };
  }

  static matchesEffectOrigin(effect, origin) {
    return effect.getFlag(MODULE_ID, "moraleCombatUuid") === origin.moraleCombatUuid
      && effect.getFlag(MODULE_ID, "moraleCombatantUuid") === origin.moraleCombatantUuid;
  }

  /** Migrate only unambiguous marked effects; never adopt unrelated statuses. */
  static async migrateEffectOrigins() {
    assertMutationAuthority();
    const actors = new Map();
    for (const actor of game.actors ?? []) actors.set(actor.uuid, { actor, members: [] });
    for (const scene of game.scenes ?? []) {
      for (const token of scene.tokens ?? []) {
        if (token.actor && !actors.has(token.actor.uuid)) actors.set(token.actor.uuid, { actor: token.actor, members: [] });
      }
    }
    for (const combat of game.combats ?? []) {
      for (const member of combat.combatants) {
        if (!member.actor) continue;
        const entry = actors.get(member.actor.uuid) ?? { actor: member.actor, members: [] };
        entry.members.push(member);
        actors.set(member.actor.uuid, entry);
      }
    }
    const warnings = [];
    for (const { actor, members } of actors.values()) {
      for (const effect of actor.effects ?? []) {
        if (!effect.getFlag(MODULE_ID, MORALE_EFFECT_FLAG) || effect.getFlag(MODULE_ID, "moraleCombatantUuid")) continue;
        const failed = members.filter(c => c.getFlag(MODULE_ID, "moraleStatus") === "failed");
        if (failed.length === 1) {
          assertMutationAuthority();
          await effect.update(Object.fromEntries(Object.entries(this.effectOrigin(failed[0]))
            .map(([key, value]) => [`flags.${MODULE_ID}.${key}`, value])));
        } else warnings.push({ actorUuid: actor.uuid, effectId: effect.id, code: "ambiguous-morale-origin" });
      }
    }
    return warnings;
  }

  /**
   * Get living members of a group (not defeated and HP > 0 when HP exists).
   * @param {Combat} combat
   * @param {string} groupId
   * @returns {Combatant[]}
   */
  static getLivingMembers(combat, groupId) {
    return combat.combatants.filter((c) => {
      if (c.getFlag(MODULE_ID, "groupId") !== groupId) return false;
      if (isCombatantDefeated(c)) return false;
      const hp = getCombatantHp(c);
      return hp == null || hp > 0;
    });
  }

  /**
   * Get dead members of a group (defeated or HP <= 0).
   * @param {Combat} combat
   * @param {string} groupId
   * @returns {Combatant[]}
   */
  static getDeadMembers(combat, groupId) {
    return combat.combatants.filter((c) => {
      if (c.getFlag(MODULE_ID, "groupId") !== groupId) return false;
      const hp = getCombatantHp(c);
      return isCombatantDefeated(c) || (hp != null && hp <= 0);
    });
  }

  /**
   * Calculate casualty count: dead members + deleted members.
   * @param {Combat} combat
   * @param {string} groupId
   * @returns {number}
   */
  static getCasualtyCount(combat, groupId) {
    const dead = this.getDeadMembers(combat, groupId).length;
    const deletedCount = combat.getFlag(MODULE_ID, `groups.${groupId}.deletedCount`) ?? 0;
    return dead + deletedCount;
  }

  /**
   * Calculate mob confidence bonus.
   * @param {number} livingCount
   * @param {number} divisor
   * @returns {number}
   */
  static getMobConfidence(livingCount, divisor = 3) {
    return Math.floor(livingCount / divisor);
  }

  /**
   * Check if auto-prompt threshold is met for a group.
   * @param {Combat} combat
   * @param {string} groupId
   * @returns {boolean}
   */
  static shouldAutoPrompt(combat, groupId) {
    const threshold = game.settings.get(MODULE_ID, "moraleAutoPromptThreshold");
    if (threshold <= 0) return false;

    if (this.isGroupPrompted(combat, groupId)) return false;

    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const startingSize = groupMeta.startingSize;
    if (!startingSize || startingSize <= 0) return false;

    const living = this.getLivingMembers(combat, groupId);
    return living.length > 0 && living.length <= Math.floor(startingSize * (threshold / 100));
  }

  /**
   * Prepare common morale check parameters for a group.
   * @param {Combat} combat
   * @param {string} groupId
   * @returns {{ groupMeta: Object, groupName: string, discipline: string, dc: number, dieExpr: string, mobConfidence: number, mobConfidenceDivisor: number, casualtyCount: number, living: Combatant[] }}
   */
  static _prepareGroupParams(combat, groupId) {
    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const groupName = groupMeta.name ?? game.i18n.localize("SCI.UnnamedGroup");
    const discipline = groupMeta.discipline ?? DISCIPLINE.STANDARD;
    const living = this.getLivingMembers(combat, groupId);
    const casualtyCount = this.getCasualtyCount(combat, groupId);
    const mobConfidenceDivisor = groupMeta.mobConfidenceDivisor
      ?? game.settings.get(MODULE_ID, "moraleMobConfidenceDivisor");
    const mobConfidence = this.getMobConfidence(living.length, mobConfidenceDivisor);
    const dc = 10 + casualtyCount;
    const dieExpr = discipline === DISCIPLINE.EXPENDABLE ? "2d20kl"
      : discipline === DISCIPLINE.ELITE ? "2d20kh"
        : "1d20";

    return { groupMeta, groupName, discipline, dc, dieExpr, mobConfidence, mobConfidenceDivisor, casualtyCount, living };
  }

  /**
   * Roll morale for a single combatant and return the result entry.
   * @param {Combatant} combatant
   * @param {number} dc
   * @param {string} dieExpr
   * @param {number} mobConfidence
   * @returns {Promise<Object|null>}
   */
  static async _rollForCombatant(combatant, dc, dieExpr, mobConfidence) {
    const log = logger.fn("_rollForCombatant");
    const actor = combatant.actor;
    if (!actor) return null;

    const wisMod = actor.system?.abilities?.wis?.mod;
    const wisSave = typeof wisMod === "number" ? wisMod : Number(wisMod) || 0;
    const crRaw = actor.system?.details?.cr;
    const cr = Math.floor(typeof crRaw === "number" ? crRaw : Number(crRaw) || 0);
    const totalMod = wisSave + cr + mobConfidence;

    log.trace(`${combatant.name} modifiers`, { wisSave, cr, mobConfidence, totalMod });

    const safeMod = Number.isFinite(totalMod) ? totalMod : 0;
    const formula = safeMod >= 0 ? `${dieExpr} + ${safeMod}` : `${dieExpr} - ${Math.abs(safeMod)}`;
    const roll = new Roll(formula);
    assertMutationAuthority();
    await roll.evaluate();

    return {
      combatant,
      name: combatant.name,
      rollTotal: roll.total,
      rawRoll: roll.dice[0]?.total ?? roll.total - totalMod,
      wisSave,
      cr,
      mobConfidence,
      totalMod,
      passed: roll.total >= dc,
    };
  }

  /**
   * Roll morale for a group. Main entry point.
   * @param {Combat} combat
   * @param {string} groupId
   * @returns {Promise<Object|null>}
   */
  static async rollMorale(combat, groupId) {
    return this._rollGroup(combat, groupId, false);
  }

  static async checkRemaining(combat, groupId, promptId = null) {
    const group = combat.getFlag(MODULE_ID, "groups." + groupId);
    if (!group || game.settings.get(MODULE_ID, "moraleEnabled") !== true) return null;
    if (promptId && group.moralePromptId !== promptId) return null;
    return this._rollGroup(combat, groupId, true);
  }

  static async _rollGroup(combat, groupId, remaining) {
    const log = logger.fn("rollMorale");

    if (!isGM()) {
      log.warn("Non-GM attempted morale roll");
      return null;
    }

    if (!combat?.getFlag(MODULE_ID, `groups.${groupId}`)) {
      log.warn("Morale group not found", { groupId });
      return null;
    }
    const params = this._prepareGroupParams(combat, groupId);

    if (remaining) {
      params.living = params.living.filter(c => !c.getFlag(MODULE_ID, "moraleStatus"));
      if (!params.living.length) return null;
    }

    // Fearless groups are immune
    if (params.discipline === DISCIPLINE.FEARLESS) {
      log.debug(`Group "${params.groupName}" is Fearless - morale check skipped`);
      await this._sendFearlessChat(combat, groupId);
      for (const member of params.living) await this._local.clearMoraleEffect(member);
      if (params.living.length) {
        await updateMembers(combat, params.living.map((combatant) => ({
          _id: combatant.id,
          [`flags.${MODULE_ID}.moraleStatus`]: "passed",
        })));
      }
      await this._local.markGroupPrompted(combat, groupId);
      return { skipped: true, reason: "Fearless" };
    }

    if (!params.living.length) {
      ui.notifications.info(game.i18n.format("SCI.Notifications.NoLivingMembers", { name: params.groupName }));
      return null;
    }

    log.groupStart(`Morale Check for "${params.groupName}"`, {
      discipline: params.discipline,
      dc: params.dc,
      casualties: params.casualtyCount,
      living: params.living.length,
      mobConfidence: params.mobConfidence,
    });

    const results = {
      passed: [],
      failed: [],
      dc: params.dc,
      casualtyPenalty: params.casualtyCount,
      mobConfidence: params.mobConfidence,
      mobConfidenceDivisor: params.mobConfidenceDivisor,
      discipline: params.discipline,
      dieExpr: params.dieExpr,
    };

    const entries = [];
    for (const combatant of params.living) {
      const entry = await this._rollForCombatant(combatant, params.dc, params.dieExpr, params.mobConfidence);
      if (!entry) continue;
      entries.push(entry);
      (entry.passed ? results.passed : results.failed).push(entry);
    }

    if (entries.length) {
      await updateMembers(combat, entries.map((entry) => ({
        _id: entry.combatant.id,
        [`flags.${MODULE_ID}.moraleStatus`]: entry.passed ? "passed" : "failed",
      })));
    }
    for (const entry of entries) {
      await this._local.clearMoraleEffect(entry.combatant);
      if (!entry.passed) await this._local.applyMoraleEffect(entry.combatant);
      log.trace(`${entry.combatant.name}: rolled ${entry.rollTotal} vs DC ${params.dc} → ${entry.passed ? "PASS" : "FAIL"}`);
    }

    await this.sendMoraleChat(combat, groupId, results);

    // Mark as prompted so auto-prompt doesn't fire again
    await this._local.markGroupPrompted(combat, groupId);

    log.groupEnd(`${results.passed.length} passed, ${results.failed.length} failed`);
    return results;
  }

  /**
   * Roll morale for a single combatant within a group.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {string} combatantId
   * @returns {Promise<Object|null>}
   */
  static async rollMoraleSingle(combat, groupId, combatantId) {
    const log = logger.fn("rollMoraleSingle");

    if (!isGM()) {
      log.warn("Non-GM attempted single morale roll");
      return null;
    }

    const combatant = combat.combatants.get(combatantId);
    if (!combatant || combatant.getFlag(MODULE_ID, "groupId") !== groupId) {
      log.warn("Combatant is not a member of the requested morale group", { combatantId, groupId });
      return null;
    }
    if (!this.getLivingMembers(combat, groupId).some((member) => member.id === combatantId)) {
      log.warn("Cannot roll morale for a dead or defeated combatant", { combatantId, groupId });
      return null;
    }

    const params = this._prepareGroupParams(combat, groupId);

    // Fearless groups are immune
    if (params.discipline === DISCIPLINE.FEARLESS) {
      log.debug(`Group "${params.groupName}" is Fearless - morale check skipped`);
      await this._sendFearlessChat(combat, groupId);
      await this._local.clearMoraleEffect(combatant);
      assertMutationAuthority();
      await combatant.setFlag(MODULE_ID, "moraleStatus", "passed");
      await this._local.markGroupPrompted(combat, groupId);
      return { skipped: true, reason: "Fearless" };
    }

    const entry = await this._rollForCombatant(combatant, params.dc, params.dieExpr, params.mobConfidence);
    if (!entry) return null;

    // Only replace an existing effect after a successful roll evaluation.
    await this._local.clearMoraleEffect(combatant);

    if (entry.passed) {
      assertMutationAuthority();
      await combatant.setFlag(MODULE_ID, "moraleStatus", "passed");
    } else {
      assertMutationAuthority();
      await combatant.setFlag(MODULE_ID, "moraleStatus", "failed");
      await this._local.applyMoraleEffect(combatant);
    }

    log.debug(`${combatant.name}: rolled ${entry.rollTotal} vs DC ${params.dc} → ${entry.passed ? "PASS" : "FAIL"}`);

    await this.sendMoraleSingleChat(combat, groupId, entry, params);
    return entry;
  }

  /**
   * Reroll morale for broken members of a group. Passing members rally and
   * have morale effects removed; failing members remain broken.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {string|null} [combatantId=null] - If provided, only rally this combatant
   * @returns {Promise<Object|null>}
   */
  static async rallyMorale(combat, groupId, combatantId = null) {
    const log = logger.fn("rallyMorale");

    if (!isGM()) {
      log.warn("Non-GM attempted rally roll");
      return null;
    }

    const params = this._prepareGroupParams(combat, groupId);
    const livingIds = new Set(params.living.map((c) => c.id));
    const targets = combatantId
      ? [combat.combatants.get(combatantId)].filter(Boolean)
      : params.living;
    const broken = targets.filter((c) =>
      c.getFlag(MODULE_ID, "groupId") === groupId
      && livingIds.has(c.id)
      && c.getFlag(MODULE_ID, "moraleStatus") === "failed"
    );

    if (!broken.length) {
      ui.notifications.info(game.i18n.format("SCI.Notifications.NoBrokenMembers", { name: params.groupName }));
      return null;
    }

    if (params.discipline === DISCIPLINE.FEARLESS) {
      for (const combatant of broken) {
        assertMutationAuthority();
        await combatant.setFlag(MODULE_ID, "moraleStatus", "passed");
        await this._local.clearMoraleEffect(combatant);
      }
      await this.sendRallyChat(combat, groupId, {
        passed: broken.map((combatant) => ({ combatant, name: combatant.name, automatic: true })),
        failed: [],
        dc: params.dc,
        casualtyPenalty: params.casualtyCount,
        mobConfidence: params.mobConfidence,
        mobConfidenceDivisor: params.mobConfidenceDivisor,
        discipline: params.discipline,
        dieExpr: params.dieExpr,
      });
      return { skipped: true, reason: "Fearless", rallied: broken.length };
    }

    log.groupStart(`Rally Check for "${params.groupName}"`, {
      discipline: params.discipline,
      dc: params.dc,
      targets: broken.length,
      mobConfidence: params.mobConfidence,
    });

    const results = {
      passed: [],
      failed: [],
      dc: params.dc,
      casualtyPenalty: params.casualtyCount,
      mobConfidence: params.mobConfidence,
      mobConfidenceDivisor: params.mobConfidenceDivisor,
      discipline: params.discipline,
      dieExpr: params.dieExpr,
    };

    const entries = [];
    for (const combatant of broken) {
      const entry = await this._rollForCombatant(combatant, params.dc, params.dieExpr, params.mobConfidence);
      if (!entry) continue;
      entries.push(entry);
      (entry.passed ? results.passed : results.failed).push(entry);
    }

    if (entries.length) {
      await updateMembers(combat, entries.map((entry) => ({
        _id: entry.combatant.id,
        [`flags.${MODULE_ID}.moraleStatus`]: entry.passed ? "passed" : "failed",
      })));
    }
    for (const entry of entries) {
      await this._local.clearMoraleEffect(entry.combatant);
      if (!entry.passed) await this._local.applyMoraleEffect(entry.combatant);
      log.trace(`${entry.combatant.name}: rally rolled ${entry.rollTotal} vs DC ${params.dc} -> ${entry.passed ? "PASS" : "FAIL"}`);
    }

    await this.sendRallyChat(combat, groupId, results);
    log.groupEnd(`${results.passed.length} rallied, ${results.failed.length} still broken`);
    return results;
  }

  /**
   * Check and auto-roll morale for a combatant at the start of their turn.
   * Fires when either condition is met (based on the group's morale trigger setting):
   * - Casualty threshold: living members have dropped to the configured % of starting size
   * - Captain death: the group's captain is dead/defeated
   * @param {Combat} combat
   * @param {Combatant} combatant
   * @returns {Promise<void>}
   */
  static async checkAutoMorale(combat, combatant) {
    if (!isGM()) return;
    const log = logger.fn("checkAutoMorale");

    // Skip dead/defeated combatants
    const hp = getCombatantHp(combatant);
    if (isCombatantDefeated(combatant) || (hp != null && hp <= 0)) {
      log.trace(`Skipping auto-morale for "${combatant.name}" — dead or defeated`);
      return;
    }

    const groupId = combatant.getFlag(MODULE_ID, "groupId");
    if (!groupId || groupId === "ungrouped") {
      log.trace(`Skipping auto-morale for "${combatant.name}" — not in a group`);
      return;
    }

    // Already has a morale status — skip
    const existingStatus = combatant.getFlag(MODULE_ID, "moraleStatus");
    if (existingStatus) {
      log.trace(`Skipping auto-morale for "${combatant.name}" — already has status: ${existingStatus}`);
      return;
    }

    const meta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const trigger = meta.moraleTrigger ?? MORALE_TRIGGER.BOTH;

    log.debug(`Checking auto-morale for "${combatant.name}" in group "${meta.name}"`, {
      trigger,
      captainId: meta.captainId,
      startingSize: meta.startingSize,
    });

    if (trigger === MORALE_TRIGGER.MANUAL) {
      log.trace(`Skipping — trigger is MANUAL`);
      return;
    }

    let shouldRoll = false;

    // Check 1: Casualty threshold
    const thresholdEnabled = trigger === MORALE_TRIGGER.THRESHOLD || trigger === MORALE_TRIGGER.BOTH;
    if (thresholdEnabled) {
      const threshold = game.settings.get(MODULE_ID, "moraleAutoPromptThreshold");
      const startingSize = meta.startingSize;
      if (threshold > 0 && startingSize > 0) {
        const living = this.getLivingMembers(combat, groupId);
        const thresholdCount = Math.floor(startingSize * (threshold / 100));
        const thresholdMet = living.length <= thresholdCount;
        log.debug(`Threshold check: living=${living.length}, threshold=${thresholdCount} (${threshold}% of ${startingSize}), met=${thresholdMet}`);
        if (thresholdMet) shouldRoll = true;
      } else {
        log.trace(`Threshold check skipped — threshold=${threshold}, startingSize=${startingSize}`);
      }
    }

    // Check 2: Captain death
    const captainDeathEnabled = trigger === MORALE_TRIGGER.CAPTAIN_DEATH || trigger === MORALE_TRIGGER.BOTH;
    if (captainDeathEnabled) {
      const captainId = meta.captainId;
      if (captainId) {
        const captain = combat.combatants.get(captainId);
        if (captain) {
          const captainHp = getCombatantHp(captain);
          const captainDead = isCombatantDefeated(captain) || (captainHp != null && captainHp <= 0);
          log.debug(`Captain death check: captain="${captain.name}", hp=${captainHp}, defeated=${isCombatantDefeated(captain)}, dead=${captainDead}`);
          if (captainDead) {
            await this._local.handleCaptainDeath(combat, groupId, captain.name);
            return;
          }
        } else {
          // Captain combatant no longer exists (deleted) — treat as dead
          log.debug(`Captain death check: captain combatant "${captainId}" not found (deleted) — treating as dead`);
          await this._local.handleCaptainDeath(combat, groupId, game.i18n.localize("SCI.Unknown"));
          return;
        }
      } else {
        log.trace(`Captain death check skipped — no captain assigned`);
      }
    }

    if (!shouldRoll) {
      log.trace(`No morale trigger conditions met for "${combatant.name}"`);
      return;
    }

    log.debug(`Auto-morale triggered for "${combatant.name}" in group "${meta.name}"`);
    await this._local.rollMoraleSingle(combat, groupId, combatant.id);
  }

  /**
   * Apply the configured morale failure status effect to a combatant's token.
   * @param {Combatant} combatant
   */
  static async applyMoraleEffect(combatant) {
    const log = logger.fn("applyMoraleEffect");
    const statusId = game.settings.get(MODULE_ID, "moraleStatusEffect");
    const duration = game.settings.get(MODULE_ID, "moraleEffectDuration");
    const actor = combatant.actor ?? combatant.token?.actor;
    if (!actor) return;

    try {
      if (statusId === "none") {
        log.trace(`No morale effect configured for ${combatant.name}`);
        return;
      }

      if (BUILT_IN_MORALE_STATUS_EFFECTS.has(statusId) || (statusId === "fleeing" && CONFIG.statusEffects?.fleeing)) {
        await this._createMoraleStatusEffect(actor, statusId, duration, this.effectOrigin(combatant));
      } else if (statusId === "fleeing") {
        await this._createCustomMoraleEffect(actor, duration, this.effectOrigin(combatant));
      } else {
        log.warn(`Unknown morale status effect "${statusId}"`);
        return;
      }
      log.trace(`Applied ${statusId} effect to ${combatant.name}`);
    } catch (err) {
      log.error(`Failed to apply morale effect to ${combatant.name}`, err);
      throw err;
    }
  }

  /**
   * Resolve this source's existing effect on a repeat failure. A timed effect restarts and a suppressed
   * expired one reactivates by being recreated, which also gives it a fresh start.
   * @returns {Promise<boolean>} True when the existing effect stands and nothing should be created.
   */
  static async _existingMoraleEffectStands(actor, statusId, duration, origin) {
    const existing = actor.effects.find((effect) =>
      effect.getFlag(MODULE_ID, MORALE_EFFECT_FLAG)
      && this.matchesEffectOrigin(effect, origin)
      && effect.getFlag(MODULE_ID, MORALE_EFFECT_STATUS_FLAG) === statusId
    );
    if (!existing) return false;
    if (!(duration > 0) && !existing.duration?.expired) return true;
    assertMutationAuthority();
    await actor.deleteEmbeddedDocuments("ActiveEffect", [existing.id]);
    return false;
  }

  static async _createMoraleStatusEffect(actor, statusId, duration, origin) {
    if (await this._existingMoraleEffectStands(actor, statusId, duration, origin)) return;

    let effectData = null;
    const ActiveEffectCls = globalThis.getDocumentClass?.("ActiveEffect") ?? CONFIG.ActiveEffect?.documentClass;
    if (ActiveEffectCls?.fromStatusEffect) {
      const statusEffect = await ActiveEffectCls.fromStatusEffect(statusId);
      effectData = statusEffect?.toObject?.() ?? statusEffect;
    }

    if (!effectData) {
      const status = CONFIG.statusEffects?.[statusId] ?? {};
      effectData = {
        name: status.name ? game.i18n.localize(status.name) : statusId,
        img: status.img ?? "icons/svg/aura.svg",
        statuses: [statusId],
        changes: [],
      };
    }

    // dnd5e gives its condition effect a fixed id and adds that effect itself when another effect carries the
    // status. Keeping the id makes this the condition effect, so the token shows one icon, not two. An actor that
    // already has it (another source, or a squad mate sharing the actor) gets a second effect under its own id.
    // dnd5e adds its condition effect a moment after any other effect carrying the status, so the fixed id is
    // kept only while nothing on the actor carries the status yet; otherwise the condition is already represented
    // and this effect takes its own id, as it did before.
    // An actor immune to the condition does not keep a fixed-id condition effect: it is gone right after it is
    // created (seen live on Foundry 14.370 / dnd5e 6.0.6), which left no morale effect at all. Its own id keeps the
    // effect, and dnd5e still withholds the status from the immune actor.
    const canonicalId = typeof effectData._id === "string" && effectData._id ? effectData._id : null;
    const keepId = !!canonicalId && !this._actorImmuneTo(actor, statusId)
      && !this._actorHasEffect(actor, canonicalId) && !this._actorHasStatus(actor, statusId);
    if (!keepId) delete effectData._id;
    if (statusId === "fleeing") effectData.description = game.i18n.localize("SCI.Effect.FleeingDescription");
    effectData.flags = {
      ...(effectData.flags ?? {}),
      [MODULE_ID]: {
        ...(effectData.flags?.[MODULE_ID] ?? {}),
        [MORALE_EFFECT_FLAG]: true,
        [MORALE_EFFECT_STATUS_FLAG]: statusId,
        ...origin,
      },
    };
    // Replaced whole: toObject() carries duration.value null, which stops core migrating a rounds key.
    if (duration > 0) effectData.duration = { value: duration, units: "rounds" };

    assertMutationAuthority();
    try {
      await actor.createEmbeddedDocuments("ActiveEffect", [effectData], keepId ? { keepId: true } : {});
    } catch (err) {
      // dnd5e adds the condition effect a moment after another effect with that status is created, so the id can
      // be taken between the check above and the write. The condition is then on the actor already; this effect
      // takes its own id, as it would have if the check had seen it.
      if (!keepId || !/already exists/i.test(err?.message ?? "")) throw err;
      const ownId = foundry.utils.deepClone(effectData);
      delete ownId._id;
      await actor.createEmbeddedDocuments("ActiveEffect", [ownId]);
    }
  }

  /** Whether any effect on the actor carries this status; the collection may be a plain array in tests. */
  static _actorHasStatus(actor, statusId) {
    return Array.from(actor?.effects ?? []).some((effect) => {
      const statuses = effect?.statuses;
      if (!statuses) return false;
      return typeof statuses.has === "function" ? statuses.has(statusId) : Array.from(statuses).includes(statusId);
    });
  }

  /** Whether the actor is immune to this condition (dnd5e `system.traits.ci.value`, a Set; an array in tests). */
  static _actorImmuneTo(actor, statusId) {
    const value = actor?.system?.traits?.ci?.value;
    if (!value) return false;
    return typeof value.has === "function" ? value.has(statusId) : Array.from(value).includes(statusId);
  }

  /** Whether an effect with this id is on the actor; the collection may be a plain array in tests. */
  static _actorHasEffect(actor, id) {
    const effects = actor?.effects;
    if (!effects) return false;
    if (typeof effects.has === "function") return effects.has(id);
    return Array.from(effects).some((effect) => effect?.id === id || effect?._id === id);
  }

  static async _createCustomMoraleEffect(actor, duration, origin) {
    if (await this._existingMoraleEffectStands(actor, "fleeing", duration, origin)) return;

    const effectData = {
      name: game.i18n.localize("SCI.Effect.Fleeing"),
      img: "icons/svg/terror.svg",
      statuses: ["fleeing"],
      description: game.i18n.localize("SCI.Effect.FleeingDescription"),
      flags: {
        [MODULE_ID]: {
          [MORALE_EFFECT_FLAG]: true,
          [MORALE_EFFECT_STATUS_FLAG]: "fleeing",
          ...origin,
        },
      },
    };
    if (duration > 0) effectData.duration = { value: duration, units: "rounds" };
    assertMutationAuthority();
    await actor.createEmbeddedDocuments("ActiveEffect", [effectData]);
  }

  /**
   * Remove morale status effects from a combatant's token.
   * @param {Combatant} combatant
   * @returns {Promise<void>}
   */
  static async clearMoraleEffect(combatant) {
    const log = logger.fn("clearMoraleEffect");
    const actor = combatant.actor ?? combatant.token?.actor;
    if (!actor) return;

    try {
      const moraleEffects = (actor.effects ?? []).filter((effect) =>
        effect.getFlag(MODULE_ID, MORALE_EFFECT_FLAG)
        && this.matchesEffectOrigin(effect, this.effectOrigin(combatant))
      );
      if (moraleEffects.length) {
        assertMutationAuthority();
        const ids = moraleEffects.map((effect) => effect.id);
        try {
          await actor.deleteEmbeddedDocuments("ActiveEffect", ids);
        } catch (err) {
          // An encounter being torn down loses its tokens while the GM is still clearing their effects. A token
          // that is gone, or effects that are, is the end of the job, not a failure.
          const tokenGone = !!combatant.tokenId && !combatant.token;
          const effectsGone = ids.every((id) => !this._actorHasEffect(actor, id));
          if (!tokenGone && !effectsGone) throw err;
          log.debug(`Morale effects on ${combatant.name} were removed while they were being cleared`, err);
          return;
        }
      }

      log.trace(`Cleared morale effects from ${combatant.name}`);
    } catch (err) {
      log.error(`Failed to clear morale effect from ${combatant.name}`, err);
      throw err;
    }
  }

  /**
   * Clear morale flags and effects for a group or a single combatant.
   * Resets the prompted/captain-death gates so auto-triggers can fire again.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {string|null} [combatantId=null] - If provided, only clear this combatant
   * @returns {Promise<void>}
   */
  static async clearMorale(combat, groupId, combatantId = null) {
    if (!isGM()) return;
    const log = logger.fn("clearMorale");

    const requested = combatantId ? combat.combatants.get(combatantId) : null;
    if (combatantId && requested?.getFlag(MODULE_ID, "groupId") !== groupId) {
      log.warn("Refusing to clear morale for a combatant outside the requested group", { combatantId, groupId });
      return;
    }
    const targets = combatantId
      ? [requested].filter(Boolean)
      : combat.combatants.filter((c) => c.getFlag(MODULE_ID, "groupId") === groupId);

    for (const c of targets) {
      const status = c.getFlag(MODULE_ID, "moraleStatus");
      assertMutationAuthority();
      if (status) await c.unsetFlag(MODULE_ID, "moraleStatus");
      await this._local.clearMoraleEffect(c);
    }

    // Reset the prompted gates so auto-checks can fire again
    if (!combatantId) await this._local.resetPromptForGroup(combat, groupId);

    const label = combatantId ? "combatant" : "group";
    log.debug(`Cleared morale for ${label} in group "${groupId}"`);
  }

  /**
   * Record starting size for all groups when combat starts.
   * @param {Combat} combat
   */
  static async recordStartingSizes(combat) {
    if (!isGM()) return;
    const log = logger.fn("recordStartingSizes");

    const groups = combat.getFlag(MODULE_ID, "groups") ?? {};

    for (const [groupId, groupData] of Object.entries(groups)) {
      if (groupData.startingSize != null) continue;

      const members = combat.combatants.filter(
        (c) => c.getFlag(MODULE_ID, "groupId") === groupId
      );
      await setCombatFlag(combat, `groups.${groupId}.startingSize`, members.length);
      log.trace(`Recorded starting size for "${groupData.name}": ${members.length}`);
    }
  }

  /**
   * Send auto-prompt whisper to GM with a clickable [Roll Morale] button.
   * @param {Combat} combat
   * @param {string} groupId
   */
  static async sendAutoPrompt(combat, groupId) {
    const log = logger.fn("sendAutoPrompt");

    if (this.isGroupPrompted(combat, groupId)) return;

    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const { groupName, groupColor, groupImg } = getChatGroupFields(groupMeta);
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    const living = this.getLivingMembers(combat, groupId);

    if (!living.some(c => !c.getFlag(MODULE_ID, "moraleStatus"))) return;
    const promptId = foundry.utils.randomID();
    await this._local.markGroupPrompted(combat, groupId, promptId);
    const content = await renderModuleTemplate(TEMPLATES.CHAT_MORALE_PROMPT, {
      promptId,
      groupColor,
      groupImg,
      groupName,
      bodyHtml: game.i18n.format("SCI.Chat.SufferedCasualties", { name: boldName(groupName) }),
      livingCount: living.length,
      startingSize: groupMeta.startingSize ?? "?",
      combatId: combat.id,
      groupId,
    });

    assertMutationAuthority();
    await ChatMessage.create({ content, whisper: gmIds, blind: true });
    log.debug(`Auto-prompt sent for "${groupName}"`);
  }

  /**
   * Send formatted GM-only morale check results to chat.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {Object} results
   */
  static async sendMoraleChat(combat, groupId, results) {
    const log = logger.fn("sendMoraleChat");
    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const { groupName, groupColor, groupImg } = getChatGroupFields(groupMeta);
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    const buildRow = (entry, passed) => ({
      img: getCombatantImage(entry.combatant),
      name: entry.name,
      roll: entry.rollTotal,
      modifiers: formatMoraleModifiers(entry),
      passed,
      resultLabel: game.i18n.localize(passed ? "SCI.Chat.Holds" : "SCI.Chat.Breaks"),
    });

    const content = await renderModuleTemplate(TEMPLATES.CHAT_MORALE_CHECK, {
      groupColor,
      groupImg,
      title: game.i18n.format("SCI.Chat.MoraleCheckTitle", { name: groupName }),
      dc: results.dc,
      dcBreakdown: formatDcBreakdown(results.casualtyPenalty),
      disciplineLabel: localizeEnumValue("SCI.Discipline", results.discipline),
      dieExpr: results.dieExpr,
      mobConfidence: results.mobConfidence,
      casualties: results.casualtyPenalty,
      passedCount: results.passed.length,
      failedCount: results.failed.length,
      rows: [
        ...results.passed.map((e) => buildRow(e, true)),
        ...results.failed.map((e) => buildRow(e, false)),
      ],
    });

    try {
      assertMutationAuthority();
      await ChatMessage.create({ content, whisper: gmIds, blind: true });
    } catch (err) {
      log.warn("Failed to create morale chat summary", { error: err.message });
    }
  }

  /**
   * Send a condensed GM-only chat card for a single-combatant morale result.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {Object} entry - The roll result entry from _rollForCombatant
   * @param {Object} params - Group params from _prepareGroupParams
   */
  static async sendMoraleSingleChat(combat, groupId, entry, params) {
    const log = logger.fn("sendMoraleSingleChat");
    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const { groupName, groupColor } = getChatGroupFields(groupMeta);
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    const content = await renderModuleTemplate(TEMPLATES.CHAT_MORALE_SINGLE, {
      groupColor,
      groupName,
      img: getCombatantImage(entry.combatant),
      title: game.i18n.format("SCI.Chat.MoraleCheckTitle", { name: entry.name }),
      dc: params.dc,
      dcBreakdown: formatDcBreakdown(params.casualtyCount),
      modifiers: formatMoraleModifiers(entry),
      rollTotal: entry.rollTotal,
      passed: entry.passed,
      resultLabel: game.i18n.localize(entry.passed ? "SCI.Chat.Holds" : "SCI.Chat.Breaks"),
    });

    try {
      assertMutationAuthority();
      await ChatMessage.create({ content, whisper: gmIds, blind: true });
    } catch (err) {
      log.warn("Failed to create single morale chat", { error: err.message });
    }
  }

  /**
   * Send formatted GM-only rally results to chat.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {Object} results
   */
  static async sendRallyChat(combat, groupId, results) {
    const log = logger.fn("sendRallyChat");
    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const { groupName, groupColor, groupImg } = getChatGroupFields(groupMeta);
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    const buildRow = (entry, passed) => ({
      img: getCombatantImage(entry.combatant),
      name: entry.name,
      roll: entry.automatic ? game.i18n.localize("SCI.Chat.Auto") : entry.rollTotal,
      modifiers: entry.automatic
        ? game.i18n.localize("SCI.Chat.Fearless")
        : formatMoraleModifiers(entry),
      passed,
      resultLabel: game.i18n.localize(passed ? "SCI.Chat.Rallies" : "SCI.Chat.StillBroken"),
    });

    const content = await renderModuleTemplate(TEMPLATES.CHAT_RALLY, {
      groupColor,
      groupImg,
      title: game.i18n.format("SCI.Chat.RallyTitle", { name: groupName }),
      dc: results.dc,
      dcBreakdown: formatDcBreakdown(results.casualtyPenalty),
      dieExpr: results.dieExpr,
      mobConfidence: results.mobConfidence,
      casualties: results.casualtyPenalty,
      passedCount: results.passed.length,
      failedCount: results.failed.length,
      rows: [
        ...results.passed.map((e) => buildRow(e, true)),
        ...results.failed.map((e) => buildRow(e, false)),
      ],
    });

    try {
      assertMutationAuthority();
      await ChatMessage.create({ content, whisper: gmIds, blind: true });
    } catch (err) {
      log.warn("Failed to create rally chat summary", { error: err.message });
    }
  }

  /**
   * Send a simple chat message when a Fearless group is checked.
   * @param {Combat} combat
   * @param {string} groupId
   */
  static async _sendFearlessChat(combat, groupId) {
    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const { groupName, groupColor } = getChatGroupFields(groupMeta);
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    const content = await renderModuleTemplate(TEMPLATES.CHAT_FEARLESS, {
      groupColor,
      bodyHtml: game.i18n.format("SCI.Chat.FearlessSkipped", { name: boldName(groupName) }),
    });

    assertMutationAuthority();
    await ChatMessage.create({ content, whisper: gmIds, blind: true });
  }

  /**
   * Clear prompted groups tracking. Call on combat deletion.
   */
  static clearPromptedGroups(combat = null) {
    if (!combat?.id) {
      _promptedGroups.clear();
      _captainDeathPrompted.clear();
      return;
    }
    const prefix = `${combat.id}:`;
    for (const key of _promptedGroups) if (key.startsWith(prefix)) _promptedGroups.delete(key);
    for (const key of _captainDeathPrompted) if (key.startsWith(prefix)) _captainDeathPrompted.delete(key);
  }

  static isGroupPrompted(combat, groupId) {
    return _promptedGroups.has(moraleGateKey(combat, groupId))
      || combat?.getFlag(MODULE_ID, `groups.${groupId}.moralePrompted`) === true;
  }

  static async markGroupPrompted(combat, groupId, promptId = null) {
    _promptedGroups.add(moraleGateKey(combat, groupId));
    await updateCombatState(combat, {
      ["flags." + MODULE_ID + ".groups." + groupId + ".moralePrompted"]: true,
      ["flags." + MODULE_ID + ".groups." + groupId + ".moralePromptId"]: promptId,
    });
  }

  /**
   * Reset the prompted state for a specific group (e.g., after a morale roll).
   * @param {string} groupId
   */
  static async resetPromptForGroup(combat, groupId) {
    _promptedGroups.delete(moraleGateKey(combat, groupId));
    _captainDeathPrompted.delete(moraleGateKey(combat, groupId));
    if (combat?.getFlag(MODULE_ID, "groups." + groupId)) {
      await updateCombatState(combat, {
        ["flags." + MODULE_ID + ".groups." + groupId + ".moralePromptId"]: null,
        [`flags.${MODULE_ID}.groups.${groupId}.moralePrompted`]: false,
        [`flags.${MODULE_ID}.groups.${groupId}.captainDeathTriggered`]: false,
      });
    }
  }

  /**
   * Check if a captain death morale check has already been triggered for a group.
   * @param {string} groupId
   * @returns {boolean}
   */
  static hasCaptainDeathTriggered(combat, groupId) {
    return _captainDeathPrompted.has(moraleGateKey(combat, groupId))
      || combat?.getFlag(MODULE_ID, `groups.${groupId}.captainDeathTriggered`) === true;
  }

  /**
   * Mark a group as having triggered captain death morale.
   * Also marks as prompted to prevent double-firing with threshold morale.
   * @param {string} groupId
   */
  static async markCaptainDeathTriggered(combat, groupId) {
    _captainDeathPrompted.add(moraleGateKey(combat, groupId));
    _promptedGroups.add(moraleGateKey(combat, groupId));
    await updateCombatState(combat, {
      [`flags.${MODULE_ID}.groups.${groupId}.captainDeathTriggered`]: true,
      [`flags.${MODULE_ID}.groups.${groupId}.moralePrompted`]: true,
    });
  }

  /**
   * Send a captain death morale prompt to chat, then auto-roll morale.
   * @param {Combat} combat
   * @param {string} groupId
   * @param {string} captainName - Name of the fallen captain
   */
  static async handleCaptainDeath(combat, groupId, captainName) {
    const log = logger.fn("handleCaptainDeath");

    if (this.hasCaptainDeathTriggered(combat, groupId)) {
      // A replacement captain still has to leave the role. The squad has
      // already made its captain-loss check since the last morale reset.
      if (combat.getFlag(MODULE_ID, 'groups.' + groupId)?.captainId) await this._clearFallenCaptain(combat, groupId);
      return;
    }

    await this._local.markCaptainDeathTriggered(combat, groupId);
    const groupMeta = combat.getFlag(MODULE_ID, `groups.${groupId}`) ?? {};
    const { groupName, groupColor, groupImg } = getChatGroupFields(groupMeta);
    const gmIds = game.users.filter((u) => u.isGM).map((u) => u.id);

    const content = await renderModuleTemplate(TEMPLATES.CHAT_CAPTAIN_DEATH, {
      groupColor,
      groupImg,
      groupName,
      bodyHtml: game.i18n.format("SCI.Chat.CaptainFallenBody", {
        captain: boldName(captainName),
        group: boldName(groupName),
      }),
    });

    assertMutationAuthority();
    await ChatMessage.create({ content, whisper: gmIds, blind: true });
    log.debug(`Captain death morale triggered for "${groupName}" (captain: ${captainName})`);

    await this._clearFallenCaptain(combat, groupId);

    // Auto-roll morale
    await this._local.rollMorale(combat, groupId);
  }

  static async _clearFallenCaptain(combat, groupId) {
    const log = logger.fn("_clearFallenCaptain");
    try {
      const { GroupManager } = await import("./group-manager.js");
      await GroupManager._local.removeCaptain(combat, groupId);
    } catch (err) {
      log.error("Failed to clear fallen captain", err);
    }
  }
}

registerCommandOwner("morale", MoraleManager, {
  "rollMorale": "combat",
  "checkRemaining": "combat",
  "rollMoraleSingle": "combat",
  "rallyMorale": "combat",
  "checkAutoMorale": "combat",
  "applyMoraleEffect": "combatant",
  "clearMoraleEffect": "combatant",
  "clearMorale": "combat",
  "recordStartingSizes": "combat",
  "sendAutoPrompt": "combat",
  "markGroupPrompted": "combat",
  "resetPromptForGroup": "combat",
  "markCaptainDeathTriggered": "combat",
  "handleCaptainDeath": "combat"
});
