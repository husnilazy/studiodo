import { useEffect, useMemo, useState } from "react";
import { BrandLogo } from "@/components/BrandLogo";
import ToastHost from "@/components/ToastHost";
import AdminKeyboard from "@/components/AdminKeyboard";
import { AdminKeyboardToggle, AdminThemeToggle } from "@/components/AdminControls";
import CashierPanel from "@/components/cashier/CashierPanel";
import { useAdminThemeScope } from "@/lib/adminTheme";
import { createFinanceApi, crewLogin } from "@/lib/financeApi";

// The cashier screen for crew accounts. Their token lives only in this window (sessionStorage): closing the app signs them out,
// and it is never mixed with the owner's remembered admin login.

const TOKEN_KEY = "studiodo-crew-token";
const NAME_KEY = "studiodo-crew-name";
const read = (key: string) => { try { return sessionStorage.getItem(key); } catch { return null; } };

export default function CrewCashier() {
  useAdminThemeScope(true);
  const [token, setToken] = useState<string | null>(() => read(TOKEN_KEY));
  const [name, setName] = useState(() => read(NAME_KEY) ?? "");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.documentElement.classList.add("admin-mode");
    document.body.classList.add("admin-mode");
    return () => { document.documentElement.classList.remove("admin-mode"); document.body.classList.remove("admin-mode"); };
  }, []);

  const signOut = () => {
    try { sessionStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(NAME_KEY); } catch { /* ignore */ }
    setToken(null);
  };
  const crewApi = useMemo(() => createFinanceApi(() => token, signOut), [token]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await crewLogin(login, password);
      try { sessionStorage.setItem(TOKEN_KEY, result.token); sessionStorage.setItem(NAME_KEY, result.name); } catch { /* the session just lasts until reload */ }
      setName(result.name);
      setToken(result.token);
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal masuk");
    } finally {
      setBusy(false);
    }
  };

  if (token) {
    return (
      <div className="flex h-full flex-col gap-3 overflow-hidden bg-[var(--kiosk-background)] p-3 text-[var(--kiosk-text)] md:p-5">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4"><BrandLogo className="h-7" /><div><h1 className="font-display text-xl font-bold leading-tight">Kasir</h1><p className="text-xs text-fg/50">{name}</p></div></div>
          <div className="flex items-center gap-2">
            <AdminKeyboardToggle />
            <AdminThemeToggle />
            {window.studiodo && <a href="#/" className="rounded-xl border border-fg/10 px-3 py-2 text-sm text-fg/60 hover:text-fg">Ke kiosk</a>}
            <button type="button" onClick={() => { if (window.confirm("Keluar dari akun kasir?")) signOut(); }} className="rounded-xl border border-fg/10 px-3 py-2 text-sm text-fg/60 hover:border-red-400/50 hover:text-red-500">Keluar</button>
          </div>
        </header>
        <main className="min-h-0 flex-1"><div className="mx-auto h-full max-w-7xl"><CashierPanel api={crewApi} role="crew" /></div></main>
        <AdminKeyboard />
        <ToastHost />
      </div>
    );
  }

  return (
    <div className="relative flex h-full items-center justify-center bg-[var(--kiosk-background)] px-4 text-[var(--kiosk-text)]">
      <div className="absolute right-4 top-4 flex items-center gap-2"><AdminKeyboardToggle /><AdminThemeToggle /></div>
      <form onSubmit={submit} className="w-full max-w-sm rounded-[2rem] border border-fg/10 bg-surface p-8 shadow-glass">
        <BrandLogo className="h-10" />
        <h1 className="mt-6 font-display text-2xl font-bold">Masuk sebagai kasir</h1>
        <p className="mt-2 text-sm text-fg/50">Pakai akun kasir yang dibuat pemilik di menu Kasir → Crew &amp; PIN.</p>
        <div className="mt-6 space-y-3">
          <input autoFocus autoComplete="off" aria-label="Username" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="Username" className="w-full rounded-xl border border-fg/15 bg-canvas px-4 py-3 text-sm outline-none focus:border-accent" />
          <input type="password" autoComplete="off" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="w-full rounded-xl border border-fg/15 bg-canvas px-4 py-3 text-sm outline-none focus:border-accent" />
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-red-500">{error}</p>}
        <button type="submit" disabled={busy || !login || !password} className="mt-6 w-full rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">{busy ? "Memproses…" : "Masuk"}</button>
        <a href="#/admin" className="mt-4 block text-center text-xs font-semibold text-accent hover:underline">Login pemilik / admin</a>
        {window.studiodo && <a href="#/" className="mt-3 block text-center text-xs font-semibold text-fg/45 hover:text-fg">← Kembali ke kiosk</a>}
      </form>
      <AdminKeyboard />
    </div>
  );
}
