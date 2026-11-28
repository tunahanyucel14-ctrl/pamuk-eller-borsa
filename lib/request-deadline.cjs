"use strict";

function remainingRequestTime(startedAt, budgetMs, safetyMs = 3000, now = Date.now()) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(budgetMs) || !Number.isFinite(safetyMs) || !Number.isFinite(now) ||
      budgetMs <= 0 || safetyMs < 0) {
    throw new RangeError("Request deadline values must be finite and the budget must be positive.");
  }
  return Math.max(0, Math.floor(budgetMs - Math.max(0, now - startedAt) - safetyMs));
}

module.exports = { remainingRequestTime };
