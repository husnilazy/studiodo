import { describe, expect, it } from "vitest";
import { isDashboardPath } from "./dashboardRoute";

describe("isDashboardPath", () => {
  it("covers the admin, cashier and platform pages, with or without the hash", () => {
    for (const path of ["/admin", "#/admin", "/admin/frames", "/kasir", "#/superadmin"]) expect(isDashboardPath(path)).toBe(true);
  });
  it("leaves the customer screens alone", () => {
    for (const path of ["", "/", "#/", "/paket", "/bayar", "/share/x", "/__builder/idle"]) expect(isDashboardPath(path)).toBe(false);
  });
});
