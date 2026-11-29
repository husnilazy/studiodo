// Augment Express's Request with the fields our auth middleware attach —
// requireAdminAuth sets adminId + tenantId, requireKioskAuth sets tenantId +
// kioskKeyId, requireSuperadminAuth sets superadminId only (never tenant-scoped).
declare namespace Express {
  export interface Request {
    tenantId?: string;
    adminId?: string;
    kioskKeyId?: string;
    superadminId?: string;
    creatorId?: string;
    /** Set by requireStaffAuth (cashier routes): the owner or a crew member. */
    staff?: import("../middleware/staffAuth.js").Staff;
  }
}
