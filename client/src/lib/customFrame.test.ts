import { describe, expect, it } from "vitest";
import { findSlots } from "./frameSlots";
import { orderBody, parseRupiah, saleProblem, saleTotal, type SaleForm } from "./customFrameSale";
import { computeTotals, customFrameOf, kioskPortionOf, priceCart, settlePayment, type Catalog } from "../../../server/lib/pos";

const W = 400, H = 600;
type Rect = { x: number; y: number; w: number; h: number };

/** An opaque white design with painted windows. */
function design(windows: Rect[], paint: [number, number, number, number]) {
  const px = new Uint8ClampedArray(W * H * 4).fill(255);
  for (const r of windows) {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) px.set(paint, (y * W + x) * 4);
  }
  return px;
}

describe("findSlots", () => {
  it("finds green windows in reading order and punches them out", () => {
    const px = design([{ x: 40, y: 320, w: 320, h: 200 }, { x: 40, y: 40, w: 320, h: 200 }], [0, 255, 0, 255]);
    const { slots, usedGreen } = findSlots(px, W, H);
    expect(usedGreen).toBe(true);
    expect(slots).toHaveLength(2);
    expect(slots[0].y).toBeLessThan(slots[1].y);
    expect(slots[0].x).toBeCloseTo(0.1, 1);
    expect(slots[0].w).toBeCloseTo(0.8, 1);
    expect(px[(100 * W + 100) * 4 + 3]).toBe(0); // inside a window: transparent now
    expect(px[3]).toBe(255); // the design itself stays opaque
  });

  it("also takes windows that are already transparent, side by side from left to right", () => {
    const { slots, usedGreen } = findSlots(design([{ x: 220, y: 60, w: 150, h: 200 }, { x: 30, y: 60, w: 150, h: 200 }], [0, 0, 0, 0]), W, H);
    expect(usedGreen).toBe(false);
    expect(slots.map((s) => s.x < 0.5)).toEqual([true, false]);
  });

  it("ignores specks, and finds nothing in a design without windows", () => {
    expect(findSlots(design([{ x: 10, y: 10, w: 12, h: 12 }], [0, 255, 0, 255]), W, H).slots).toEqual([]);
    expect(findSlots(design([], [0, 0, 0, 0]), W, H).slots).toEqual([]);
  });

  it("does not treat a dull or bluish green as a window", () => {
    expect(findSlots(design([{ x: 40, y: 40, w: 320, h: 200 }], [60, 130, 90, 255]), W, H).slots).toEqual([]);
  });
});

const form: SaleForm = { frameId: "f1", packageId: "p1", method: "cash", cashReceived: "Rp 100.000", customerName: "  Rina ", customerWhatsapp: "" };

describe("selling a custom frame", () => {
  const catalog: Catalog = { packages: new Map([["p1", { name: "Paket", price: 30000 }]]), prints: new Map(), products: new Map(), frames: new Map([["f1", { name: "Frame", price: 35000 }]]) };

  it("adds up and reads typed money", () => {
    expect(saleTotal(30000, 35000)).toBe(65000);
    expect(parseRupiah("Rp 100.000")).toBe(100000);
    expect(parseRupiah("")).toBe(0);
  });

  it("holds back an incomplete sale", () => {
    expect(saleProblem({ ...form, packageId: "" }, 65000)).toMatch(/paket/);
    expect(saleProblem({ ...form, cashReceived: "60000" }, 65000)).toMatch(/kurang/);
    expect(saleProblem({ ...form, method: "qris", cashReceived: "" }, 65000)).toBeNull();
    expect(saleProblem(form, 65000)).toBeNull();
  });

  it("sends a cart the server's own Kasir rules accept: frame bound, voucher covering only the package", () => {
    const body = orderBody(form);
    const items = priceCart(body.items as never, catalog);
    const totals = computeTotals(items, body.discount);
    expect(totals.total).toBe(saleTotal(30000, 35000));
    expect(customFrameOf(items)).toEqual({ frameId: "f1" });
    expect(kioskPortionOf(items, totals.discount)).toBe(30000);
    expect(settlePayment(body.paymentMethod, totals.total, body.cashReceived).change).toBe(35000);
    expect(body.customerName).toBe("Rina");
    expect(orderBody({ ...form, method: "transfer" }).cashReceived).toBeNull();
  });
});
