/** Admin, cashier and platform pages: ordinary desktop pages that must not wear the booth's customer-facing look. */
export function isDashboardPath(path: string): boolean {
  const clean = path.replace(/^#/, "");
  return clean.startsWith("/admin") || clean === "/m" || clean === "/kasir" || clean.startsWith("/superadmin");
}
