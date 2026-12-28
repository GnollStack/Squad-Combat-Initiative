import assert from "node:assert/strict";
import test from "node:test";
import { collectContracts } from "../tools/contract-snapshot.mjs";
await collectContracts();
const { registerDiagnostics } = await import("../scripts/diagnostics.js");
const smoke = args => registerDiagnostics({}).actions.runSmokeTests(args);

test("smoke diagnostics correlate concurrent failures and respect the GM gate", async t => {
  const previous = globalThis.game;
  const previousCanvas = globalThis.canvas;
  globalThis.canvas = { scene: null };
  const events = [];
  t.mock.method(console, "info", message => events.push(message));
  let reads = 0;
  globalThis.game = {
    user: { isGM: true, active: true },
    settings: { get: (_, key) => key === "enableMcpDiagnostics" },
    i18n: { localize: key => key },
    socket: { on() {} },
    // A real exception inside the read-only smoke inventory, isolated to this test.
    get actors() { reads++; throw Error("inventory unavailable"); }
  };
  try {
    const ids = ["smoke_A-1", "smoke_B-2"];
    const replies = await Promise.all(ids.map(runId => smoke({ runId })));
    assert.equal(reads, 2);
    for (const [i, reply] of replies.entries()) {
      assert.equal(reply.runId, ids[i]);
      assert.equal(reply.success, false);
      assert.ok(reply.errors.length);
      assert.ok(events.includes("squad-combat-initiative | runSmokeTests | " + ids[i] + " | failed"));
    }
    for (const runId of ["bad/id", "x".repeat(81), "", null, 4]) {
      const reply = await smoke({ runId });
      assert.equal(reply.success, false);
      assert.equal(reply.runId, undefined);
    }
    game.user.isGM = false;
    const denied = await smoke({ runId: "denied" }).catch(() => ({ success: false }));
    assert.equal(denied.success, false);
    assert.equal(denied.runId, undefined);
    assert.equal(reads, 2);
    assert.equal(events.length, 2);
  } finally {
    globalThis.game = previous;
    globalThis.canvas = previousCanvas;
  }
});
