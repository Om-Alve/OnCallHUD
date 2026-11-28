export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ReservationRequest {
  sku: string;
  quantity: number;
}

export function parseReservationRequest(body: unknown): Parsed<ReservationRequest> {
  if (!isRecord(body)) return { ok: false, error: "body must be a JSON object" };
  const { sku, quantity = 1 } = body;
  if (typeof sku !== "string" || sku.trim().length === 0) {
    return { ok: false, error: "sku must be a non-empty string" };
  }
  if (!Number.isInteger(quantity)) return { ok: false, error: "quantity must be an integer" };
  return { ok: true, value: { sku, quantity: quantity as number } };
}
