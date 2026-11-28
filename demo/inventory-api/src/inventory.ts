import { randomUUID } from "node:crypto";

export interface Reservation {
  id: string;
  sku: string;
  /** One hold per reserved unit. */
  holds: string[];
}

export interface StockLevel {
  sku: string;
  available: number;
  reserved: number;
}

export class OutOfStock extends Error {
  constructor(sku: string, available: number, requested: number) {
    super(`${sku}: ${requested} requested, ${available} available`);
    this.name = "OutOfStock";
  }
}

const OPENING_STOCK: Record<string, number> = {
  "MUG-01": 120,
  "TEA-12": 40,
  "TIN-07": 0,
};

export class Inventory {
  #available = new Map(Object.entries(OPENING_STOCK));
  #reservations = new Map<string, Reservation>();

  level(sku: string): StockLevel | undefined {
    const available = this.#available.get(sku);
    if (available === undefined) return undefined;
    let reserved = 0;
    for (const reservation of this.#reservations.values()) {
      if (reservation.sku === sku) reserved += reservation.holds.length;
    }
    return { sku, available, reserved };
  }

  /** Holds `quantity` units of `sku`, one hold a unit, until the reservation is released. */
  reserveStock(sku: string, quantity: number): Reservation {
    const available = this.#available.get(sku) ?? 0;
    if (quantity > available) throw new OutOfStock(sku, available, quantity);
    const holds = new Array<string>(quantity)
      .fill(sku)
      .map((unit, index) => `${unit}#${available - index}`);
    const reservation: Reservation = { id: randomUUID(), sku, holds };
    this.#available.set(sku, available - quantity);
    this.#reservations.set(reservation.id, reservation);
    return reservation;
  }

  /** Puts a reservation's units back on the shelf. */
  release(id: string): Reservation | undefined {
    const reservation = this.#reservations.get(id);
    if (!reservation) return undefined;
    this.#reservations.delete(id);
    const available = this.#available.get(reservation.sku) ?? 0;
    this.#available.set(reservation.sku, available + reservation.holds.length);
    return reservation;
  }
}
