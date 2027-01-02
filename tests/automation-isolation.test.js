import test from "node:test";
import assert from "node:assert/strict";
import { environment } from "./fixtures.js";

environment();
const { isolateFixtureClock, fixtureSettings } = await import("../scripts/diagnostics-automation.js");

test("only this GM's marked automation combat can suppress the shared clock delta", () => {
  const marker = { worldId: game.world.id, sceneId: "scene", runId: "run", action: "runAutomation",
    createdAt: "stamp", fixtureName: "SCI-MCP-FIXTURE run" };
  const combat = { scene: { id: "scene" }, name: marker.fixtureName, getFlag: () => marker };
  const user = game.user.id;
  const options = { worldTime: { delta: 6, other: 7 }, direction: 1 };
  for (const doc of [ { ...combat, getFlag: () => null }, { ...combat, name: "unmarked" },
    { ...combat, scene: { id: "other" } }, ...["createdAt", "worldId", "action", "runId"].map(key =>
      ({ ...combat, getFlag: () => ({ ...marker, [key]: "another" }) })) ]) {
    isolateFixtureClock(doc, options, user, marker);
    assert.equal(options.worldTime.delta, 6);
  }
  isolateFixtureClock(combat, options, "another", marker);
  assert.equal(options.worldTime.delta, 6);
  isolateFixtureClock(combat, options, user, marker);
  assert.deepEqual(options, { worldTime: { delta: 0, other: 7 }, direction: 1 });
});

function fakeSettings() {
  const settings = new Map(["sci.fresh", "sci.existing", "dnd5e.other"].map(key => [key, {scope: "world"}]));
  const docs = new Map([["sci.existing", {id:"original", value: false}]]);
  const store = {
    settings,
    get(namespace, key) {
      const name = namespace + "." + key;
      return { key: name, value: false, ...docs.get(name), async delete(){ docs.delete(name); } };
    },
    async set(namespace, key, value) {
      const name = namespace + "." + key;
      docs.set(name, {id:docs.get(name)?.id ?? "new", value});
      return store.get(namespace, key);
    },
  };
  return { docs, store };
}

test("restore absent defaults even after a nested reset, preserving pre-existing IDs", async () => {
  const {docs, store} = fakeSettings();
  const s = fixtureSettings(store);
  await s.set("sci", "fresh", false);
  assert.equal(docs.size, 1);
  await s.set("sci", "fresh", true);
  await s.set("sci", "fresh", false);
  await s.set("sci", "existing", true);
  await s.set("dnd5e", "other", true);
  await s.restore();
  assert.deepEqual([...docs], [["sci.existing", {id:"original", value:false}]]);
});

test("replacement and intervening writes survive, unrelated restoration still runs", async () => {
  for (const change of [{id:"other", value:true}, {id:"new", value:false}]) {
    const {docs, store} = fakeSettings();
    const s = fixtureSettings(store);
    await s.set("sci", "existing", true);
    await s.set("sci", "fresh", true);
    docs.set("sci.fresh", change);
    await assert.rejects(s.set("sci", "fresh", false), /changed/);
    await assert.rejects(s.restore(), /outside/);
    assert.deepEqual(docs.get("sci.fresh"), change);
    assert.equal(docs.get("sci.existing").value, false);
  }
});

test("an unknown storage scope or refused deletion never passes", async () => {
  const {store} = fakeSettings();
  const s = fixtureSettings(store);
  await assert.rejects(s.set("sci", "missing", true), /Unexpected/);
  const get = store.get;
  store.get = (...args) => ({...get(...args), async delete() {}});
  await s.set("sci", "fresh", true);
  await assert.rejects(s.restore(), /storage differs/);
});

test("a real form save and a partial submit remain attributable to the original records", async () => {
  for (const partial of [true, false]) {
    const {docs, store} = fakeSettings();
    const s = fixtureSettings(store);
    await s.set("sci", "existing", true);
    const submit = s.submit("sci", {fresh:true, existing:false}, async () => {
      await store.set("sci", "fresh", true);
      if (partial) throw Error("interrupted");
      await store.set("sci", "existing", false);
    });
    if (partial) await assert.rejects(submit,/interrupted/);
    else await submit;
    await s.restore();
    assert.deepEqual([...docs], [["sci.existing", {id:"original", value:false}]]);
  }
});

test("form save refuses a replacement ID even when the submitted value matches", async () => {
  const {docs, store} = fakeSettings();
  const s = fixtureSettings(store);
  await assert.rejects(s.submit("sci", {existing:true}, async () => {
    docs.set("sci.existing", {id:"other",value:true});
  }),/Unexpected form changes/);
  await s.restore();
  assert.equal(docs.get("sci.existing").id, "other");
});

const { comparisonSummary, withPriorComparisons } = await import("../scripts/diagnostics-automation.js");

function peers(status = "passed") {
  return { status, assertions: [], missingClients: [],
    clientSnapshots: [true, false].map((isGM, i) => ({ user: { id: String(i), isGM }, localUi: { trackerCards: [] } })) };
}

test("the last large comparison cannot overwrite earlier missing or failed clients", () => {
  for (const status of ["failed", "inconclusive"]) {
    const final = peers();
    const first = comparisonSummary("tracker", peers(status));
    const result = withPriorComparisons(final, [first]);
    assert.equal(result.status, status);
    assert.equal(result.success, false);
    assert.deepEqual(result.assertions.map(a => a.status), [status, "passed"]);
    assert.equal(final.status, "passed");
    assert.deepEqual(final.assertions, []);
    assert.equal(result.clientSnapshots, final.clientSnapshots);
  }
});

test("before and after pin require both roles and their actual sidebar snapshots", () => {
  const before = peers(), after = peers();
  delete before.clientSnapshots[0].localUi.trackerCards;
  after.clientSnapshots.pop();
  const stages = [comparisonSummary("before pin", before, true), comparisonSummary("after pin", after, true)];
  const result = withPriorComparisons(peers(), stages);
  assert.equal(result.status, "inconclusive");
  assert.deepEqual(stages.map(s => [s.assistant, s.player]), [[false,true], [true,false]]);
  assert.equal(JSON.stringify(stages).includes("clientSnapshots"), false);
  assert.equal(withPriorComparisons(peers(), [comparisonSummary("tracker", peers())]).status, "passed");
  assert.equal(withPriorComparisons(null, stages).status, "inconclusive");
  const missing = peers();
  missing.missingClients.push({id:"other"});
  assert.equal(comparisonSummary("tracker", missing).status, "inconclusive");
  assert.equal(withPriorComparisons(peers("failed"), stages).status, "failed");
});
