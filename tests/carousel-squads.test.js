import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { environment } from "./fixtures.js";
environment();
const { buildCarouselUnits, orderCarouselUnits, squadWindowStart, memberFade, currentFirstOrder, squadIsExpanded, nextUnitIndex, squadHealth, orientStack, carouselAvailability, registerCarouselSquads } = await import("../scripts/carousel-squads.js");

const ids = units => units.map(unit => unit.groupId ?? unit.members[0].id);

test("unchanged Carousel markup preserves controls and changed markup restores keyboard focus", async () => {
  const { updateCarouselCardContents } = await import("../scripts/carousel-squads.js");
  const { document } = new JSDOM('<button id="outside"></button><div tabindex="0"></div>').window;
  const card = document.querySelector("div");
  const html = '<button data-sci-carousel-pin>Pin</button>';
  updateCarouselCardContents(card, html);
  const button = card.firstChild;
  button.focus();
  updateCarouselCardContents(card, html);
  assert.equal(card.firstChild, button);
  assert.equal(document.activeElement, button);
  updateCarouselCardContents(card, html.replace("Pin", "Unpin"));
  assert.equal(document.activeElement, card.firstChild);
  updateCarouselCardContents(card, "");
  assert.equal(document.activeElement, card);
  document.querySelector("#outside").focus();
  updateCarouselCardContents(card, html);
  assert.equal(document.activeElement.id, "outside");
});

test("units gather a squad at its first member even when its members are not contiguous", () => {
  const squads = { a: "x", b: null, c: "x", d: "y" };
  const units = buildCarouselUnits(["a", "b", "c", "d"].map(id => ({ id })), member => squads[member.id]);
  assert.deepEqual(ids(units), ["x", "b", "y"]);
  assert.deepEqual(units[0].members.map(member => member.id), ["a", "c"]);
});

test("rotation centers or leads with the active unit and leaves basic mode in turn order", () => {
  const units = ["a", "b", "c", "d", "e"].map(groupId => ({ groupId, members: [] }));
  assert.deepEqual(ids(orderCarouselUnits(units, 0, { trueCarousel: true, leftAligned: false })), ["d", "e", "a", "b", "c"]);
  assert.deepEqual(ids(orderCarouselUnits(units, 3, { trueCarousel: true, leftAligned: false })), ["b", "c", "d", "e", "a"]);
  assert.deepEqual(ids(orderCarouselUnits(units, 3, { trueCarousel: true, leftAligned: true })), ["d", "e", "a", "b", "c"]);
  assert.deepEqual(ids(orderCarouselUnits(units, 3, { trueCarousel: false, leftAligned: false })), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(ids(orderCarouselUnits(units, -1, { trueCarousel: true, leftAligned: true })), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(orderCarouselUnits([], -1, { trueCarousel: true, leftAligned: false }), []);
});

test("the member window clamps to the list and follows the active member only when asked", () => {
  assert.equal(squadWindowStart(10, 7, 0, 5, true), 3);
  assert.equal(squadWindowStart(10, 2, 6, 5, true), 2);
  assert.equal(squadWindowStart(10, 7, 0, 5, false), 0);
  assert.equal(squadWindowStart(10, -1, 99, 5, true), 5);
  assert.equal(squadWindowStart(10, 3, -4, 5, false), 0);
  assert.equal(squadWindowStart(3, 2, 1, 5, true), 0);
});

test("up next looks past the active unit, wraps, and skips units with no turn", () => {
  const units = ["a", "b", "c", "d"].map(groupId => ({ groupId }));
  const all = () => true;
  assert.equal(nextUnitIndex(units, 0, all), 1);
  assert.equal(nextUnitIndex(units, 3, all), 0);
  assert.equal(nextUnitIndex(units, 0, unit => unit.groupId === "c"), 2);
  assert.equal(nextUnitIndex(units, 0, () => false), -1);
  assert.equal(nextUnitIndex(units, -1, all), -1);
  assert.equal(nextUnitIndex([units[0]], 0, all), -1);
});

test("squad health totals members and ignores those without hit points", () => {
  const member = hp => ({ actor: { system: { attributes: { hp } } } });
  assert.deepEqual(squadHealth([member({ value: 5, max: 10 }), member({ value: 10, max: 10 })]), { value: 15, max: 20, percent: 75 });
  assert.deepEqual(squadHealth([member({ value: 5, max: 10, effectiveMax: 20 })]), { value: 5, max: 20, percent: 25 });
  assert.deepEqual(squadHealth([member({ value: 99, max: 10 }), member({ value: -5, max: 10 })]), { value: 10, max: 20, percent: 50 });
  assert.deepEqual(squadHealth([member({ value: 3, max: 0 }), {}, member({ value: 1, max: 2 })]), { value: 1, max: 2, percent: 50 });
  assert.equal(squadHealth([{}]), null);
  assert.equal(squadHealth([]), null);
});

test("a stack opening backward keeps its first member by the card and flips its arrows and fades", () => {
  const classes = () => { const set = new Set(); return { toggle: (name, on) => (on ? set.add(name) : set.delete(name)), has: name => set.has(name) }; };
  const element = (id, step) => ({ id, classList: classes(), dataset: step ? { step: String(step) } : {}, firstElementChild: {} });
  const stack = () => [element("previous", -1), element("first"), element("second"), element("next", 1)];

  const down = stack();
  assert.deepEqual(orientStack(down, false, ["up", "down"]).map(item => item.id), ["previous", "first", "second", "next"]);
  assert.match(down[0].firstElementChild.className, /chevron-up/);
  assert.match(down[3].firstElementChild.className, /chevron-down/);
  assert.equal(down[1].classList.has("sci-fade-reversed"), false);

  const up = stack();
  assert.deepEqual(orientStack(up, true, ["up", "down"]).map(item => item.id), ["next", "second", "first", "previous"]);
  assert.match(up[0].firstElementChild.className, /chevron-down/);
  assert.match(up[3].firstElementChild.className, /chevron-up/);
  assert.equal(up[1].classList.has("sci-fade-reversed"), true);

  const left = stack();
  orientStack(left, true, ["left", "right"]);
  assert.match(left[0].firstElementChild.className, /chevron-right/);
  assert.match(left[3].firstElementChild.className, /chevron-left/);
});

test("a click wins, then the squad's turn, its pin and the setting", () => {
  const expanded = (state = {}) => squadIsExpanded({ active: false, pinned: false, keptOpen: false, override: undefined, ...state });
  assert.equal(expanded(), false);
  assert.equal(expanded({ active: true }), true);
  assert.equal(expanded({ pinned: true }), true);
  assert.equal(expanded({ keptOpen: true }), true);
  assert.equal(expanded({ override: true }), true);
  assert.equal(expanded({ active: true, override: false }), false);
  assert.equal(expanded({ pinned: true, override: false }), false);
});

test("current member first rotates those who acted to the end", () => {
  const members = ["a", "b", "c", "d"].map(id => ({ id }));
  const order = current => currentFirstOrder(members, current).map(member => member.id);
  assert.deepEqual(order("a"), ["a", "b", "c", "d"]);
  assert.deepEqual(order("c"), ["c", "d", "a", "b"]);
  assert.deepEqual(order("d"), ["d", "a", "b", "c"]);
  assert.deepEqual(order("elsewhere"), ["a", "b", "c", "d"]);
  assert.deepEqual(order(null), ["a", "b", "c", "d"]);
});

test("only a side with hidden members fades, and never the current member", () => {
  const fades = (count, before, after, current = -1) => Array.from({ length: count }, (_, index) => memberFade(index, count, before, after, index === current));
  assert.deepEqual(fades(5, false, false), [null, null, null, null, null]);
  assert.deepEqual(fades(5, false, true), [null, null, null, "near", "end"]);
  assert.deepEqual(fades(5, true, false), ["start", "near", null, null, null]);
  assert.deepEqual(fades(5, true, true), ["start", "near", null, "near", "end"]);
  assert.deepEqual(fades(5, true, true, 0), [null, "near", null, "near", "end"]);
  assert.deepEqual(fades(5, false, true, 4), [null, null, null, "near", null]);
  assert.deepEqual(fades(1, true, true), ["start"]);
});

test("availability separates not installed, not enabled and unsupported versions", () => {
  environment();
  const modules = new Map();
  game.modules = modules;
  assert.equal(carouselAvailability(), "notInstalled");
  modules.set("combat-tracker-dock", { active: false });
  assert.equal(carouselAvailability(), "notEnabled");
  modules.set("combat-tracker-dock", { active: true });
  assert.equal(carouselAvailability(), "unsupported");
  const method = () => {};
  CONFIG.combatTrackerDock = { CombatDock: { prototype: { updateOrder: method, autosize: method, centerCurrentCombatant: method } } };
  assert.equal(carouselAvailability(), "unsupported");
  CONFIG.combatTrackerDock.CombatDock.prototype.animateOrder = method;
  assert.equal(carouselAvailability(), "available");
});

test("nothing registers without an active Carousel, or with an unsupported one", () => {
  environment();
  const modules = new Map([["lib-wrapper", { active: true }]]);
  game.modules = modules;
  let registered = 0;
  globalThis.libWrapper = { register: () => { registered += 1; } };
  assert.equal(registerCarouselSquads(), false);
  modules.set("combat-tracker-dock", { active: true });
  assert.equal(registerCarouselSquads(), false);
  assert.equal(registered, 0);
  delete globalThis.libWrapper;
});

test("a paused 1064 by 849 player keeps both stack arrows and the active portrait clear", async () => {
  const {stackCapacity} = await import("../scripts/carousel-squads.js");
  // Original card bottom 87.5, pause banner top 340.5. Three portraits ran to 402.5.
  const result = stackCapacity(340.5 - 87.5, 87.5, 17.5, 3);
  assert.deepEqual(result, {full:2, scrolling:2});
  assert.ok(105 + 88 + 2 * 18 + 4 * 4 <= 253);
  assert.equal(squadWindowStart(5, 4, 0, result.scrolling, true), 3);
});

test("short stacks keep their last member without buttons and long stacks reserve CSS minimums", async () => {
  const {stackCapacity} = await import("../scripts/carousel-squads.js");
  assert.deepEqual(stackCapacity(302, 87.5, 17.5, 3), {full:3, scrolling:2});
  assert.deepEqual(stackCapacity(120, 30, 9, 5), {full:3, scrolling:2});
  assert.deepEqual(stackCapacity(900, 70, 21, 3), {full:3, scrolling:3});
  assert.deepEqual(stackCapacity(0, 70, 21, 3), {full:1, scrolling:1});
});

test("5.1.1 only combines repeated layout calls inside a marked batch and keeps every portrait", async () => {
  environment();
  const {registerDockBatch}=await import("../scripts/carousel-squads.js");
  const wrappers=new Map();
  game.modules=new Map([["combat-tracker-dock",{version:"5.1.0"}]]);
  CONFIG.combatTrackerDock={CombatDock:class {updateCombatant(){} reconcileCombatants(){}}};
  globalThis.libWrapper={register(_m,path,fn,mode){wrappers.set(path,{fn,mode});}};
  registerDockBatch("dock");
  assert.equal(wrappers.size,0);
  game.modules.get("combat-tracker-dock").version="5.1.1";
  registerDockBatch("dock");
  const update=wrappers.get("dock.updateCombatant"), reconcile=wrappers.get("dock.reconcileCombatants");
  assert.equal(update.mode,"WRAPPER");
  assert.equal(reconcile.mode,"MIXED");
  const dock={combat:{},element:{isConnected:true}};
  let calls=0, portraits=0;
  const layout=()=>{ calls++; };
  const apply=(options,include=null)=>update.fn.call(dock,()=>{
    portraits++;
    reconcile.fn.call(dock,layout,include);
  },{combat:dock.combat},{initiative:12},options);
  const opts={sciGroupInitiative:true,sciInitiativeBatch:"one"};
  for(let i=0;i<60;i++)apply(opts);
  assert.deepEqual([portraits,calls],[60,1]);
  apply(opts,{});
  apply({});
  apply({...opts,sciInitiativeBatch:"two"});
  reconcile.fn.call(dock,layout);
  assert.equal(calls,5);
  await Promise.resolve();
  apply({...opts,sciInitiativeBatch:"two"});
  assert.equal(calls,6);
  delete globalThis.libWrapper;
});

test("Carousel portrait order follows the filtered native list even when the visible cards rotate", async () => {
  const { portraitsInTurnOrder } = await import("../scripts/carousel-squads.js");
  const turns = [{}, {}, {}, {}];
  const dock = { combat: { turns }, portraits: [0, 2, 3].map(i => ({ combatant: turns[i] })) };
  assert.equal(portraitsInTurnOrder(dock), true);
  dock.portraits.unshift(dock.portraits.pop());
  assert.equal(portraitsInTurnOrder(dock), false);
  dock.portraits = [{ combatant: {} }];
  assert.equal(portraitsInTurnOrder(dock), false);
});

test("only a marked native squad roll combines identical 5.1.1 layouts within the same update", async () => {
  environment();
  const { registerDockBatch } = await import("../scripts/carousel-squads.js");
  const { GroupManager } = await import("../scripts/group-manager.js");
  const wrappers = new Map();
  const oldWrapper = globalThis.libWrapper;
  const previous = Hooks.on;
  let pre;
  Hooks.on = (event, fn) => { if (event === "preUpdateCombatant") pre = fn; };
  game.modules = new Map([["combat-tracker-dock", { version: "5.1.1" }]]);
  CONFIG.combatTrackerDock = { CombatDock: class { updateCombatant() {} reconcileCombatants() {} } };
  globalThis.libWrapper = { register(_module, path, fn) { wrappers.set(path, fn); } };
  const encounter = { id: "test", getFlag: (_m, key) => key === "groups.a" && {} };
  const member = { combat: encounter, getFlag: () => "a" };
  try {
    registerDockBatch("dock");
    const dock = { combat: encounter, element: { isConnected: true } };
    const update = wrappers.get("dock.updateCombatant");
    const reconcile = wrappers.get("dock.reconcileCombatants");
    let layouts = 0, portraits = 0;
    const invoke = (options, changes = { _id: "m", initiative: 10, _stats: {} }) =>
      update.call(dock, () => {
        portraits++;
        reconcile.call(dock, () => { layouts++; }, null);
        return "rendered";
      }, member, changes, options);

    const options = {};
    pre(member, { initiative: 10 }, options);
    assert.deepEqual(options, {});
    GroupManager.setBulkRollInProgress(encounter, true);
    pre({ ...member, getFlag: () => "ungrouped" }, { initiative: 10 }, options);
    pre(member, { initiative: null }, options);
    assert.deepEqual(options, {});
    pre(member, { initiative: 10 }, options);
    assert.deepEqual(options, { sciDockNativeCombat: encounter.id });
    GroupManager.setBulkRollInProgress(encounter, false);

    for (let i = 0; i < 150; i++) assert.equal(invoke(options), "rendered");
    assert.deepEqual([portraits, layouts], [150, 1]);
    const other = { ...options };
    invoke(other); invoke(other);
    assert.equal(layouts, 2);
    invoke(other, { initiative: 5, defeated: true });
    invoke(other, { initiative: 5, hidden: false });
    invoke(other, { initiative: null });
    invoke({ sciDockNativeCombat: "another" });
    invoke({});
    assert.equal(layouts, 7);
    await Promise.resolve();
    invoke(other);
    assert.equal(layouts, 8);
  } finally {
    GroupManager.setBulkRollInProgress(encounter, false);
    Hooks.on = previous;
    globalThis.libWrapper = oldWrapper;
  }
});
