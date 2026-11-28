const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { remainingRequestTime } = require("../lib/request-deadline.cjs");

test("reserves safety time inside the route execution budget", () => {
  assert.equal(remainingRequestTime(1000, 60_000, 5_000, 1000), 55_000);
  assert.equal(remainingRequestTime(1000, 60_000, 5_000, 11_000), 45_000);
  assert.equal(remainingRequestTime(1000, 60_000, 5_000, 56_000), 0);
});

test("does not extend the deadline when the clock is earlier than the start", () => {
  assert.equal(remainingRequestTime(10_000, 60_000, 5_000, 9_000), 55_000);
});

test("rejects invalid deadline inputs", () => {
  assert.throws(() => remainingRequestTime(0, 0), RangeError);
  assert.throws(() => remainingRequestTime(0, 60_000, -1), RangeError);
});

test("assistant route passes only its remaining execution budget to the AI gateway", () => {
  const route = fs.readFileSync(path.join(__dirname, "../app/api/assistant/route.ts"), "utf8");
  assert.match(route, /const routeStartedAt = Date\.now\(\)/);
  assert.match(route, /remainingRequestTime\(routeStartedAt, 60_000, 5_000\)/);
  assert.match(route, /postAiRequest\(request, "\/v1\/chat\/completions"[\s\S]*?aiTimeoutMs/);
});
