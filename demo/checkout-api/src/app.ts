import express, { type ErrorRequestHandler, type Express } from "express";
import pkg from "../package.json" with { type: "json" };
import { CartStore, cartCurrency } from "./carts.ts";
import { findDiscount, priceCart } from "./checkout.ts";
import { parseCheckoutRequest, parseLineItem, parseQuantity } from "./validation.ts";

const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = typeof err?.status === "number" ? err.status : 500;
  if (status < 500) {
    res.status(status).json({ error: "malformed request body" });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "internal server error" });
};

export function createApp(store = new CartStore()): Express {
  const app = express();
  app.use(express.json());

  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok", version: pkg.version });
  });

  app.post("/carts", (req, res) => {
    const currency = cartCurrency(req.body);
    if (!currency) {
      res.status(400).json({ error: "currency must be USD, EUR or GBP" });
      return;
    }
    res.status(201).json(store.create(currency));
  });

  app.get("/carts/:id", (req, res) => {
    const cart = store.get(req.params.id);
    if (!cart) {
      res.status(404).json({ error: "cart not found" });
      return;
    }
    res.json(cart);
  });

  app.post("/carts/:id/items", (req, res) => {
    const cart = store.get(req.params.id);
    if (!cart) {
      res.status(404).json({ error: "cart not found" });
      return;
    }
    const item = parseLineItem(req.body);
    if (!item.ok) {
      res.status(400).json({ error: item.error });
      return;
    }
    res.status(201).json(store.addItem(cart, item.value));
  });

  app.patch("/carts/:id/items/:sku", (req, res) => {
    const cart = store.get(req.params.id);
    if (!cart) {
      res.status(404).json({ error: "cart not found" });
      return;
    }
    const quantity = parseQuantity(req.body);
    if (!quantity.ok) {
      res.status(400).json({ error: quantity.error });
      return;
    }
    res.json(store.setQuantity(cart, req.params.sku, quantity.value));
  });

  app.post("/checkout", (req, res) => {
    const request = parseCheckoutRequest(req.body);
    if (!request.ok) {
      res.status(400).json({ error: request.error });
      return;
    }
    const cart = store.get(request.value.cartId);
    if (!cart) {
      res.status(404).json({ error: "cart not found" });
      return;
    }
    const { discountCode } = request.value;
    const discount = discountCode === undefined ? undefined : findDiscount(discountCode);
    if (discountCode !== undefined && !discount) {
      res.status(400).json({ error: `unknown discount code ${discountCode}` });
      return;
    }
    res.json(priceCart(cart, discount));
  });

  app.use(handleError);
  return app;
}
