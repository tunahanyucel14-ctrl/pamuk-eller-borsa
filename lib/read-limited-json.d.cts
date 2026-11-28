export type LimitedJsonResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "too_large" | "invalid_json" };

export function readLimitedJson<T = unknown>(
  request: Request,
  maxBytes: number,
): Promise<LimitedJsonResult<T>>;
