"use strict";

const { readJsonLimited } = require("./limited-json-body.cjs");

/**
 * Adapter that gives the AI/statement/receipt routes one consistent result
 * shape while reusing the application's canonical streamed JSON reader.
 */
async function readLimitedJson(request, maxBytes) {
  const result = await readJsonLimited(request, maxBytes);
  if (result.ok) return { ok: true, value: result.value };
  return { ok: false, reason: result.tooLarge ? "too_large" : "invalid_json" };
}

module.exports = { readLimitedJson };
