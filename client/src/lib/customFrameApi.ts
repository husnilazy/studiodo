import { request } from "./api";
import type { orderBody } from "./customFrameSale";

/** Templates in this category are made for one customer (see server/lib/pos.ts): hidden from the kiosk picker, sold by voucher. */
export const CUSTOM_FRAME_CATEGORY = "__custom";

export interface ManagedCustomFrame {
  id: string;
  name: string;
  customerName: string | null;
  price: string | number | null;
  imageUrl: string | null;
  orientation: string;
  active: boolean;
  slotCount: number;
  category: string;
}

export interface CashierCatalog {
  packages: { id: string; name: string; price: number; photoCount: number }[];
  shift: { id: string; cashierName: string; openedAt: string } | null;
}

export interface CashierOrder {
  orderNumber: string;
  total: number;
  changeGiven: number | null;
  paymentMethod: string;
  kioskVoucherCode: string | null;
}

export const customFrameApi = {
  list: async () => ((await request<ManagedCustomFrame[]>("/frames/manage")) ?? []).filter((f) => f.category === CUSTOM_FRAME_CATEGORY),
  create: (frame: { name: string; customerName: string; price: number; imageDataUrl: string; slots: unknown[]; canvasWidth: number; canvasHeight: number; orientation: string }) => {
    const { imageDataUrl, ...rest } = frame;
    return request("/frames", { method: "POST", body: JSON.stringify({ ...rest, frameImageUrl: imageDataUrl, category: CUSTOM_FRAME_CATEGORY, style: "Custom frame", outputPreset: "4r" }) });
  },
  update: (id: string, patch: { name?: string; customerName?: string; price?: number; active?: boolean }) =>
    request(`/frames/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  remove: (id: string) => request(`/frames/${id}`, { method: "DELETE" }),
  catalog: () => request<CashierCatalog>("/pos/catalog"),
  openShift: (cashierName: string, openingCash: number) => request("/pos/shifts/open", { method: "POST", body: JSON.stringify({ cashierName, openingCash }) }),
  sell: (body: ReturnType<typeof orderBody>) => request<CashierOrder>("/pos/orders", { method: "POST", body: JSON.stringify(body) }),
};
