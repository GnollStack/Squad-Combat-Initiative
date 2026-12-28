import { MODULE_ID, TEMPLATES, renderModuleTemplate, localizeEnumValue, canManageGroups, expandStore, fitSquadDialog } from "./shared.js";
import { GroupManager, rosterSignature } from "./group-manager.js";
import { MoraleManager } from "./morale.js";
import { openAutoGroupDialog } from "./combat-tracker.js";
import { editPreset } from "./preset-manager.js";

const t = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

function selectMembers(members) {
  const tokens = members.map(c => c.token?.object).filter(token => token?.document?.parent === canvas.scene && token.document.isOwner);
  if (!tokens.length) return ui.notifications.info(t("SCI.Card.NoTokens"));
  canvas.tokens.releaseAll();
  for (const token of tokens) token.control({ releaseOthers: false });
}

function groupAt(combat, id) {
  const group = combat.getFlag(MODULE_ID, "groups." + id);
  if (!group || !canManageGroups() || game.combats.get(combat.id) !== combat)
    throw new Error(t("SCI.Errors.StaleDocument"));
  return group;
}

export async function openRoster(combat, id) {
  const target = groupAt(combat, id);
  const expected = rosterSignature(combat, id);
  const tokens = canvas.tokens.controlled.map(t => t.document).filter(token => token.actor);
  const selection = new Set(tokens.map(token => token.uuid));
  const members = combat.combatants.filter(c => c.getFlag(MODULE_ID, "groupId") === id);
  const otherTokens = tokens.filter(token => !members.some(m => m.token?.uuid === token.uuid));
  const moving = otherTokens.map(token => combat.combatants.find(c => c.token?.uuid === token.uuid)).filter(Boolean);
  const origins = Object.fromEntries(moving.map(m => [m.id, m.getFlag(MODULE_ID, "groupId") ?? null]));
  const sources = Object.entries(combat.getFlag(MODULE_ID, "groups")).filter(([key]) => key !== id)
    .map(([key, group]) => ({ id: key, name: group.name, signature: rosterSignature(combat, key) }));
  const content = await renderModuleTemplate(TEMPLATES.SQUAD_TOOLS, {
    members: members.map(c => ({ id: c.id, name: c.name, selected: selection.has(c.token?.uuid) })),
    split: members.length > 1, sources, canRegroup: members.length > 0,
    name: fmt("SCI.Tools.SplitName", { name: target.name }), add: otherTokens.length,
    reinforce: fmt(otherTokens.length === 1 ? "SCI.Tools.ReinforceOne" : "SCI.Tools.ReinforceInfo", { count: otherTokens.length, moved: moving.length }),
  });
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: fmt("SCI.Tools.Title", { name: target.name }) }, content, position: { width: 420 },
    render: (_event, app) => {
      const form = app.element;
      const select = form.querySelector("[name=operation]");
      if (!otherTokens.length && members.length > 1) select.value = "split";
      const update = () => {
        for (const section of form.querySelectorAll("[data-roster]")) section.hidden = section.dataset.roster !== select.value;
        const count = form.querySelectorAll("[name=member]:checked").length;
        const submit = form.querySelector('button[data-action="apply"]');
        if (submit) {
          submit.textContent = select.selectedOptions[0].textContent;
          submit.disabled = select.value === "split" && (!count || count === members.length || !form.querySelector("[name=splitName]").value.trim())
            || select.value === "reinforce" && !otherTokens.length;
        }
      };
      form.addEventListener("input", () => { update(); fitSquadDialog(app); });
      update();
    },
    buttons: [
      { action: "apply", label: "SCI.Confirm", default: true, callback: (_event, _button, app) => ({
        action: app.element.querySelector("[name=operation]").value,
        ids: Array.from(app.element.querySelectorAll("[name=member]:checked"), input => input.value),
        name: app.element.querySelector("[name=splitName]")?.value.trim(),
        sourceId: app.element.querySelector("[name=source]")?.value,
      }) },
      { action: "cancel", label: "SCI.Cancel", callback: () => null },
    ],
  });
  if (!result) return;
  groupAt(combat, id);
  if (expected !== rosterSignature(combat, id)) throw new Error(t("SCI.Errors.RosterChanged"));
  if (result.action === "regroup") return openAutoGroupDialog(combat, id);
  if (result.action === "living") return selectMembers(MoraleManager.getLivingMembers(combat, id));
  if (result.action === "preset") return editPreset(null, target);
  const details = { ...result, expected };
  if (result.action === "reinforce") {
    details.tokens = otherTokens;
    details.moving = moving.map(m => m.id);
    details.origins = origins;
  }
  if (result.action === "merge") {
    const source = sources.find(s => s.id === result.sourceId);
    if (!source || !await foundry.applications.api.DialogV2.confirm({
      window: { title: fmt("SCI.Tools.ConfirmMerge", { from: source.name, to: target.name }) },
      content: '<p class="sci-confirm">' + t("SCI.Tools.MergeInfo") + "</p>",
    })) return;
    details.sourceExpected = source.signature;
  }
  const changed = await GroupManager.arrangeRoster(combat, id, result.action, details);
  if (result.action === "split" && changed) expandStore.setExpanded(combat.id, changed, true);
  if (result.action === "merge" && changed) expandStore.setExpanded(combat.id, result.sourceId, false);
}

export function moraleReport(combat, id) {
  const p = MoraleManager._prepareGroupParams(combat, id);
  const status = c => c.getFlag(MODULE_ID, "moraleStatus");
  const broken = p.living.filter(c => status(c) === "failed");
  const fleeing = broken.filter(c => c.actor?.statuses?.has("fleeing") && c.actor.effects.some(effect =>
    effect.getFlag(MODULE_ID, "moraleEffectStatus") === "fleeing" && effect.active !== false && !effect.disabled
    && !effect.duration?.expired && MoraleManager.matchesEffectOrigin(effect, MoraleManager.effectOrigin(c))));
  return { ...p, broken, fleeing, unchecked: p.living.filter(c => !status(c)), holding: p.living.filter(c => status(c) === "passed") };
}

export async function openMorale(combat, id) {
  const group = groupAt(combat, id);
  const p = moraleReport(combat, id);
  const content = await renderModuleTemplate(TEMPLATES.SQUAD_TOOLS, {
    morale: true, living: p.living.length, start: group.startingSize ?? p.living.length + p.casualtyCount,
    casualties: p.casualtyCount, dc: p.dc, bonus: p.mobConfidence, divisor: p.mobConfidenceDivisor,
    discipline: localizeEnumValue("SCI.Discipline", p.discipline),
    holding: p.holding.length, broken: p.broken.length, unchecked: p.unchecked.length, fleeing: p.fleeing.length,
    hasBroken: !!p.broken.length, fallen: group.captainDeathTriggered, rows: p.living.map(c => ({ name: c.name, state:
      p.fleeing.includes(c) ? t("SCI.Effect.Fleeing") : p.broken.includes(c) ? t("SCI.Tools.Broken")
      : p.holding.includes(c) ? t("SCI.Tools.Holding") : t("SCI.Tools.Unchecked") })),
  });
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title: fmt("SCI.Tools.MoraleTitle", { name: group.name }) }, content, position: { width: 420 },
    buttons: [{ action: "close", label: "SCI.Tools.Close" }],
    render: (_event, app) => {
      for (const button of app.element.querySelectorAll("[data-morale]")) button.addEventListener("click", async () => {
        try {
          groupAt(combat, id);
          if (!game.settings.get(MODULE_ID, "moraleEnabled")) return;
          const action = button.dataset.morale;
          if (action === "broken" || action === "fleeing") {
            selectMembers(moraleReport(combat, id)[action]);
            return;
          }
          for (const control of app.element.querySelectorAll("[data-morale]")) control.disabled = true;
          if (action === "remaining") await MoraleManager.checkRemaining(combat, id);
          if (action === "rally") await MoraleManager.rallyMorale(combat, id);
          await app.close();
        } catch (error) { ui.notifications.error(error.message); await app.close(); }
      });
    },
  });
  return result;
}
