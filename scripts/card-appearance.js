/** One world preference, applied as inherited properties so existing cards need no redraw. */
import { MODULE_ID, TEMPLATES } from "./shared.js";

export const APPEARANCE_DEFAULTS = Object.freeze({
  style: "foundry", intensity: "subtle", palette: "muted", border: "", active: "", header: "",
});
const palettes = {
  muted: ["#688394", "#997146", "#607d60", "#904d49", "#79617d", "#707983", "#a26445", "#477b78"],
  classic: ["#7b68ee", "#4caf50", "#ff9800", "#03a9f4", "#e91e63", "#8bc34a", "#f44336", "#9c27b0"],
};
const choices = {
  style: { foundry: "SCI.Appearance.Foundry", banner: "SCI.Appearance.Banner", classic: "SCI.Appearance.Classic" },
  intensity: { subtle: "SCI.Appearance.Subtle", normal: "SCI.Appearance.Normal", strong: "SCI.Appearance.Strong" },
  palette: { muted: "SCI.Appearance.Muted", classic: "SCI.Appearance.Bright" },
};
const colors = { border: "SCI.Appearance.Border", active: "SCI.Appearance.Active", header: "SCI.Appearance.Header" };

export function normalizeAppearance(value) {
  const result = { ...APPEARANCE_DEFAULTS };
  for (const [key, values] of Object.entries(choices)) {
    if (typeof value?.[key] === "string" && Object.hasOwn(values, value[key])) result[key] = value[key];
  }
  for (const key of Object.keys(colors)) {
    if (typeof value?.[key] === "string" && /^#[a-f\d]{6}$/i.test(value[key])) result[key] = value[key];
  }
  return result;
}

export function squadPalette(value = game.settings.get(MODULE_ID, "cardAppearance")) {
  return palettes[value?.palette === "classic" ? "classic" : "muted"];
}

// Prefer unused accents, then cycle. Never change a stored squad or preset.
export function newSquadColors(combat) {
  const palette = squadPalette();
  const groups = Object.values(combat?.getFlag(MODULE_ID, "groups") ?? {});
  const used = new Set(groups.map(group => String(group?.color).toLowerCase()));
  const unused = palette.filter(color => !used.has(color));
  const start = groups.length % palette.length;
  return unused.length ? [...unused, ...palette.filter(color => used.has(color))]
    : [...palette.slice(start), ...palette.slice(0, start)];
}

export function applyAppearance(root, value) {
  const options = normalizeAppearance(value);
  root.dataset.sciStyle = options.style;
  root.dataset.sciIntensity = options.intensity;
  // An explicit initial value also isolates an unsaved preview from world overrides.
  for (const key of Object.keys(colors)) root.style.setProperty("--sci-custom-" + key, options[key] || "initial");
}

export function refreshAppearance() {
  applyAppearance(document.documentElement, game.settings.get(MODULE_ID, "cardAppearance"));
}

function createAppearanceApplication() {
  const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
  return class CardAppearance extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
      id: "sci-card-appearance", tag: "form",
      window: { title: "SCI.Appearance.Name", contentClasses: ["standard-form"] },
      position: { width: 460 },
      form: { handler: CardAppearance.#save, closeOnSubmit: true },
    };

    static PARTS = {
      form: { template: TEMPLATES.CARD_APPEARANCE },
      footer: { template: "templates/generic/form-footer.hbs" },
    };

    async _prepareContext() {
      const value = normalizeAppearance(game.settings.get(MODULE_ID, "cardAppearance"));
      const options = key => Object.entries(choices[key]).map(([id, label]) => ({ id, label, selected: value[key] === id }));
      return {
        styles: options("style"), intensities: options("intensity"), palettes: options("palette"),
        colors: Object.entries(colors).map(([key, label]) => ({
          key, label, value: value[key], clear: game.i18n.format("SCI.Appearance.Clear", { name: game.i18n.localize(label) }),
        })),
        buttons: [{ type: "submit", icon: "fa-solid fa-floppy-disk", label: "SETTINGS.Save" }],
      };
    }

    _onRender(context, options) {
      super._onRender(context, options);
      const root = this.element.querySelector(".sci-appearance-form");
      const field = key => root.querySelector('[name="sci-' + key + '"]');
      const preview = root.querySelector(".sci-appearance-preview");
      const swatches = root.querySelectorAll(".sci-swatches span");
      const update = () => {
        const values = CardAppearance.#values(root);
        applyAppearance(preview, values);
        const palette = squadPalette(values);
        preview.style.setProperty("--group-color", palette[0]);
        swatches.forEach((chip, i) => { chip.style.backgroundColor = palette[i]; });
        for (const key of Object.keys(colors)) {
          const picker = field(key);
          picker.toggleAttribute("data-sci-auto", !picker.value);
          const hex = picker.querySelector('input[type="text"]');
          if (hex) hex.setCustomValidity(picker.value && !values[key] ? game.i18n.localize("SCI.Appearance.Invalid") : "");
        }
      };
      for (const [key, label] of Object.entries(colors)) {
        const picker = field(key);
        for (const input of picker.querySelectorAll("input")) input.setAttribute("aria-label", game.i18n.localize(label));
        // Foundry also assigns the text placeholder to the native color input.
        // Keep the localized automatic label separate from that hex-only value.
        picker.dataset.sciAutoLabel = game.i18n.localize("SCI.Appearance.Automatic");
      }
      root.addEventListener("change", update);
      root.addEventListener("click", event => {
        const clear = event.target.closest("[data-sci-clear]");
        if (clear) field(clear.dataset.sciClear).value = "";
        else if (event.target.closest("[data-sci-reset]")) {
          for (const [key, value] of Object.entries(APPEARANCE_DEFAULTS)) field(key).value = value;
        } else return;
        update();
      });
      update();
    }

    static #values(root) {
      return normalizeAppearance(Object.fromEntries(Object.keys(APPEARANCE_DEFAULTS).map(key =>
        [key, root.querySelector('[name="sci-' + key + '"]').value])));
    }

    static async #save(_event, form) {
      if (!game.user.isGM) throw new Error(game.i18n.localize("SCI.Errors.ManagerRequired"));
      const value = CardAppearance.#values(form);
      const current = game.settings.get(MODULE_ID, "cardAppearance");
      if (Object.keys(value).some(key => current?.[key] !== value[key])) await game.settings.set(MODULE_ID, "cardAppearance", value);
    }
  };
}

export function registerAppearanceMenu() {
  game.settings.registerMenu(MODULE_ID, "cardAppearanceMenu", {
    name: "SCI.Appearance.Name", label: "SCI.Appearance.Configure", hint: "SCI.Appearance.Hint",
    icon: "fa-solid fa-palette", restricted: true, type: createAppearanceApplication(),
  });
  // Handle a first save and a world reset as well as regular edits.
  for (const event of ["createSetting", "updateSetting", "deleteSetting"]) Hooks.on(event, setting => {
    if (setting.key === MODULE_ID + ".cardAppearance") refreshAppearance();
  });
}
