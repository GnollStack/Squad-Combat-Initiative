/**
 * @file diagnostics.js
 * @description MCP diagnostics and gated fixture automation for live Foundry validation.
 * @version Foundry V14+
 */

import {
  MODULE_ID,
  INITIATIVE_MODE,
  MORALE_TRIGGER,
  TEMPLATES,
  logger,
  calculateAverageInitiative,
  calculateGroupInitiative,
  expandStore,
  renderModuleTemplate,
  sanitizeColor,
  sanitizeImagePath,
  visibilitySyncInProgress,
} from "./shared.js";
import { normalizeAppearance } from "./card-appearance.js";
import { DEBUG_LEVELS, HIGHLIGHT_VISIBILITY, VISIBILITY_SYNC_MODE, SQUAD_CARD_DETAIL, PLAYER_MORALE_VISIBILITY } from "./settings.js";
import { GroupManager, UNGROUPED } from "./group-manager.js";
import { GROUP_CONFIG_FIELDS, normalizeGroupConfig, hasNativeGroup } from "./group-contracts.js";
import { migrationReport } from "./migrations.js";
import { DISCIPLINE } from "./morale.js";
import { compareGroupedCombatants } from "./initiative-ordering.js";
import {
  FIXTURE_FLAG,
  FIXTURE_PREFIX,
  cleanupFixtures as runFixtureCleanup,
  getFixtureCounts,
  getWorldDocumentCounts,
  runAutomation as runFixtureAutomation,
} from "./diagnostics-automation.js";

const MCP_BRIDGE_ID = "foundry-mcp-bridge";
const SOCKET_CHANNEL = `module.${MODULE_ID}`;
const SOCKET_REQUEST = "diagnostics.collect.request";
const SOCKET_RESPONSE = "diagnostics.collect.response";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_ASSET_CHECKS = 100;
export const DIAGNOSTIC_ACTION_TYPES = Object.freeze({
  getStatus: "read", validateSettings: "read", validateData: "read", validateAssets: "read", runSmokeTests: "read", collectClientDiagnostics: "read",
  refreshClient: "client-refresh", runAutomation: "fixture-mutation", cleanupFixtures: "fixture-mutation",
});

const SETTINGS_KEYS = Object.freeze([
  "gmSquadCardDetail",
  "playerMoraleVisibility",
  "autoCollapseGroups",
  "defaultGroupPinned",
  "defaultInitiativeMode",
  "encounterSquads",
  "carouselSquadCards",
  "carouselMembersShown",
  "carouselPreviewCount",
  "carouselExpandDirection",
  "carouselMemberOrder",
  "carouselCollapse",
  "carouselDefeated",
  "visibilitySyncMode",
  "groupTokenHighlight",
  "debugLevel",
  "enableMcpDiagnostics",
  "allowMutatingDiagnostics",
  "moraleEnabled",
  "moraleAutoPromptThreshold",
  "moraleStatusEffect",
  "moraleMobConfidenceDivisor",
  "moraleEffectDuration",
  "enableLogging",
  "cardAppearance",
  "groupPresets",
]);

const MODULE_ASSETS = Object.freeze([
  "module.json",
  "README.md",
  "LICENSE.txt",
  "lang/en.json",
  "scripts/main.js",
  "scripts/combat-events.js",
  "scripts/combat-state.js",
  "scripts/group-contracts.js",
  "scripts/mutation-authority.js",
  "scripts/migrations.js",
  "scripts/native-group-policy.js",
  "scripts/preset-manager.js",
  "scripts/squad-tools.js",
  "templates/dialogs/squad-tools.hbs",
  "scripts/squad-card-renderer.js",
  "styles/squad-cards.css",
  "templates/dialogs/assignment.hbs",
  "templates/dialogs/presets.hbs",
  "scripts/shared.js",
  "scripts/settings.js",
  "scripts/combat-tracker.js",
  "scripts/group-header-rendering.js",
  "scripts/group-manager.js",
  "scripts/group-initiative.js",
  "scripts/auto-group.js",
  "scripts/group-presets.js",
  "scripts/encounter-squads.js",
  "scripts/carousel-squads.js",
  "scripts/card-appearance.js",
  "templates/dialogs/card-appearance.hbs",
  "scripts/carousel-settings.js",
  "scripts/group-context-menu.js",
  "scripts/initiative-ordering.js",
  "scripts/rolling-overrides.js",
  "scripts/morale.js",
  "scripts/diagnostics.js",
  "scripts/diagnostics-automation.js",
  "styles/styles.css",
  "styles/carousel.css",
  "templates/dialogs/group-form.hbs",
  "templates/dialogs/auto-group.hbs",
  "templates/dialogs/text-prompt.hbs",
  "templates/tracker/squad-card.hbs",
  "templates/carousel/squad-card.hbs",
  "templates/dialogs/carousel-settings.hbs",
  "templates/chat/initiative-summary.hbs",
  "templates/chat/morale-check.hbs",
  "templates/chat/morale-single.hbs",
  "templates/chat/rally.hbs",
  "templates/chat/morale-prompt.hbs",
  "templates/chat/captain-death.hbs",
  "templates/chat/fearless.hbs",
]);

const BUILT_IN_ASSETS = Object.freeze([
  "icons/svg/combat.svg",
  "icons/svg/mystery-man.svg",
  "icons/svg/skull.svg",
  "icons/svg/aura.svg",
  "icons/svg/terror.svg",
]);

/** @type {Map<string, {responses: Map<string, object>, expectedUserIds: Set<string>, resolve: Function}>} */
const pendingClientCollections = new Map();

let socketListenerRegistered = false;

const CLIENT_EVIDENCE_MAX_BYTES = 16000;

/**
 * Attach diagnostics actions to the public module API.
 * @param {object} api
 * @returns {object}
 */
export function registerDiagnostics(api) {
  registerSocketListener();

  const diagnostics = Object.freeze({
    version: 1,
    socketChannel: SOCKET_CHANNEL,
    isEnabled: () => getAvailability().available,
    getAvailability,
    getMutationAvailability,
    clientEvidence,
    actions: Object.freeze({
      getStatus,
      validateSettings,
      validateData,
      validateAssets,
      runSmokeTests,
      collectClientDiagnostics,
      refreshClient,
      runAutomation,
      cleanupFixtures,
    }),
  });

  api.diagnostics = diagnostics;
  return diagnostics;
}

/**
 * Register the diagnostics socket as early as Foundry makes its socket available.
 * `registerDiagnostics` calls this again during ready as a safe fallback.
 * @returns {boolean}
 */
export function registerDiagnosticsSocket() {
  registerSocketListener();
  return socketListenerRegistered;
}

function assertDiagnosticsAvailable() {
  const availability = getAvailability();

  if (!availability.gates.activeGMUser) {
    throw new Error("Access denied: diagnostics require a GM user.");
  }

  // Debug Logging Level is reported in the gates but never denies an action (kit standard: debug logging is
  // observability only), so a world with logging off can still be validated.
  if (!availability.gates.enableMcpDiagnostics) {
    throw new Error("Diagnostics require the Enable MCP Diagnostics setting to be enabled.");
  }
}

function assertMutatingDiagnosticsAvailable(args = {}) {
  assertDiagnosticsAvailable();

  if (!getMutationAvailability().gates.allowMutatingDiagnostics) {
    throw new Error("Mutating diagnostics require the Allow Mutating MCP Diagnostics setting to be enabled.");
  }

  if (args.confirmMutation !== true) {
    throw new Error("Mutating diagnostics require confirmMutation: true.");
  }
}

function getAvailability() {
  const gates = getDiagnosticsGates();
  return {
    available: gates.activeGMUser && gates.enableMcpDiagnostics,
    gates,
  };
}

function getMutationAvailability(args = {}) {
  const availability = getAvailability();
  const allowMutatingDiagnostics = getSettingValue("allowMutatingDiagnostics") === true;
  const mutationConfirmed = args?.confirmMutation === true;
  const mutationEnabled = availability.available && allowMutatingDiagnostics;
  const gates = {
    ...availability.gates,
    allowMutatingDiagnostics,
    mutationEnabled,
    mutationConfirmed,
  };

  return {
    available: mutationEnabled && mutationConfirmed,
    ...(mutationEnabled && !mutationConfirmed ? { reason: "Missing confirmMutation: true" } : {}),
    gates,
  };
}

function getDiagnosticsGates() {
  const debugLevel = getSettingValue("debugLevel");
  return {
    activeGMUser: game.user?.isGM === true && game.user.active === true,
    debugLogging: typeof debugLevel === "string" && debugLevel !== DEBUG_LEVELS.OFF,
    enableMcpDiagnostics: getSettingValue("enableMcpDiagnostics") === true,
  };
}

function isWorldDiagnosticsEnabled() {
  return getSettingValue("enableMcpDiagnostics") === true;
}

function getAvailableActions() {
  return Object.keys(DIAGNOSTIC_ACTION_TYPES).sort();
}

function getReadOnlyActions() {
  return Object.keys(DIAGNOSTIC_ACTION_TYPES).filter(key => DIAGNOSTIC_ACTION_TYPES[key] === "read").sort();
}

function getMutatingActions() {
  return Object.keys(DIAGNOSTIC_ACTION_TYPES).filter(key => DIAGNOSTIC_ACTION_TYPES[key] === "fixture-mutation").sort();
}

function registerSocketListener() {
  if (socketListenerRegistered || !game.socket?.on) return;

  game.socket.on(SOCKET_CHANNEL, async (payload) => {
    try {
      if (!payload || payload.moduleId !== MODULE_ID) return;

      if (payload.type === SOCKET_REQUEST) {
        await handleClientDiagnosticsRequest(payload);
        return;
      }

      if (payload.type === SOCKET_RESPONSE) {
        handleClientDiagnosticsResponse(payload);
      }
    } catch (err) {
      logger.error("Diagnostics socket handler failed", err);
    }
  });

  socketListenerRegistered = true;
}

async function handleClientDiagnosticsRequest(payload) {
  if (!payload.requestId || !payload.requesterId || payload.requesterId === game.user?.id) return;
  if (!isWorldDiagnosticsEnabled()) return;

  const requester = game.users?.get?.(payload.requesterId);
  if (!requester?.isGM || requester.active === false) return;

  let snapshot;
  try {
    snapshot = createClientSnapshot({
      includeDom: payload.includeDom === true,
      requestId: payload.requestId,
    });
  } catch (err) {
    snapshot = {
      requestId: payload.requestId,
      capturedAt: new Date().toISOString(),
      user: summarizeUser(game.user),
      error: {
        name: err?.name ?? "Error",
        message: err?.message ?? String(err),
      },
    };
  }

  game.socket.emit(SOCKET_CHANNEL, {
    moduleId: MODULE_ID,
    type: SOCKET_RESPONSE,
    requestId: payload.requestId,
    requesterId: payload.requesterId,
    responderId: game.user?.id,
    snapshot,
  });
}

function handleClientDiagnosticsResponse(payload) {
  if (!payload.requestId || payload.requesterId !== game.user?.id) return;

  const pending = pendingClientCollections.get(payload.requestId);
  if (!pending || !payload.responderId || !pending.expectedUserIds.has(payload.responderId)) return;

  pending.responses.set(payload.responderId, toPlainObject(payload.snapshot));
  if (pending.responses.size >= pending.expectedUserIds.size) {
    pending.resolve();
  }
}

function toPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return JSON.parse(JSON.stringify(value));
}

function getSettingValue(key) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch (err) {
    return { error: err.message };
  }
}

function getSettingsSnapshot() {
  const settings = {};
  for (const key of SETTINGS_KEYS) {
    settings[key] = getSettingValue(key);
  }
  return settings;
}

function summarizeModule() {
  const mod = game.modules.get(MODULE_ID);
  const manifest = mod?.toObject?.() ?? {};

  return {
    id: MODULE_ID,
    title: mod?.title ?? manifest.title ?? MODULE_ID,
    active: !!mod?.active,
    version: mod?.version ?? manifest.version ?? null,
    compatibility: manifest.compatibility ?? null,
    esmodules: manifest.esmodules ?? ["scripts/main.js"],
    styles: manifest.styles ?? ["styles/styles.css"],
  };
}

function summarizeRuntime() {
  const combatTrackerPrototype = ui.combat?.constructor?.prototype;

  return {
    foundry: {
      version: game.version,
      generation: game.release?.generation ?? null,
      build: game.release?.build ?? null,
    },
    world: {
      id: game.world?.id ?? null,
      title: game.world?.title ?? null,
    },
    system: {
      id: game.system?.id ?? null,
      title: game.system?.title ?? null,
      version: game.system?.version ?? null,
    },
    user: summarizeUser(game.user),
    canvas: {
      ready: !!canvas?.ready,
      sceneId: canvas?.scene?.id ?? null,
      sceneName: canvas?.scene?.name ?? null,
      controlledTokens: canvas?.tokens?.controlled?.length ?? 0,
    },
    combatTracker: {
      available: !!ui.combat,
      renderGroupsPatched: typeof combatTrackerPrototype?.renderGroups === "function",
      hoverCombatantPatched: !!combatTrackerPrototype?.__sciCardsPatched,
      rendered: !!ui.combat?.rendered,
    },
    wrappers: {
      libWrapperActive: !!game.modules.get("lib-wrapper")?.active,
      libWrapperVersion: game.modules.get("lib-wrapper")?.version ?? null,
      registered: !!game.modules.get(MODULE_ID)?.__groupSortWrappersRegistered,
    },
    sockets: {
      channel: SOCKET_CHANNEL,
      listenerRegistered: socketListenerRegistered,
    },
  };
}

function summarizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    active: !!user.active,
    isGM: !!user.isGM,
    role: user.role ?? null,
  };
}

function summarizeCombat(combat) {
  if (!combat) return null;

  const groups = getGroupSummaries(combat);
  const groupedMemberIds = new Set(groups.flatMap((group) => group.memberIds));
  const ungroupedCount = combat.combatants.filter((combatant) => {
    const groupId = combatant.getFlag(MODULE_ID, "groupId");
    return !groupId || groupId === UNGROUPED || !groupedMemberIds.has(combatant.id);
  }).length;

  return {
    id: combat.id,
    name: combat.name ?? null,
    active: game.combat?.id === combat.id,
    round: combat.round ?? null,
    turn: combat.turn ?? null,
    combatantCount: combat.combatants.size ?? combat.combatants.length ?? 0,
    currentCombatantId: combat.combatant?.id ?? null,
    groupCount: groups.length,
    groupedCombatantCount: groupedMemberIds.size,
    ungroupedCombatantCount: ungroupedCount,
    groups,
  };
}

function getGroupSummaries(combat) {
  const groups = combat.getFlag(MODULE_ID, "groups") ?? {};

  return Object.entries(groups).map(([groupId, group]) => {
    const members = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId);
    const memberIds = members.map((combatant) => combatant.id).sort();
    const captainId = group?.captainId ?? null;

    return {
      id: groupId,
      name: String(group?.name ?? "Unnamed Group"),
      memberIds,
      memberCount: members.length,
      hidden: group?.hidden === true,
      pinned: group?.pinned === true,
      initiative: Number.isFinite(group?.initiative) ? group.initiative : null,
      initiativeMode: group?.initiativeMode ?? INITIATIVE_MODE.AVERAGE,
      captainId,
      captainValid: !captainId || memberIds.includes(captainId),
      discipline: group?.discipline ?? DISCIPLINE.STANDARD,
      moraleTrigger: group?.moraleTrigger ?? MORALE_TRIGGER.BOTH,
      startingSize: Number.isFinite(group?.startingSize) ? group.startingSize : null,
      deletedCount: Number.isFinite(group?.deletedCount) ? group.deletedCount : 0,
      morale: {
        passed: members.filter((combatant) => combatant.getFlag(MODULE_ID, "moraleStatus") === "passed").length,
        failed: members.filter((combatant) => combatant.getFlag(MODULE_ID, "moraleStatus") === "failed").length,
      },
    };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

function resolveCombats(args = {}) {
  if (args.includeAllCombats === true) {
    return Array.from(game.combats?.values?.() ?? []);
  }

  if (typeof args.combatId === "string" && args.combatId.trim()) {
    const combatId = args.combatId.trim();
    if (!ID_PATTERN.test(combatId)) throw new Error("combatId contains unsupported characters.");
    const combat = game.combats.get(combatId);
    return combat ? [combat] : [];
  }

  return game.combat ? [game.combat] : [];
}

async function getStatus(_args = {}) {
  assertDiagnosticsAvailable();

  const api = game.modules.get(MODULE_ID)?.api ?? {};
  const availability = getAvailability();
  const mutationAvailability = getMutationAvailability();

  return {
    success: true,
    module: summarizeModule(),
    diagnostics: {
      version: 1,
      available: availability.available,
      gates: availability.gates,
      gate: availability.gates,
      availableActions: getAvailableActions(),
      readOnlyActions: getReadOnlyActions(),
      mutatingActions: getMutatingActions(),
      fixturePrefix: FIXTURE_PREFIX,
      fixtureFlag: FIXTURE_FLAG,
      mutation: {
        confirmMutationRequired: true,
        available: mutationAvailability.available,
        gates: mutationAvailability.gates,
      },
      refresh: {
        moduleAction: "refreshClient",
        gatedByDiagnostics: true,
      },
    },
    runtime: summarizeRuntime(),
    settings: getSettingsSnapshot(),
    activeCombat: summarizeCombat(game.combat),
    migration: migrationReport,
    fixtures: getFixtureCounts(canvas?.scene ?? null),
    publicApiKeys: Object.keys(api).sort(),
  };
}

async function validateData(args = {}) {
  assertDiagnosticsAvailable();

  const combats = resolveCombats(args);
  const errors = [];
  const warnings = [];
  const checkedCombats = [];

  for (const combat of combats) {
    const result = validateCombatData(combat);
    checkedCombats.push(result.summary);
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  }

  return {
    success: errors.length === 0,
    checked: {
      combats: checkedCombats.length,
      groups: checkedCombats.reduce((sum, combat) => sum + combat.groupCount, 0),
      combatants: checkedCombats.reduce((sum, combat) => sum + combat.combatantCount, 0),
    },
    errors,
    warnings,
    combats: checkedCombats,
  };
}

async function validateSettings(_args = {}) {
  assertDiagnosticsAvailable();

  const settings = getSettingsSnapshot();
  const errors = [];
  const warnings = [];

  const appearance = normalizeAppearance(settings.cardAppearance);
  if (Object.keys(appearance).some(key => settings.cardAppearance?.[key] !== appearance[key])) {
    errors.push(settingIssue("cardAppearance", "invalid-appearance", "Invalid squad card style or color.", settings.cardAppearance));
  }
  validateBooleanSetting(settings, "autoCollapseGroups", errors);
  validateBooleanSetting(settings, "defaultGroupPinned", errors);
  validateBooleanSetting(settings, "encounterSquads", errors);
  validateBooleanSetting(settings, "carouselSquadCards", errors);
  validateChoiceSetting(settings, "carouselExpandDirection", ["along", "away", "cycle"], errors);
  validateChoiceSetting(settings, "carouselMemberOrder", ["turn", "current"], errors);
  validateChoiceSetting(settings, "carouselCollapse", ["all", "hostile"], errors);
  validateChoiceSetting(settings, "carouselDefeated", ["dim", "count"], errors);
  validateBooleanSetting(settings, "enableMcpDiagnostics", errors);
  validateBooleanSetting(settings, "allowMutatingDiagnostics", errors);
  validateBooleanSetting(settings, "moraleEnabled", errors);
  validateBooleanSetting(settings, "enableLogging", errors);
  validateChoiceSetting(settings, "defaultInitiativeMode", Object.values(INITIATIVE_MODE), errors);
  validateChoiceSetting(settings, "visibilitySyncMode", Object.values(VISIBILITY_SYNC_MODE), errors);
  validateChoiceSetting(settings, "groupTokenHighlight", Object.values(HIGHLIGHT_VISIBILITY), errors);
  validateChoiceSetting(settings, "debugLevel", Object.values(DEBUG_LEVELS), errors);
  validateChoiceSetting(settings, "gmSquadCardDetail", Object.values(SQUAD_CARD_DETAIL), errors);
  validateChoiceSetting(settings, "playerMoraleVisibility", Object.values(PLAYER_MORALE_VISIBILITY), errors);
  validateChoiceSetting(settings, "moraleStatusEffect", ["frightened", "prone", "fleeing", "none"], errors);
  validateNumberSetting(settings, "moraleAutoPromptThreshold", 0, 100, errors);
  validateNumberSetting(settings, "moraleMobConfidenceDivisor", 1, 10, errors);
  validateNumberSetting(settings, "moraleEffectDuration", 0, 100, errors);

  if (settings.allowMutatingDiagnostics === true) {
    warnings.push(settingIssue(
      "allowMutatingDiagnostics",
      "mutating-diagnostics-enabled",
      "Mutating MCP diagnostics are enabled; leave this disabled outside active testing.",
      settings.allowMutatingDiagnostics
    ));
  }

  return {
    success: errors.length === 0,
    checked: Object.keys(settings).length,
    errors,
    warnings,
    settings,
  };
}

function validateBooleanSetting(settings, key, errors) {
  const value = settings[key];
  if (value && typeof value === "object" && "error" in value) {
    errors.push(settingIssue(key, "setting-read-error", value.error, value));
    return;
  }
  if (typeof value !== "boolean") {
    errors.push(settingIssue(key, "invalid-boolean-setting", "Setting must be a boolean.", value));
  }
}

function validateChoiceSetting(settings, key, choices, errors) {
  const value = settings[key];
  if (value && typeof value === "object" && "error" in value) {
    errors.push(settingIssue(key, "setting-read-error", value.error, value));
    return;
  }
  if (!choices.includes(value)) {
    errors.push(settingIssue(key, "invalid-choice-setting", `Setting must be one of: ${choices.join(", ")}.`, value));
  }
}

function validateNumberSetting(settings, key, min, max, errors) {
  const value = settings[key];
  if (value && typeof value === "object" && "error" in value) {
    errors.push(settingIssue(key, "setting-read-error", value.error, value));
    return;
  }
  if (!Number.isFinite(value) || value < min || value > max) {
    errors.push(settingIssue(key, "invalid-number-setting", `Setting must be a finite number from ${min} to ${max}.`, value));
  }
}

function settingIssue(key, code, message, value) {
  return {
    key,
    code,
    message,
    value,
  };
}

function validateCombatData(combat) {
  const errors = [];
  const warnings = [];
  const groups = combat.getFlag(MODULE_ID, "groups") ?? {};
  const groupIds = new Set(Object.keys(groups));

  if (groups && (typeof groups !== "object" || Array.isArray(groups))) {
    errors.push(issue(combat, null, "invalid-groups-container", "Combat group flags must be an object."));
  }

  for (const [groupId, group] of Object.entries(groups)) {
    validateGroupData(combat, groupId, group, errors, warnings);
  }

  for (const combatant of combat.combatants) {
    const groupId = combatant.getFlag(MODULE_ID, "groupId");
    const moraleStatus = combatant.getFlag(MODULE_ID, "moraleStatus");
    const rawInitiative = combatant.getFlag(MODULE_ID, "rawInitiative");

    if (!groupId) {
      warnings.push(issue(combat, null, "combatant-missing-group-id", `Combatant "${combatant.name}" has no groupId flag.`, combatant.id));
    } else if (groupId !== UNGROUPED && !groupIds.has(groupId)) {
      errors.push(issue(combat, groupId, "combatant-references-missing-group", `Combatant "${combatant.name}" references a missing group.`, combatant.id));
    }

    if (moraleStatus && !["passed", "failed"].includes(moraleStatus)) {
      errors.push(issue(combat, groupId ?? null, "invalid-morale-status", `Combatant "${combatant.name}" has invalid moraleStatus "${moraleStatus}".`, combatant.id));
    }

    const nativeInitiative = combatant.getFlag(MODULE_ID, "nativeInitiative");
    if (nativeInitiative !== undefined && !Number.isFinite(nativeInitiative)) {
      errors.push(issue(combat, groupId ?? null, "invalid-native-initiative", `Combatant "${combatant.name}" has a non-finite saved native initiative.`, combatant.id));
    }

    if (rawInitiative !== undefined && rawInitiative !== null && !Number.isFinite(rawInitiative)) {
      errors.push(issue(combat, groupId ?? null, "invalid-raw-initiative", `Combatant "${combatant.name}" has a non-finite raw initiative flag.`, combatant.id));
    } else if (Number.isFinite(rawInitiative) && Number.isFinite(combatant.initiative)
      && rawInitiative !== combatant.initiative) {
      warnings.push(issue(combat, groupId ?? null, "raw-initiative-mismatch", `Combatant "${combatant.name}" raw initiative differs from its native initiative.`, combatant.id));
    }

    validateMoraleEffects(combat, combatant, errors, warnings);
  }

  for (const groupId of groupIds) {
    if (combat.getFlag(MODULE_ID, `groups.${groupId}.initiativeMode`) !== INITIATIVE_MODE.SHARED) continue;
    const values = new Set(combat.combatants
      .filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId && Number.isFinite(combatant.initiative))
      .map((combatant) => combatant.initiative));
    if (values.size > 1) warnings.push(issue(combat, groupId, "shared-squad-values-differ", "A shared squad's members hold different initiative values."));
  }

  const skipFinalize = combat.getFlag(MODULE_ID, "skipFinalize") ?? {};
  if (skipFinalize && Object.keys(skipFinalize).length) {
    warnings.push(issue(combat, null, "skip-finalize-leftover", "Combat has non-empty skipFinalize flags; this should be temporary."));
  }

  return {
    summary: summarizeCombat(combat),
    errors,
    warnings,
  };
}

function validateGroupData(combat, groupId, group, errors, warnings) {
  try { normalizeGroupConfig(Object.fromEntries(Object.entries(group ?? {}).filter(([key]) => key in GROUP_CONFIG_FIELDS))); }
  catch (error) { errors.push(issue(combat, groupId, "invalid-group-configuration", error.message)); }
  for (const member of combat.combatants) {
    if (member.getFlag(MODULE_ID, "groupId") === groupId && hasNativeGroup(member)) warnings.push(issue(combat, groupId, "native-squad-conflict", "Unexpected active native grouping: the SCI-only preparation policy did not run.", member.id));
  }
  const members = combat.combatants.filter((combatant) => combatant.getFlag(MODULE_ID, "groupId") === groupId);

  if (!ID_PATTERN.test(groupId)) {
    errors.push(issue(combat, groupId, "invalid-group-id", "Group id contains unsupported characters."));
  }

  if (!group || typeof group !== "object" || Array.isArray(group)) {
    errors.push(issue(combat, groupId, "invalid-group-data", "Group metadata must be an object."));
    return;
  }

  if (typeof group.name !== "string" || !group.name.trim()) {
    errors.push(issue(combat, groupId, "invalid-group-name", "Group name must be a non-empty string."));
  }

  if (group.color !== undefined && sanitizeColor(group.color, null) === null) {
    warnings.push(issue(combat, groupId, "invalid-group-color", "Group color is not a valid hex color."));
  }

  if (group.img !== undefined && sanitizeImagePath(group.img, null) === null) {
    warnings.push(issue(combat, groupId, "invalid-group-image", "Group image path is empty or unsafe."));
  }

  if (group.initiative !== null && group.initiative !== undefined && !Number.isFinite(group.initiative)) {
    errors.push(issue(combat, groupId, "invalid-group-initiative", "Group initiative must be a finite number or null."));
  }

  if (group.initiativeTiebreaker !== null && group.initiativeTiebreaker !== undefined
    && !Number.isFinite(group.initiativeTiebreaker)) {
    errors.push(issue(combat, groupId, "invalid-initiative-tiebreaker", "Group initiative tiebreaker must be a finite number or null."));
  }

  for (const key of ["hidden", "pinned", "moralePrompted", "captainDeathTriggered"]) {
    if (group[key] !== undefined && typeof group[key] !== "boolean") {
      errors.push(issue(combat, groupId, `invalid-${key}`, `${key} must be a boolean when present.`));
    }
  }

  if (group.mobConfidenceDivisor != null
    && (!Number.isFinite(group.mobConfidenceDivisor) || group.mobConfidenceDivisor <= 0)) {
    errors.push(issue(combat, groupId, "invalid-mob-confidence-divisor", "mobConfidenceDivisor must be a positive finite number."));
  }

  if (group.initiativeMode !== undefined && !Object.values(INITIATIVE_MODE).includes(group.initiativeMode)) {
    errors.push(issue(combat, groupId, "invalid-initiative-mode", `Unknown initiative mode "${group.initiativeMode}".`));
  }

  if (group.moraleTrigger !== undefined && !Object.values(MORALE_TRIGGER).includes(group.moraleTrigger)) {
    errors.push(issue(combat, groupId, "invalid-morale-trigger", `Unknown morale trigger "${group.moraleTrigger}".`));
  }

  if (group.discipline !== undefined && !Object.values(DISCIPLINE).includes(group.discipline)) {
    errors.push(issue(combat, groupId, "invalid-discipline", `Unknown discipline "${group.discipline}".`));
  }

  if (group.deletedCount !== undefined && (!Number.isFinite(group.deletedCount) || group.deletedCount < 0)) {
    errors.push(issue(combat, groupId, "invalid-deleted-count", "deletedCount must be a non-negative number."));
  }

  if (group.startingSize !== null && group.startingSize !== undefined && (!Number.isFinite(group.startingSize) || group.startingSize < 0)) {
    errors.push(issue(combat, groupId, "invalid-starting-size", "startingSize must be null or a non-negative number."));
  }

  if (group.captainId && !members.some((combatant) => combatant.id === group.captainId)) {
    warnings.push(issue(combat, groupId, "captain-not-in-group", "Captain id does not match a current group member."));
  }

  if (group.initiativeMode === INITIATIVE_MODE.CAPTAIN && !group.captainId) {
    warnings.push(issue(combat, groupId, "captain-mode-without-captain", "Captain initiative mode is active without a captain."));
  }

  if (Number.isFinite(group.initiative)) {
    if (!members.length || members.some((combatant) => !Number.isFinite(combatant.initiative))) {
      errors.push(issue(combat, groupId, "finalized-group-has-unrolled-members", "Finalized group initiative requires every current member to have a native initiative."));
    }
    for (const combatant of members) {
      if (!Number.isFinite(combatant.getFlag(MODULE_ID, "rawInitiative"))) {
        warnings.push(issue(combat, groupId, "missing-raw-initiative", `Combatant "${combatant.name}" is missing preserved raw initiative state.`, combatant.id));
      }
    }
  }
}

function validateMoraleEffects(combat, combatant, errors, warnings = []) {
  const effects = combatant.token?.actor?.effects ?? combatant.actor?.effects ?? [];
  for (const effect of effects) {
    const marker = effect.getFlag?.(MODULE_ID, "moraleEffect");
    if (!marker) {
      // Legacy builds created the custom Fleeing effect without module flags.
      // Those effects are invisible to morale cleanup and need one-time manual removal.
      const statuses = effect.statuses instanceof Set ? effect.statuses : new Set(effect.statuses ?? []);
      if (statuses.has("fleeing") && effect.name === "Fleeing") {
        warnings.push(issue(combat, combatant.getFlag(MODULE_ID, "groupId") ?? null, "legacy-unflagged-morale-effect", `"${combatant.name}" has an unflagged legacy Fleeing effect that morale cleanup will not remove; delete it manually or re-roll morale after clearing it.`, combatant.id));
      }
      continue;
    }

    if (!effect.getFlag(MODULE_ID, "moraleCombatUuid") || !effect.getFlag(MODULE_ID, "moraleCombatantUuid")) warnings.push(issue(combat, combatant.getFlag(MODULE_ID, "groupId"), "ambiguous-morale-origin", "Legacy effect has no unambiguous encounter source; it was preserved.", combatant.id));
    const status = effect.getFlag?.(MODULE_ID, "moraleEffectStatus");
    if (!["frightened", "prone", "fleeing"].includes(status)) {
      errors.push(issue(combat, combatant.getFlag(MODULE_ID, "groupId") ?? null, "invalid-morale-effect-status", `Module-owned morale effect on "${combatant.name}" has invalid status "${status}".`, combatant.id));
    }
  }
}

function issue(combat, groupId, code, message, combatantId = null) {
  return {
    combatId: combat.id,
    combatName: combat.name ?? null,
    groupId,
    combatantId,
    code,
    message,
  };
}

async function validateAssets(args = {}) {
  assertDiagnosticsAvailable();

  const candidates = collectAssetCandidates(args);
  const checked = [];
  const skipped = [];

  for (const candidate of candidates.slice(0, MAX_ASSET_CHECKS)) {
    const normalized = normalizeAssetCandidate(candidate);
    if (normalized.skip) {
      skipped.push({ ...candidate, reason: normalized.reason });
      continue;
    }

    checked.push(await fetchAsset(normalized.url, candidate));
  }

  const failures = checked.filter((asset) => !asset.ok);

  return {
    success: failures.length === 0,
    checked: checked.length,
    skipped: skipped.length,
    truncated: Math.max(0, candidates.length - MAX_ASSET_CHECKS),
    failures,
    assets: checked,
    skippedAssets: skipped,
  };
}

function collectAssetCandidates(args) {
  const candidates = [];
  for (const path of MODULE_ASSETS) {
    candidates.push({ kind: "module", path, moduleRelative: true });
  }
  for (const path of BUILT_IN_ASSETS) {
    candidates.push({ kind: "foundry", path, moduleRelative: false });
  }

  const combats = resolveCombats(args);
  for (const combat of combats) {
    const groups = combat.getFlag(MODULE_ID, "groups") ?? {};
    for (const [groupId, group] of Object.entries(groups)) {
      if (group?.img) {
        candidates.push({ kind: "group-image", path: group.img, groupId, combatId: combat.id, moduleRelative: false });
      }
    }
  }

  const seen = new Set();
  return candidates.filter((candidate) => {
    const key = `${candidate.kind}:${candidate.path}:${candidate.groupId ?? ""}:${candidate.combatId ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeAssetCandidate(candidate) {
  const raw = String(candidate.path ?? "").trim();
  if (!raw) return { skip: true, reason: "empty path" };
  if (/^(?:javascript|vbscript|data):/i.test(raw)) return { skip: true, reason: "unsafe or inline URL" };
  if (/^https?:\/\//i.test(raw)) return { skip: true, reason: "external URL" };

  const path = raw.replace(/^\/+/, "");
  const url = candidate.moduleRelative ? `modules/${MODULE_ID}/${path}` : path;
  return { skip: false, url };
}

async function fetchAsset(url, candidate) {
  if (typeof fetch !== "function") {
    return { ...candidate, url, ok: false, status: null, error: "fetch is not available" };
  }

  try {
    const response = await fetch(url, { cache: "no-store" });
    return {
      ...candidate,
      url,
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
    };
  } catch (err) {
    return {
      ...candidate,
      url,
      ok: false,
      status: null,
      error: err.message,
    };
  }
}

export function summarizeSmokeChecks(tests) {
  const executed = tests.filter(test => !test.details?.skipped);
  const failed = executed.filter(test => test.pass !== true).length;
  return { success: failed === 0, passed: executed.length - failed, failed, skipped: tests.length - executed.length };
}

// Only an admitted, explicitly identified smoke request emits a completion.
// The identifier is local to the invocation, including when actions overlap.
async function correlatedSmoke(runId, execute) {
  if (runId === undefined) return execute();
  if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(runId)) {
    return { action: "runSmokeTests", success: false, status: "fail", errors: ["Invalid smoke run ID."] };
  }
  let reply;
  try {
    reply = await execute();
  } catch (error) {
    reply = { action: "runSmokeTests", success: false, status: "fail", errors: [error?.message ?? String(error)] };
  }
  const outcome = !reply.success ? "failed" : reply.status === "inconclusive" ? "inconclusive" : "passed";
  console.info(MODULE_ID + " | runSmokeTests | " + runId + " | " + outcome);
  return { ...reply, runId };
}

async function runSmokeTests(args = {}) {
  assertDiagnosticsAvailable();
  return correlatedSmoke(args.runId, () => runSmokeChecks(args));
}

async function runSmokeChecks(args) {
  const beforeCounts = getWorldDocumentCounts(canvas?.scene ?? null);
  const beforeState = getReadOnlyStateSignature();
  const tests = [];
  const addTest = (name, fn) => {
    try {
      const details = fn();
      const pass = details === true || details?.pass === true;
      tests.push({ name, pass, details: details === true ? null : details });
    } catch (err) {
      tests.push({ name, pass: false, error: err.message });
    }
  };

  addTest("average initiative math", () => ({
    pass: calculateAverageInitiative([10, 11, 12]) === 11 && calculateAverageInitiative([]) === null,
  }));

  addTest("initiative modes", () => ({
    pass:
      calculateGroupInitiative([5, 12, 9], INITIATIVE_MODE.HIGHEST) === 12
      && calculateGroupInitiative([5, 12, 9], INITIATIVE_MODE.LOWEST) === 5
      && calculateGroupInitiative([5, 12, 9], INITIATIVE_MODE.MEDIAN) === 9
      && calculateGroupInitiative([5, 12, 9, 20], INITIATIVE_MODE.MEDIAN) === 11
      && calculateGroupInitiative([5, 12, 9], INITIATIVE_MODE.CAPTAIN, 7) === 7
      && calculateGroupInitiative([5, 12, 9], INITIATIVE_MODE.CAPTAIN, null) === 9
      && calculateGroupInitiative([12, 12, 12], INITIATIVE_MODE.SHARED) === 12,
  }));

  addTest("Fleeing is registered as a dnd5e condition", () => ({
    pass: !!CONFIG.DND5E?.conditionTypes?.fleeing && !!CONFIG.statusEffects?.fleeing,
  }));

  addTest("Carousel wrappers match Carousel's availability", () => {
    const active = !!game.modules.get("combat-tracker-dock")?.active;
    const registered = game.modules.get(MODULE_ID)?.__carouselSquadsRegistered === true;
    return { pass: registered === active, active, registered };
  });

  addTest("Encounter placement wrapper registered", () => ({
    pass: game.modules.get(MODULE_ID)?.__encounterSquadsRegistered === true,
  }));

  addTest("sanitizers reject unsafe values", () => ({
    pass:
      sanitizeColor("#abcdef", "#000000") === "#abcdef"
      && sanitizeColor("not-a-color", "#000000") === "#000000"
      && sanitizeImagePath("javascript:alert(1)", "icons/svg/combat.svg") === "icons/svg/combat.svg",
  }));

  addTest("required libWrapper is active", () => ({
    pass: !!game.modules.get("lib-wrapper")?.active,
    active: !!game.modules.get("lib-wrapper")?.active,
    version: game.modules.get("lib-wrapper")?.version ?? null,
  }));

  addTest("combat tracker patch is present", () => ({
    pass: typeof ui.combat?.constructor?.prototype?.renderGroups === "function",
  }));

  addTest("roll wrappers registered", () => ({
    pass: !!game.modules.get(MODULE_ID)?.__groupSortWrappersRegistered,
  }));

  addTest("group sort helper is deterministic", () => {
    const mock = [
      { init: 12, dex: 10, combatant: { id: "b" } },
      { init: 12, dex: 14, combatant: { id: "a" } },
      { init: 9, dex: 18, combatant: { id: "c" } },
    ];
    GroupManager._sortOrderList(mock);
    return { pass: mock.map((entry) => entry.combatant.id).join(",") === "a,b,c" };
  });

  addTest("large tied groups remain contiguous without initiative projection", () => {
    const groups = {
      a: { initiative: 10, initiativeTiebreaker: 2 },
      b: { initiative: 10, initiativeTiebreaker: 1 },
    };
    const combat = {
      getFlag: (_moduleId, path) => groups[path.split(".")[1]],
    };
    const combatants = [];
    for (let i = 0; i < 12; i += 1) {
      for (const groupId of ["a", "b"]) {
        combatants.push({
          id: `${groupId}-${i}`,
          initiative: 20 - i,
          parent: combat,
          getFlag: (_moduleId, key) => key === "groupId" ? groupId : undefined,
        });
      }
    }
    combatants.sort((a, b) => compareGroupedCombatants(a, b, {
      moduleId: MODULE_ID,
      fallbackCompare: (left, right) => (right.initiative - left.initiative) || left.id.localeCompare(right.id),
    }));
    const ids = combatants.map((combatant) => combatant.getFlag(MODULE_ID, "groupId"));
    return { pass: ids.slice(0, 12).every((id) => id === "a") && ids.slice(12).every((id) => id === "b") };
  });

  addTest("localization keys resolve", () => {
    const capitalize = (value) => `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
    const sampleKeys = [
      "SCI.UnnamedGroup",
      "SCI.Tracker.AddGroup",
      "SCI.Dialog.CreateTitle",
      "SCI.Chat.MoraleCheckTitle",
      "SCI.Notifications.LibWrapperMissing",
      "SCI.Settings.MoraleEnabled.Name",
    ];
    const enumKeys = [
      ...Object.values(INITIATIVE_MODE).flatMap((mode) => [
        `SCI.InitiativeMode.${capitalize(mode)}`,
        `SCI.InitiativeModeName.${capitalize(mode)}`,
        `SCI.InitiativeModeLong.${capitalize(mode)}`,
      ]),
      ...Object.values(MORALE_TRIGGER).map((trigger) => `SCI.MoraleTrigger.${capitalize(trigger)}`),
      ...Object.values(DISCIPLINE).map((discipline) => `SCI.Discipline.${capitalize(discipline)}`),
    ];
    const missing = [...sampleKeys, ...enumKeys].filter((key) => !game.i18n.has(key));
    return { pass: missing.length === 0, missing };
  });

  addTest("templates registered in manifest list", () => {
    const templatePaths = Object.values(TEMPLATES);
    const missing = templatePaths.filter((path) => !MODULE_ASSETS.includes(path.replace(`modules/${MODULE_ID}/`, "")));
    return { pass: missing.length === 0, missing, total: templatePaths.length };
  });

  try {
    const response = await fetch(`modules/${MODULE_ID}/module.json`, { cache: "no-store" });
    if (!response.ok) throw new Error(`Manifest fetch returned HTTP ${response.status}`);
    const source = await response.json();
    const loaded = game.modules.get(MODULE_ID);
    const candidate = new loaded.constructor(source, { strict: true });
    tests.push({
      name: "on-disk manifest passes the live Foundry module schema",
      pass: candidate.id === MODULE_ID && candidate.socket === true,
      details: {
        version: candidate.version,
        compatibility: candidate.compatibility,
        socket: candidate.socket,
        loadedVersion: loaded.version,
        serverRestartRequired: loaded.version !== candidate.version
          || loaded.compatibility.verified !== candidate.compatibility.verified
          || loaded.socket !== candidate.socket,
      },
    });
  } catch (err) {
    tests.push({ name: "on-disk manifest passes the live Foundry module schema", pass: false, error: err.message });
  }

  {
    let renderedTemplateOk = false;
    let renderError = null;
    try {
      const probe = `sci-smoke-${foundry.utils.randomID()}`;
      const html = await renderModuleTemplate(TEMPLATES.TEXT_PROMPT, { message: probe, default: "" });
      renderedTemplateOk = typeof html === "string" && html.includes(probe);
    } catch (err) {
      renderError = err.message;
    }
    tests.push({
      name: "handlebars template renders",
      pass: renderedTemplateOk,
      details: renderError ? { error: renderError } : null,
    });
  }

  const settingsValidation = await validateSettings();
  tests.push({
    name: "settings validation has no errors",
    pass: settingsValidation.errors.length === 0,
    details: {
      errors: settingsValidation.errors.length,
      warnings: settingsValidation.warnings.length,
    },
  });

  if (game.combat) {
    const validation = await validateData(args);
    tests.push({
      name: "active combat data validation has no errors",
      pass: validation.errors.length === 0,
      details: {
        errors: validation.errors.length,
        warnings: validation.warnings.length,
      },
    });
  } else {
    tests.push({
      name: "active combat data validation has no errors",
      pass: null,
      details: { skipped: true, reason: "No active combat." },
    });
  }

  const afterCounts = getWorldDocumentCounts(canvas?.scene ?? null);
  const afterState = getReadOnlyStateSignature();
  const worldDocumentCountsStable = JSON.stringify(beforeCounts) === JSON.stringify(afterCounts);
  const selectedStateStable = beforeState === afterState;
  tests.push({
    name: "read-only smoke tests did not change world document counts",
    pass: worldDocumentCountsStable,
    details: { beforeCounts, afterCounts },
  });
  tests.push({
    name: "read-only smoke tests did not change settings or combat state",
    pass: selectedStateStable,
    details: { stable: selectedStateStable },
  });

  return {
    ...summarizeSmokeChecks(tests),
    beforeCounts,
    afterCounts,
    worldDocumentCountsStable,
    selectedStateStable,
    tests,
  };
}

function getReadOnlyStateSignature() {
  const settings = Object.fromEntries(SETTINGS_KEYS.map((key) => [key, getSettingValue(key)]));
  const combats = Array.from(game.combats ?? []).map((combat) => ({
    id: combat.id,
    round: combat.round,
    turn: combat.turn,
    groups: combat.getFlag(MODULE_ID, "groups") ?? {},
    combatants: Array.from(combat.combatants ?? []).map((combatant) => ({
      id: combatant.id,
      initiative: combatant.initiative,
      hidden: combatant.hidden,
      groupId: combatant.getFlag(MODULE_ID, "groupId") ?? null,
      rawInitiative: combatant.getFlag(MODULE_ID, "rawInitiative") ?? null,
      moraleStatus: combatant.getFlag(MODULE_ID, "moraleStatus") ?? null,
    })),
  }));
  return JSON.stringify({ settings, combats });
}

async function collectClientDiagnostics(args = {}) {
  assertDiagnosticsAvailable();

  const expectedNonGMClients = normalizeCount(args.expectedNonGMClients, 0);
  const timeoutMs = Math.max(250, Math.min(normalizeCount(args.timeoutMs, 1500), 5000));
  const includeDom = args.includeDom === true;
  const activeNonGMUsers = game.users.filter((user) => user.active && !user.isGM);
  const activePeers = game.users.filter(user => user.active && user.id !== game.user.id);
  const activeGMs = game.users.filter(user => user.active && user.isGM);

  const gmSnapshot = createClientSnapshot({ includeDom, requestId: null });

  if (activeNonGMUsers.length < expectedNonGMClients) {
    return {
      success: false,
      status: "failed",
      reason: "insufficient-active-non-gm-clients",
      expectedNonGMClients,
      activeNonGMClients: activeNonGMUsers.map(summarizeUser),
      gmSnapshot,
      assertions: [{
        name: "expected non-GM clients active",
        status: "failed",
        details: `Expected ${expectedNonGMClients}, found ${activeNonGMUsers.length}.`,
      }],
    };
  }

  if (!activePeers.length) {
    return {
      success: true,
      status: "inconclusive",
      reason: "no-active-non-gm-clients",
      expectedNonGMClients,
      activeNonGMClients: [],
      gmSnapshot,
      clientSnapshots: [],
      assertions: [{
        name: "client comparison",
        status: "inconclusive",
        details: "No active non-GM clients were available to compare.",
      }],
    };
  }

  const requestId = foundry.utils.randomID();
  const expectedUserIds = new Set(activePeers.map((user) => user.id));
  const responses = new Map();

  let timer;
  try { await new Promise((resolve) => {
    timer = window.setTimeout(resolve, timeoutMs);
    pendingClientCollections.set(requestId, { responses, expectedUserIds, resolve });
    game.socket.emit(SOCKET_CHANNEL, {
      moduleId: MODULE_ID,
      type: SOCKET_REQUEST,
      requestId,
      requesterId: game.user.id,
      includeDom,
    });
  }); } finally {
    window.clearTimeout(timer);
    pendingClientCollections.delete(requestId);
  }

  const clientSnapshots = Array.from(responses.values());
  const respondedIds = new Set(clientSnapshots.map((snapshot) => snapshot.user?.id).filter(Boolean));
  const missingClients = activePeers
    .filter((user) => !respondedIds.has(user.id))
    .map(summarizeUser);

  const assertions = compareClientSnapshots(gmSnapshot, clientSnapshots);
  const expectedGMClients = normalizeCount(args.expectedGMClients, 1);
  if (activeGMs.length < expectedGMClients) assertions.push({ name: "expected GM-capable clients active", status: "inconclusive", details: { expected: expectedGMClients, actual: activeGMs.length } });
  if (missingClients.length) {
    assertions.push({
      name: "all active non-GM clients responded",
      status: "inconclusive",
      details: `${missingClients.length} active non-GM client(s) did not respond before timeout.`,
    });
  }

  const failed = assertions.some((assertion) => assertion.status === "failed");
  const inconclusive = assertions.some((assertion) => assertion.status === "inconclusive");

  return {
    success: !failed && !missingClients.length,
    status: failed ? "failed" : inconclusive || missingClients.length ? "inconclusive" : "passed",
    expectedNonGMClients,
    activeNonGMClients: activeNonGMUsers.map(summarizeUser),
    missingClients,
    gmSnapshot,
    clientSnapshots,
    assertions,
  };
}

async function refreshClient(args = {}) {
  assertDiagnosticsAvailable();

  const delayMs = Math.max(0, Math.min(Number(args.delayMs) || 250, 5000));
  // Foundry's own broadcast, the one its settings window uses, so changed code reaches every other client too.
  if (args.allClients === true) {
    assertMutatingDiagnosticsAvailable(args);
    game.socket.emit("reload");
  }
  window.setTimeout(() => window.location.reload(), delayMs);
  return { success: true, initiated: true, delayMs, allClients: args.allClients === true };
}

async function runAutomation(args = {}) {
  assertMutatingDiagnosticsAvailable(args);
  return runFixtureAutomation(args, { validateData, collectClientDiagnostics });
}

async function cleanupFixtures(args = {}) {
  assertMutatingDiagnosticsAvailable(args);
  return runFixtureCleanup(args);
}
function normalizeCount(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.trunc(number)) : fallback;
}

/** What this client's carousel shows, so another client can check permission rules from the DOM. */
function summarizeCarouselCards() {
  const list = ui.combatDock?.element?.querySelector?.("#combatants");
  if (!list) return null;
  return [...list.querySelectorAll(".sci-carousel-squad:not(.flip-ghost)")].map((card) => ({
    groupId: card.dataset.groupKey,
    expanded: card.classList.contains("sci-expanded"),
    upNext: card.classList.contains("sci-next"),
    hasHealth: !!card.querySelector(".sci-carousel-squad-health"),
    canPin: !!card.querySelector("button[data-sci-carousel-pin]"),
    pinned: !!card.querySelector(".sci-carousel-pin.pinned"),
  }));
}

/**
 * Player-side snapshot for support diagnostics. Runs on any client, so it applies no gate, and it stays
 * read-only and under 16 kB.
 */
function clientEvidence() {
  try {
    return buildClientEvidence();
  } catch (error) {
    return { success: false, reason: error?.message ?? String(error) };
  }
}

function buildClientEvidence() {
  const { user, scene, combat, localUi, runtime: { settings, ...runtime } } = createClientSnapshot({ includeDom: true, readExpanded: readExpandedGroupIds });
  const { groupSignature, ...combatState } = combat ?? {};
  const evidence = {
    user,
    scene,
    runtime,
    settings: { ...settings, carouselSquadCards: getSettingValue("carouselSquadCards") },
    moduleState: { combat: combat ? combatState : null, localUi },
  };
  // The legacy GM comparison still consumes the full snapshot. The local
  // evidence API is available to players even with diagnostics disabled.
  if (combat && !user?.isGM) {
    const hidden = new Set(combat.groups.filter(g=>g.hidden).map(g=>g.id));
    const visible = new Set(game.combat.turns.filter(c=>!c.hidden && c.visible !== false
      && !hidden.has(c.getFlag?.(MODULE_ID,"groupId"))).map(c=>c.id));
    combatState.turnOrder = combat.turnOrder.filter(id=>visible.has(id));
    if (!visible.has(combat.currentCombatantId)) {
      combatState.currentCombatantId = null;
      combatState.turn = null;
    } else combatState.turn = combatState.turnOrder.indexOf(combat.currentCombatantId);
    combatState.groups = combat.groups.filter(g=>!g.hidden).map(g=>{
      const memberIds = g.memberIds.filter(id=>visible.has(id));
      return {id:g.id,memberIds,memberCount:memberIds.length};
    }).filter(g=>g.memberCount);
  }
  if (!user?.isGM) {
    // The dock and expansion cache can outlive a group or even the encounter.
    const allowed = new Set((combatState.groups ?? []).map(group => group.id));
    localUi.expandedGroupIds = localUi.expandedGroupIds.filter(id => allowed.has(id));
    if (localUi.carouselCards) localUi.carouselCards = localUi.carouselCards.filter(card => allowed.has(card.groupId));
  }
  const fits = () => new TextEncoder().encode(JSON.stringify({success:true,...evidence})).length <= CLIENT_EVIDENCE_MAX_BYTES;
  if (combat && !fits()) {
    evidence.moduleState.combat = {
      id: combat.id,
      round: combat.round,
      turn: combatState.turn,
      currentCombatantId: combatState.currentCombatantId,
      combatants: combatState.turnOrder.length,
      groups: combatState.groups.length,
      truncated: true,
    };
  }
  return fits() ? { success: true, ...evidence } : { success:false, reason:"Client snapshot too large." };
}

/** expandStore.load moves a legacy key to its new name, which is a write, so this only reads. */
function readExpandedGroupIds(combatId) {
  try {
    const values = JSON.parse(localStorage.getItem(expandStore.prefix() + combatId) ?? "[]");
    return Array.isArray(values) ? values.filter(id => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function createClientSnapshot({ includeDom = false, requestId = null, readExpanded = combatId => Array.from(expandStore.load(combatId)) } = {}) {
  const combat = game.combat;
  const groups = combat ? getGroupSummaries(combat) : [];

  return {
    requestId,
    capturedAt: new Date().toISOString(),
    user: summarizeUser(game.user),
    scene: {
      id: canvas?.scene?.id ?? null,
      name: canvas?.scene?.name ?? null,
      ready: !!canvas?.ready,
    },
    combat: combat ? {
      id: combat.id,
      round: combat.round ?? null,
      turn: combat.turn ?? null,
      currentCombatantId: combat.combatant?.id ?? null,
      turnOrder: combat.turns.map(c => c.id),
      groupSignature: buildGroupSignature(groups),
      groups,
    } : null,
    localUi: {
      combatTrackerRendered: !!ui.combat?.rendered,
      expandedGroupIds: combat ? readExpanded(combat.id).sort() : [],
      visibilitySyncGuardSize: visibilitySyncInProgress.size,
      groupRowsInDom: includeDom ? countGroupRowsInDom() : null,
      carouselCards: includeDom ? summarizeCarouselCards() : null,
    },
    runtime: {
      contractVersion: 3,
      groupingPolicy: "sci-only-preserve-native-data",
      moduleVersion: game.modules.get(MODULE_ID)?.version ?? null,
      moduleActive: !!game.modules.get(MODULE_ID)?.active,
      diagnosticsListenerRegistered: socketListenerRegistered,
      renderGroupsPatched: typeof ui.combat?.constructor?.prototype?.renderGroups === "function",
      wrappersRegistered: !!game.modules.get(MODULE_ID)?.__groupSortWrappersRegistered,
      settings: {
        visibilitySyncMode: getSettingValue("visibilitySyncMode"),
        autoCollapseGroups: getSettingValue("autoCollapseGroups"),
        groupTokenHighlight: getSettingValue("groupTokenHighlight"),
        moraleEnabled: getSettingValue("moraleEnabled"),
        allowMutatingDiagnostics: getSettingValue("allowMutatingDiagnostics"),
      },
    },
  };
}

function countGroupRowsInDom() {
  try {
    return ui.combat?.element?.querySelectorAll?.("li.sci-combatant-group[data-group-key]")?.length ?? 0;
  } catch {
    return null;
  }
}

function buildGroupSignature(groups) {
  return JSON.stringify(groups.map((group) => ({
    id: group.id,
    hidden: group.hidden,
    initiative: group.initiative,
    captainId: group.captainId,
    memberIds: group.memberIds,
  })).sort((a, b) => a.id.localeCompare(b.id)));
}

function compareClientSnapshots(gmSnapshot, clientSnapshots) {
  const assertions = [];

  for (const snapshot of clientSnapshots) {
    const label = snapshot.user?.name ?? snapshot.user?.id ?? "unknown client";

    if (snapshot.error) {
      assertions.push({
        name: `${label}: diagnostics snapshot created`,
        status: "failed",
        details: snapshot.error,
      });
      continue;
    }

    assertions.push(compareValue(`${label}: active scene matches GM`, gmSnapshot.scene?.id, snapshot.scene?.id));
    assertions.push(compareValue(`${label}: module version matches GM`, gmSnapshot.runtime?.moduleVersion, snapshot.runtime?.moduleVersion));
    assertions.push(compareValue(`${label}: module is active`, true, snapshot.runtime?.moduleActive));
    assertions.push(compareValue(`${label}: diagnostics listener registered`, true, snapshot.runtime?.diagnosticsListenerRegistered));
    assertions.push(compareValue(`${label}: combat tracker patch matches GM`, gmSnapshot.runtime?.renderGroupsPatched, snapshot.runtime?.renderGroupsPatched));
    assertions.push(compareValue(`${label}: initiative wrappers match GM`, gmSnapshot.runtime?.wrappersRegistered, snapshot.runtime?.wrappersRegistered));

    if (snapshot.runtime?.contractVersion !== gmSnapshot.runtime?.contractVersion) {
      assertions.push({ name: `${label}: current runtime loaded`, status: "inconclusive", details: "Refresh this client before gameplay validation." });
      continue;
    }
    if (!gmSnapshot.combat && !snapshot.combat) {
      assertions.push({ name: `${label}: active combat`, status: "inconclusive", details: "No active combat; gameplay was not exercised." });
      continue;
    }

    if (!gmSnapshot.combat || !snapshot.combat) {
      assertions.push({
        name: `${label}: active combat matches GM`,
        status: "inconclusive",
        details: "One client lacks an active combat.",
      });
      continue;
    }

    assertions.push(compareValue(`${label}: active combat id matches GM`, gmSnapshot.combat.id, snapshot.combat.id));
    assertions.push(compareValue(`${label}: combat round matches GM`, gmSnapshot.combat.round, snapshot.combat.round));
    assertions.push(compareValue(`${label}: combat turn matches GM`, gmSnapshot.combat.turn, snapshot.combat.turn));
    assertions.push(compareValue(`${label}: current combatant matches GM`, gmSnapshot.combat.currentCombatantId, snapshot.combat.currentCombatantId));
    assertions.push(compareValue(`${label}: turn order matches GM`, JSON.stringify(gmSnapshot.combat.turnOrder), JSON.stringify(snapshot.combat.turnOrder)));
    assertions.push(compareValue(`${label}: group document signature matches GM`, gmSnapshot.combat.groupSignature, snapshot.combat.groupSignature));

    assertions.push({
      name: `${label}: expanded group state is client-local`,
      status: "passed",
      details: {
        gmExpanded: gmSnapshot.localUi.expandedGroupIds,
        clientExpanded: snapshot.localUi.expandedGroupIds,
      },
    });
  }

  return assertions;
}

function compareValue(name, expected, actual) {
  return {
    name,
    status: expected === actual ? "passed" : "failed",
    expected,
    actual,
  };
}

export const DIAGNOSTICS_CONSTANTS = Object.freeze({
  MCP_BRIDGE_ID,
  SOCKET_CHANNEL,
  SOCKET_REQUEST,
  SOCKET_RESPONSE,
  SETTINGS_KEYS,
  FIXTURE_PREFIX,
  FIXTURE_FLAG,
  DEBUG_LEVELS,
  HIGHLIGHT_VISIBILITY,
  VISIBILITY_SYNC_MODE,
});
