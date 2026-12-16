import assert from "node:assert/strict";
import { test } from "node:test";
import { demoPage, savedDemo } from "../lib/demo.ts";

test("Pages opens the map at the root and accepts directory URLs", () => {
  assert.equal(demoPage("/"), "/monitoring");
  assert.equal(demoPage("/simulator/"), "/simulator");
  assert.equal(demoPage("/trips"), "/trips");
});

test("Pages restores the selected package and falls back when a deployment replaces it", async (t) => {
  const overview = "a".repeat(64);
  const fleet = "b".repeat(64);
  const routes = { "surgut-showcase": overview, "surgut-100": fleet };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/runs/index.json")) return Response.json(routes);
    const id = Object.values(routes).find(key => url.endsWith("/runs/" + key + "/run.json"));
    assert.ok(id);
    return Response.json({ run_id: id, mode: "computed" });
  });
  const signal = new AbortController().signal;
  assert.equal((await savedDemo("surgut-100", undefined, signal)).run_id, fleet);
  assert.equal((await savedDemo("surgut-showcase", fleet, signal)).run_id, fleet);
  assert.equal((await savedDemo("surgut-showcase", "c".repeat(64), signal)).run_id, overview);
  await assert.rejects(savedDemo("local", undefined, signal), /готовых сценариев/);
});
