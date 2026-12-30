import { useOfflineStore } from "@/lib/offlineStore";
import { useHashLocation } from "wouter/use-hash-location";

/**
 * The only network notice: a small spinner while the server cannot be reached, gone by itself when it can. No pop-ups for
 * "connected again" or for background sync — photos and prints carry on either way.
 */
export default function NetworkToast() {
  const isOnline = useOfflineStore((s) => s.isOnline);
  // News for the crew: only on the start and admin screens, never over a customer's session.
  const [location] = useHashLocation();
  const visible = !isOnline && (location === "/" || location === "" || location.startsWith("/admin"));
  if (!visible) return null;
  return (
    <div role="status" className="pointer-events-none fixed left-1/2 top-2 z-[9999] flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-[11px] text-white/90">
      <span className="h-3 w-3 animate-spin rounded-full border-2 border-white/25 border-t-amber-300" />
      Menyambungkan…
    </div>
  );
}
