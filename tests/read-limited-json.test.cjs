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
});
