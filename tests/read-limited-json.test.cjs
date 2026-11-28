const test = require("node:test");
const assert = require("node:assert/strict");
const { readLimitedJson } = require("../lib/read-limited-json.cjs");

function streamRequest(chunks, headers = {}) {
  return new Request("https://pamuk-eller.test/api", {
    method: "POST",
    headers,
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }),
    duplex: "half",
  });
}

test("parses a valid JSON body when Content-Length is absent", async () => {
  const request = streamRequest(['{"message":"merhaba"}']);
  assert.deepEqual(await readLimitedJson(request, 100), {
    ok: true,
    value: { message: "merhaba" },
  });
});

test("rejects an oversized streamed body without Content-Length", async () => {
  const request = streamRequest(['{"message":"', "x".repeat(200), '"}']);
  assert.deepEqual(await readLimitedJson(request, 64), {
    ok: false,
    reason: "too_large",
  });
});

test("rejects a declared oversized body before parsing", async () => {
  const request = streamRequest(['{"ok":true}'], { "content-length": "1000" });
  assert.deepEqual(await readLimitedJson(request, 10), {
    ok: false,
    reason: "too_large",
  });
});

test("rejects malformed JSON and invalid UTF-8", async () => {
  assert.deepEqual(await readLimitedJson(streamRequest(["{broken"]), 100), {
    ok: false,
    reason: "invalid_json",
  });
  const invalidUtf8 = new Request("https://pamuk-eller.test/api", {
    method: "POST",
    body: new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array([0xc3, 0x28])); controller.close(); },
    }),
    duplex: "half",
  });
  assert.deepEqual(await readLimitedJson(invalidUtf8, 100), {
    ok: false,
    reason: "invalid_json",
  });
});

test("AI, bank statement and receipt routes enforce the streamed request limit", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "..");
  for (const route of [
    "app/api/assistant/route.ts",
    "app/api/statement/route.ts",
    "app/api/statement-local/route.ts",
    "app/api/receipt/route.ts",
  ]) {
    const source = fs.readFileSync(path.join(root, route), "utf8");
    assert.match(source, /readLimitedJson/);
    assert.doesNotMatch(source, /request\.json\(\)/);
  }
});
