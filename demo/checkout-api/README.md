# checkout-api

Cart and checkout pricing service. Carts live in memory; prices are integer cents.

## Run

Requires Node 22.18 or newer, which runs the TypeScript sources directly.

```sh
npm ci
npm start          # PORT defaults to 3000
npm test
npm run typecheck
```

Set `SENTRY_DSN` to report errors to Sentry. `SENTRY_ENVIRONMENT` defaults to `production`.

## API

| Method | Path | Body |
| --- | --- | --- |
| GET | `/healthz` | |
| POST | `/carts` | `{ currency? }`; `USD`, `EUR` or `GBP`, `USD` when the request names none |
| GET | `/carts/:id` | |
| POST | `/carts/:id/items` | `{ sku, name, price, quantity? }` |
| PATCH | `/carts/:id/items/:sku` | `{ quantity }`; 0 removes the line |
| POST | `/checkout` | `{ cartId, discountCode? }` |

Discount codes: `SAVE10` (10% off), `FLAT5` ($5 off), `FREESHIP`. Shipping is $6.99 below $75
and free from $75. Tax is 8.25%. A cart in `EUR` pays 21% VAT in its place, and one in `GBP` 20%.
