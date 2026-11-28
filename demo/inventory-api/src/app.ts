import express, { type ErrorRequestHandler, type Express } from "express";
import pkg from "../package.json" with { type: "json" };
import { Inventory, OutOfStock } from "./inventory.ts";
import { parseReservationRequest } from "./validation.ts";

const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = typeof err?.status === "number" ? err.status : 500;
  if (status < 500) {
    res.status(status).json({ error: "malformed request body" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "internal server error" });
};

export function createApp(inventory = new Inventory()): Express {
  const app = express();
  app.use(express.json());

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", version: pkg.version });
  });

  app.get("/stock/:sku", (req, res) => {
    const level = inventory.level(req.params.sku);
    if (!level) {
      res.status(404).json({ error: "unknown sku" });
      return;
    }
    res.json(level);
  });

  app.post("/reservations", (req, res) => {
    const request = parseReservationRequest(req.body);
    if (!request.ok) {
      res.status(400).json({ error: request.error });
      return;
    }
    const { sku, quantity } = request.value;
    if (!inventory.level(sku)) {
      res.status(404).json({ error: "unknown sku" });
      return;
    }
    try {
      res.status(201).json(inventory.reserveStock(sku, quantity));
    } catch (error) {
      if (!(error instanceof OutOfStock)) throw error;
      res.status(409).json({ error: error.message });
    }
  });

  app.delete("/reservations/:id", (req, res) => {
    const released = inventory.release(req.params.id);
    if (!released) {
      res.status(404).json({ error: "reservation not found" });
      return;
    }
    res.json(released);
  });

  app.use(handleError);
  return app;
}
