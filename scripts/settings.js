/**
 * @file settings.js
 * @description Registers module settings with Foundry's configuration system.
 * @version Foundry V14+
 */

import { MODULE_ID, logger, INITIATIVE_MODE, canManageGroups, renderBatcher } from "./shared.js";

import { APPEARANCE_DEFAULTS } from "./card-appearance.js";

export const SQUAD_CARD_DETAIL = Object.freeze({ FULL: "full", COMPACT: "compact", MINIMAL: "minimal" });
export const PLAYER_MORALE_VISIBILITY = Object.freeze({ GM_ONLY: "gm", VISIBLE_MEMBERS: "visible" });

/** Refresh each open tracker using its own current combat and member rows. */
function refreshSquadCards() {
  for (const app of new Set([ui.combat, ui.combat?.popout])) {
    if (app?.element && app.renderGroups) renderBatcher.schedule(app, app.element);
  }
}

/**
 * Debug verbosity levels.
 * @readonly
 * @enum {string}
 */
export const DEBUG_LEVELS = Object.freeze({
  OFF: "off",
  NORMAL: "normal",
  VERBOSE: "verbose",
});

/**
 * Token highlight visibility options.
 * @readonly
 * @enum {string}
 */
export const HIGHLIGHT_VISIBILITY = Object.freeze({
  OFF: "off",
  GM_ONLY: "gm",
  EVERYONE: "everyone",
});

/**
 * Visibility sync mode options.
 * Controls how hiding/showing tokens is synchronized between the combat tracker and the canvas.
 * @readonly
 * @enum {string}
 */
export const VISIBILITY_SYNC_MODE = Object.freeze({
  BIDIRECTIONAL: "bidirectional",
  TRACKER_ONLY: "trackerOnly",
  NONE: "none",
});

/**
 * Registers all module settings.
 * Should be called on the "init" hook.
 */
export function registerSettings() {
  game.settings.register(MODULE_ID, "gmSquadCardDetail", {
    name: "SCI.Settings.GmSquadCardDetail.Name",
    hint: "SCI.Settings.GmSquadCardDetail.Hint",
    scope: "user",
    // Foundry reads config when opening Settings, after the user is available.
    get config() { return Boolean(canManageGroups()); },
    type: String,
    choices: {
      [SQUAD_CARD_DETAIL.FULL]: "SCI.Settings.GmSquadCardDetail.Choices.Full",
      [SQUAD_CARD_DETAIL.COMPACT]: "SCI.Settings.GmSquadCardDetail.Choices.Compact",
      [SQUAD_CARD_DETAIL.MINIMAL]: "SCI.Settings.GmSquadCardDetail.Choices.Minimal",
    },
    default: SQUAD_CARD_DETAIL.FULL,
    onChange: refreshSquadCards,
  });

  game.settings.register(MODULE_ID, "autoCollapseGroups", {
    name: "SCI.Settings.AutoCollapseGroups.Name",
    hint: "SCI.Settings.AutoCollapseGroups.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "defaultGroupPinned", {
    name: "SCI.Settings.DefaultGroupPinned.Name",
    hint: "SCI.Settings.DefaultGroupPinned.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, "defaultInitiativeMode", {
    name: "SCI.Settings.DefaultInitiativeMode.Name",
    hint: "SCI.Settings.DefaultInitiativeMode.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      [INITIATIVE_MODE.AVERAGE]: "SCI.InitiativeMode.Average",
      [INITIATIVE_MODE.HIGHEST]: "SCI.InitiativeMode.Highest",
      [INITIATIVE_MODE.LOWEST]: "SCI.InitiativeMode.Lowest",
      [INITIATIVE_MODE.MEDIAN]: "SCI.InitiativeMode.Median",
      [INITIATIVE_MODE.CAPTAIN]: "SCI.InitiativeMode.Captain",
      [INITIATIVE_MODE.SHARED]: "SCI.InitiativeMode.Shared",
    },
    default: INITIATIVE_MODE.AVERAGE,
  });

  // Edited in the Carousel Settings window, which is greyed out when Carousel is unavailable.
  game.settings.register(MODULE_ID, "carouselSquadCards", {
    name: "SCI.Settings.CarouselSquadCards.Name",
    hint: "SCI.Settings.CarouselSquadCards.Hint",
    scope: "world",
    config: false,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, "carouselMembersShown", {
    name: "SCI.Settings.CarouselMembersShown.Name",
    hint: "SCI.Settings.CarouselMembersShown.Hint",
    scope: "world",
    config: false,
    type: Number,
    default: 5,
    range: { min: 1, max: 20, step: 1 },
  });

  game.settings.register(MODULE_ID, "carouselPreviewCount", {
    name: "SCI.Settings.CarouselPreviewCount.Name",
    hint: "SCI.Settings.CarouselPreviewCount.Hint",
    scope: "world",
    config: false,
    type: Number,
    default: 3,
    range: { min: 0, max: 6, step: 1 },
  });

  game.settings.register(MODULE_ID, "carouselCollapse", {
    name: "SCI.Settings.CarouselCollapse.Name",
    hint: "SCI.Settings.CarouselCollapse.Hint",
    scope: "world",
    config: false,
    type: String,
    choices: {
      all: "SCI.Settings.CarouselCollapse.Choices.All",
      hostile: "SCI.Settings.CarouselCollapse.Choices.Hostile",
    },
    default: "all",
  });

  game.settings.register(MODULE_ID, "carouselExpandDirection", {
    name: "SCI.Settings.CarouselExpandDirection.Name",
    hint: "SCI.Settings.CarouselExpandDirection.Hint",
    scope: "world",
    config: false,
    type: String,
    choices: {
      along: "SCI.Settings.CarouselExpandDirection.Choices.Along",
      away: "SCI.Settings.CarouselExpandDirection.Choices.Away",
      cycle: "SCI.Settings.CarouselExpandDirection.Choices.Cycle",
    },
    default: "along",
  });

  game.settings.register(MODULE_ID, "carouselMemberOrder", {
    name: "SCI.Settings.CarouselMemberOrder.Name",
    hint: "SCI.Settings.CarouselMemberOrder.Hint",
    scope: "world",
    config: false,
    type: String,
    choices: {
      turn: "SCI.Settings.CarouselMemberOrder.Choices.Turn",
      current: "SCI.Settings.CarouselMemberOrder.Choices.Current",
    },
    default: "turn",
  });

  game.settings.register(MODULE_ID, "carouselDefeated", {
    name: "SCI.Settings.CarouselDefeated.Name",
    hint: "SCI.Settings.CarouselDefeated.Hint",
    scope: "world",
    config: false,
    type: String,
    choices: {
      dim: "SCI.Settings.CarouselDefeated.Choices.Dim",
      count: "SCI.Settings.CarouselDefeated.Choices.Count",
    },
    default: "dim",
  });

  for (const [key, name] of [["carouselFadeEdges", "CarouselFadeEdges"], ["carouselShowHealth", "CarouselShowHealth"], ["carouselShowNext", "CarouselShowNext"], ["carouselDimDefeated", "CarouselDimDefeated"], ["carouselShowInitiative", "CarouselShowInitiative"], ["carouselShowMorale", "CarouselShowMorale"], ["carouselShowCaptain", "CarouselShowCaptain"]]) {
    game.settings.register(MODULE_ID, key, {
      name: `SCI.Settings.${name}.Name`,
      scope: "world",
      config: false,
      type: Boolean,
      default: true,
    });
  }

  game.settings.register(MODULE_ID, "encounterSquads", {
    name: "SCI.Settings.EncounterSquads.Name",
    hint: "SCI.Settings.EncounterSquads.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "visibilitySyncMode", {
    name: "SCI.Settings.VisibilitySyncMode.Name",
    hint: "SCI.Settings.VisibilitySyncMode.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      [VISIBILITY_SYNC_MODE.BIDIRECTIONAL]: "SCI.Settings.VisibilitySyncMode.Choices.Bidirectional",
      [VISIBILITY_SYNC_MODE.TRACKER_ONLY]: "SCI.Settings.VisibilitySyncMode.Choices.TrackerOnly",
      [VISIBILITY_SYNC_MODE.NONE]: "SCI.Settings.VisibilitySyncMode.Choices.None",
    },
    default: VISIBILITY_SYNC_MODE.BIDIRECTIONAL,
  });

  game.settings.register(MODULE_ID, "groupTokenHighlight", {
    name: "SCI.Settings.GroupTokenHighlight.Name",
    hint: "SCI.Settings.GroupTokenHighlight.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      [HIGHLIGHT_VISIBILITY.OFF]: "SCI.Settings.GroupTokenHighlight.Choices.Off",
      [HIGHLIGHT_VISIBILITY.GM_ONLY]: "SCI.Settings.GroupTokenHighlight.Choices.Gm",
      [HIGHLIGHT_VISIBILITY.EVERYONE]: "SCI.Settings.GroupTokenHighlight.Choices.Everyone",
    },
    default: HIGHLIGHT_VISIBILITY.GM_ONLY,
  });

  game.settings.register(MODULE_ID, "debugLevel", {
    name: "SCI.Settings.DebugLevel.Name",
    hint: "SCI.Settings.DebugLevel.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      [DEBUG_LEVELS.OFF]: "SCI.Settings.DebugLevel.Choices.Off",
      [DEBUG_LEVELS.NORMAL]: "SCI.Settings.DebugLevel.Choices.Normal",
      [DEBUG_LEVELS.VERBOSE]: "SCI.Settings.DebugLevel.Choices.Verbose",
    },
    default: DEBUG_LEVELS.OFF,
    onChange: (value) => {
      logger.info(`Debug level changed to: ${value}`);
    },
  });

  game.settings.register(MODULE_ID, "enableMcpDiagnostics", {
    name: "SCI.Settings.EnableMcpDiagnostics.Name",
    hint: "SCI.Settings.EnableMcpDiagnostics.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, "allowMutatingDiagnostics", {
    name: "SCI.Settings.AllowMutatingDiagnostics.Name",
    hint: "SCI.Settings.AllowMutatingDiagnostics.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });

  // --- Morale System Settings ---

  game.settings.register(MODULE_ID, "moraleEnabled", {
    name: "SCI.Settings.MoraleEnabled.Name",
    hint: "SCI.Settings.MoraleEnabled.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: refreshSquadCards,
  });

  game.settings.register(MODULE_ID, "playerMoraleVisibility", {
    name: "SCI.Settings.PlayerMoraleVisibility.Name",
    hint: "SCI.Settings.PlayerMoraleVisibility.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      [PLAYER_MORALE_VISIBILITY.GM_ONLY]: "SCI.Settings.PlayerMoraleVisibility.Choices.Gm",
      [PLAYER_MORALE_VISIBILITY.VISIBLE_MEMBERS]: "SCI.Settings.PlayerMoraleVisibility.Choices.Visible",
    },
    // Owner decision 2026-11-05: players do not see enemy morale unless the GM turns it on.
    default: PLAYER_MORALE_VISIBILITY.GM_ONLY,
    onChange: refreshSquadCards,
  });

  game.settings.register(MODULE_ID, "moraleAutoPromptThreshold", {
    name: "SCI.Settings.MoraleAutoPromptThreshold.Name",
    hint: "SCI.Settings.MoraleAutoPromptThreshold.Hint",
    scope: "world",
    config: true,
    type: Number,
    default: 50,
    range: { min: 0, max: 100, step: 5 },
  });

  game.settings.register(MODULE_ID, "moraleStatusEffect", {
    name: "SCI.Settings.MoraleStatusEffect.Name",
    hint: "SCI.Settings.MoraleStatusEffect.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: {
      frightened: "SCI.Settings.MoraleStatusEffect.Choices.Frightened",
      prone: "SCI.Settings.MoraleStatusEffect.Choices.Prone",
      fleeing: "SCI.Settings.MoraleStatusEffect.Choices.Fleeing",
      none: "SCI.Settings.MoraleStatusEffect.Choices.None",
    },
    default: "frightened",
  });

  game.settings.register(MODULE_ID, "moraleMobConfidenceDivisor", {
    name: "SCI.Settings.MoraleMobConfidenceDivisor.Name",
    hint: "SCI.Settings.MoraleMobConfidenceDivisor.Hint",
    scope: "world",
    config: true,
    type: Number,
    default: 3,
    range: { min: 1, max: 10, step: 1 },
  });

  game.settings.register(MODULE_ID, "moraleEffectDuration", {
    name: "SCI.Settings.MoraleEffectDuration.Name",
    hint: "SCI.Settings.MoraleEffectDuration.Hint",
    scope: "world",
    config: true,
    type: Number,
    default: 0,
    range: { min: 0, max: 100, step: 1 },
  });

  // Saved group presets keyed by preset id; managed via GroupManager preset
  // methods and the create-group dialog, so no config UI is exposed.
  game.settings.register(MODULE_ID, "cardAppearance", {
    scope: "world",
    config: false,
    type: Object,
    default: { ...APPEARANCE_DEFAULTS },
  });

  game.settings.register(MODULE_ID, "groupPresets", {
    scope: "world",
    config: false,
    type: Object,
    default: {},
  });

  // Legacy setting migration - convert old boolean to new level
  game.settings.register(MODULE_ID, "enableLogging", {
    scope: "world",
    config: false, // Hidden
    type: Boolean,
    default: false,
  });

  logger.info("Module settings registered");
}

/** Migrate the retired boolean logging setting once on a GM client. */
export async function migrateLegacySettings() {
  if (!game.user?.isActiveGM) return false;
  const legacyEnabled = game.settings.get(MODULE_ID, "enableLogging") === true;
  if (!legacyEnabled) return false;

  const currentLevel = game.settings.get(MODULE_ID, "debugLevel");
  if (currentLevel === DEBUG_LEVELS.OFF) {
    await game.settings.set(MODULE_ID, "debugLevel", DEBUG_LEVELS.NORMAL);
  }
  await game.settings.set(MODULE_ID, "enableLogging", false);
  logger.info("Migrated legacy logging setting to Debug Level");
  return true;
}

// Keep Foundry in charge of field creation, search, submission and reset.
export function organizeSquadSettings(_app, element) {
  const tab = element.querySelector('[data-category="' + MODULE_ID + '"]');
  if (!tab || tab.querySelector(".sci-settings")) return;
  const sections = [
    ["SCI.Tools.Defaults", ["defaultInitiativeMode", "defaultGroupPinned", "encounterSquads"]],
    ["SCI.Tools.Tracker", ["cardAppearanceMenu", "gmSquadCardDetail", "autoCollapseGroups", "groupTokenHighlight"]],
    ["SCI.Tools.Visibility", ["visibilitySyncMode", "playerMoraleVisibility"]],
    ["SCI.Card.Morale", ["moraleEnabled", "moraleAutoPromptThreshold", "moraleStatusEffect", "moraleMobConfidenceDivisor", "moraleEffectDuration"]],
    ["SCI.Tools.Carousel", ["carouselSettings"]],
    ["SCI.Tools.Advanced", ["debugLevel", "enableMcpDiagnostics", "allowMutatingDiagnostics"]],
  ];
  const field = key => tab.querySelector('[name="' + MODULE_ID + '.' + key + '"], [data-key="' + MODULE_ID + '.' + key + '"]');
  for (const [label, keys] of sections) {
    const fieldset = document.createElement("fieldset");
    fieldset.className = "sci-settings";
    const legend = document.createElement("legend");
    legend.textContent = game.i18n.localize(label);
    fieldset.append(legend);
    for (const key of keys) {
      const input = field(key);
      const row = input?.closest(".form-group");
      if (!row) continue;
      const caption = row.querySelector("label");
      if (caption && input.id) caption.htmlFor = input.id;
      fieldset.append(row);
    }
    if (fieldset.children.length > 1) tab.append(fieldset);
  }
  const visibility = field("visibilitySyncMode");
  // Preserve either stored spelling when saving unrelated settings.
  if (visibility) {
    const legacy = visibility.value === VISIBILITY_SYNC_MODE.NONE;
    const other = visibility.querySelector(legacy ? '[value="trackerOnly"]' : '[value="none"]');
    if (other) other.hidden = true;
  }
  const morale = field("moraleEnabled");
  if (!morale) return;
  const sync = () => {
    for (const key of [...sections[3][1].slice(1), "playerMoraleVisibility"]) {
      const row = field(key)?.closest(".form-group");
      if (!row) continue;
      row.inert = !morale.checked;
      row.classList.toggle("sci-inactive", !morale.checked);
    }
  };
  morale.addEventListener("change", sync);
  _app.form?.addEventListener("reset", () => queueMicrotask(sync));
  sync();
}
