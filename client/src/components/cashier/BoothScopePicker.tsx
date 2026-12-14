import type { BoothOption } from "@/lib/financeApi";
import { boothName, chip } from "@/components/finance/shared";

export type BoothScopeValue = { boothScope: "all" | "selected"; boothIds: string[] };

/** "Where may this code be used?" The server enforces it; this only collects the choice. */
export default function BoothScopePicker({ booths, value, onChange, label = "Berlaku di" }: { booths: BoothOption[]; value: BoothScopeValue; onChange: (v: BoothScopeValue) => void; label?: string }) {
  const toggle = (id: string) => onChange({ boothScope: "selected", boothIds: value.boothIds.includes(id) ? value.boothIds.filter((x) => x !== id) : [...value.boothIds, id] });
  return (
    <fieldset>
      <legend className="text-sm text-fg/60">{label}</legend>
      <div className="mt-1 inline-flex gap-1 rounded-full border border-fg/10 bg-fg/[0.05] p-1">
        <button type="button" className={chip(value.boothScope === "all")} aria-pressed={value.boothScope === "all"} onClick={() => onChange({ boothScope: "all", boothIds: [] })}>Semua booth</button>
        <button type="button" className={chip(value.boothScope === "selected")} aria-pressed={value.boothScope === "selected"} onClick={() => onChange({ boothScope: "selected", boothIds: value.boothIds })}>Booth tertentu</button>
      </div>
      {value.boothScope === "selected" && (
        <div className="mt-2 flex flex-wrap gap-2">
          {booths.map((b) => (
            <label key={b.id} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm ${value.boothIds.includes(b.id) ? "border-accent bg-accent/10" : "border-fg/15"}`}>
              <input type="checkbox" checked={value.boothIds.includes(b.id)} onChange={() => toggle(b.id)} />{boothName(b)}
            </label>
          ))}
          {booths.length === 0 && <p className="text-xs text-fg/45">Belum ada booth.</p>}
          {booths.length > 0 && value.boothIds.length === 0 && <p className="w-full text-xs text-amber-600">Pilih minimal satu booth.</p>}
        </div>
      )}
    </fieldset>
  );
}

export const scopeReady = (v: BoothScopeValue) => v.boothScope === "all" || v.boothIds.length > 0;

export function scopeText(scope: string, ids: string[] | undefined, booths: BoothOption[]) {
  if (scope !== "selected") return "Semua booth";
  const names = (ids ?? []).map((id) => { const b = booths.find((x) => x.id === id); return b ? boothName(b) : "booth dicabut"; });
  return names.length ? names.join(", ") : "Tidak berlaku di booth mana pun";
}
