import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { JSDOM } from "jsdom";
import { environment, combat, MID, settings } from "./fixtures.js";
import { APPEARANCE_DEFAULTS, normalizeAppearance, applyAppearance, newSquadColors, registerAppearanceMenu } from "../scripts/card-appearance.js";

environment();
const { GroupManager } = await import("../scripts/group-manager.js");

test("appearance accepts only the reviewed styles and six-digit colors", () => {
  for (const value of [null, {}, "old", { style: "toString", intensity: "", palette: [], border: "#fff", header: "red; width:1px", active: "#FF000000" }]) {
    assert.deepEqual(normalizeAppearance(value), APPEARANCE_DEFAULTS);
  }
  const custom = { style: "banner", intensity: "strong", palette: "classic", border: "#ab00c1", active: "#ffffcc", header: "#ABCDEF" };
  assert.deepEqual(normalizeAppearance({ ...custom, unknown: 12 }), custom);
  const doc = new JSDOM("<main></main>").window.document;
  const preview = doc.querySelector("main");
  applyAppearance(doc.documentElement, custom);
  applyAppearance(preview, APPEARANCE_DEFAULTS);
  assert.equal(doc.documentElement.dataset.sciStyle, "banner");
  assert.equal(doc.documentElement.style.getPropertyValue("--sci-custom-border"), custom.border);
  assert.equal(preview.dataset.sciStyle, "foundry");
  assert.equal(preview.style.getPropertyValue("--sci-custom-border"), "initial");
});

test("new squads skip occupied muted colors and presets retain explicit accents across palette changes", async () => {
  environment();
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const doc = combat();
  doc.flags[MID].groups.a.color = "#688394";
  assert.equal(newSquadColors(doc)[0], "#997146");
  const id = await GroupManager.createGroup(doc, { name: "Scout" });
  assert.equal(doc.getFlag(MID, "groups." + id).color, "#997146");
  const preset = await GroupManager.savePreset("Red", { color: "#bb1020" });
  settings.set("cardAppearance", { ...APPEARANCE_DEFAULTS, palette: "classic" });
  assert.equal(newSquadColors(doc)[0], "#7b68ee");
  assert.equal(doc.getFlag(MID, "groups." + id).color, "#997146");
  assert.equal(GroupManager.getPresets()[preset].color, "#bb1020");
  const custom = await GroupManager.createGroup(doc, { name: "Mage", color: "#ddaabb" });
  assert.equal(doc.getFlag(MID, "groups." + custom).color, "#ddaabb");
});

test("appearance preview stays local until saved, restores defaults, and rejects player submissions", async () => {
  environment();
  const dom = new JSDOM("<form></form>");
  const form = dom.window.document.querySelector("form");
  const code = fs.readFileSync(new URL("../templates/dialogs/card-appearance.hbs", import.meta.url), "utf8");
  const hooks = {};
  let menu;
  Hooks.on = (key, fn) => { hooks[key] = fn; };
  game.settings.registerMenu = (_id, key, data) => { assert.equal(key, "cardAppearanceMenu"); menu = data; };
  foundry.applications.api.HandlebarsApplicationMixin = base => base;
  foundry.applications.api.ApplicationV2 = class { element = form; _onRender() {} };
  settings.set("cardAppearance", { ...APPEARANCE_DEFAULTS });
  registerAppearanceMenu();
  assert.equal(menu.restricted, true);
  const app = new menu.type();
  form.innerHTML = Handlebars.compile(code)(await app._prepareContext(), { helpers: { localize: key => key } });
  const preview = form.querySelector(".sci-appearance-preview");
  app._onRender({}, {});
  assert.equal(preview.dataset.sciStyle, "foundry");
  const change = el => el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  const style = form.querySelector("#sci-style");
  const border = form.querySelector("#sci-color-border");
  style.value = "banner"; border.value = "#654321"; change(style);
  assert.equal(preview.dataset.sciStyle, "banner");
  assert.equal(preview.style.getPropertyValue("--sci-custom-border"), "#654321");
  assert.deepEqual(settings.get("cardAppearance"), APPEARANCE_DEFAULTS);
  const save = menu.type.DEFAULT_OPTIONS.form.handler;
  await save(null, form);
  assert.equal(settings.get("cardAppearance").style, "banner");
  form.querySelector("[data-sci-clear=border]").click();
  assert.equal(border.value, "");
  assert.equal(settings.get("cardAppearance").border, "#654321");
  form.querySelector("[data-sci-reset]").click();
  assert.equal(preview.dataset.sciStyle, "foundry");
  game.user.isGM = false;
  await assert.rejects(save(null, form), /ManagerRequired/);
  assert.equal(settings.get("cardAppearance").style, "banner");
  game.user.isGM = true;
  await save(null, form);
  assert.deepEqual(settings.get("cardAppearance"), APPEARANCE_DEFAULTS);
  globalThis.document = dom.window.document;
  try {
    for (const event of ["createSetting", "updateSetting", "deleteSetting"]) {
      document.documentElement.dataset.sciStyle = "classic";
      hooks[event]({ key: MID + ".cardAppearance" });
      assert.equal(document.documentElement.dataset.sciStyle, "foundry");
    }
  } finally { delete globalThis.document; }
});

test("Auto Group uses the selected palette for new squads but always honors a preset", async () => {
  for (const [palette, override, expected] of [["muted", false, "#688394"], ["classic", false, "#7b68ee"], ["muted", true, "#d4a659"]]) {
    environment();
    globalThis.localStorage = { getItem: () => null, setItem() {} };
    settings.set("cardAppearance", { ...APPEARANCE_DEFAULTS, palette });
    const doc = combat();
    for (const member of doc.combatants) delete member.flags[MID].groupId;
    const presetId = override ? await GroupManager.savePreset("Veterans", { color: "#d4a659" }) : "";
    const result = await GroupManager.autoGroupCombatants(doc, { groupBy: "disposition", includeSingletons: true, maxSize: 2, presetId });
    const created = result.groupIds.map(id => doc.getFlag(MID, "groups." + id).color);
    assert.equal(created.length, 2);
    assert.equal(created[0], expected);
    if (override) assert.equal(created[1], expected);
    else assert.notEqual(created[1], expected);
  }
});
