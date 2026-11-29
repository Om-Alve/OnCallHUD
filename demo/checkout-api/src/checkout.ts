// All amounts are integer cents.

export interface LineItem {
  sku: string;
  name: string;
  price: number;
  quantity: number;
}

export type Currency = "USD" | "EUR" | "GBP";

export interface Cart {
  id: string;
  currency: Currency;
  items: LineItem[];
}

export type Discount =
  | { code: string; kind: "percent"; percent: number }
  | { code: string; kind: "fixed"; amount: number }
  | { code: string; kind: "free_shipping" };

export interface OrderSummary {
  cartId: string;
  currency: Currency;
  itemCount: number;
  subtotal: number;
  promotion: number;
  discount: number;
  shipping: number;
  tax: number;
  total: number;
}

export const FREE_SHIPPING_THRESHOLD = 7500;
export const FLAT_SHIPPING = 699;
export const TAX_RATE_BASIS_POINTS = 825;
export const FIRST_ITEM_PROMO_MIN_PRICE = 5000;
export const FIRST_ITEM_PROMO_PERCENT = 10;

const DISCOUNTS: Discount[] = [
  { code: "SAVE10", kind: "percent", percent: 10 },
  { code: "FLAT5", kind: "fixed", amount: 500 },
  { code: "FREESHIP", kind: "free_shipping" },
];

export function findDiscount(code: string): Discount | undefined {
  const normalized = code.trim().toUpperCase();
  return DISCOUNTS.find((discount) => discount.code === normalized);
}

export function subtotal(items: LineItem[]): number {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function discountAmount(amount: number, discount: Discount | undefined): number {
  if (discount?.kind === "percent") return Math.round((amount * discount.percent) / 100);
  if (discount?.kind === "fixed") return Math.min(discount.amount, amount);
  return 0;
}

export function shipping(amount: number, discount: Discount | undefined): number {
  if (discount?.kind === "free_shipping") return 0;
  return amount >= FREE_SHIPPING_THRESHOLD ? 0 : FLAT_SHIPPING;
}

/** What a cart pays in tax: US sales tax, or VAT when it is priced in EUR or GBP. */
export const TAXES: Record<Currency, { name: string; basisPoints: number }> = {
  USD: { name: "Sales tax", basisPoints: TAX_RATE_BASIS_POINTS },
  EUR: { name: "VAT", basisPoints: 2100 },
  GBP: { name: "VAT", basisPoints: 2000 },
};

export function isCurrency(code: string): code is Currency {
  return Object.hasOwn(TAXES, code);
}

export function tax(amount: number, currency: Currency): number {
  return Math.round((amount * TAXES[currency].basisPoints) / 10_000);
}

export function firstItemPromotion(cart: Cart): number {
  const first = cart.items[0];
  if (first.price < FIRST_ITEM_PROMO_MIN_PRICE) return 0;
  return Math.round((first.price * FIRST_ITEM_PROMO_PERCENT) / 100);
}

export function priceCart(cart: Cart, discount?: Discount): OrderSummary {
  const itemsSubtotal = subtotal(cart.items);
  const promotion = firstItemPromotion(cart);
  const discounted = discountAmount(itemsSubtotal - promotion, discount);
  const taxable = itemsSubtotal - promotion - discounted;
  const shippingCost = shipping(taxable, discount);
  const taxAmount = tax(taxable, cart.currency);

  return {
    cartId: cart.id,
    currency: cart.currency,
    itemCount: cart.items.reduce((count, item) => count + item.quantity, 0),
    subtotal: itemsSubtotal,
    promotion,
    discount: discounted,
    shipping: shippingCost,
    tax: taxAmount,
    total: taxable + shippingCost + taxAmount,
  };
}
