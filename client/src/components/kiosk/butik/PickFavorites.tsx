import { say } from "@/lib/voiceGuide";
import { useBoothConfig } from "@/lib/boothConfigStore";
import { useEffect, useRef, useState } from "react";
import { useKioskSession } from "@/lib/sessionStore";
import { renderTemplate } from "@/lib/output";
import type { LocalTemplate } from "@/lib/templateStore";
import { BrandLogo, TimerChip, darkPill } from "./parts";

/**
 * More shots than the frame has windows: the guest picks which ones get printed. The pick is the ordinary slot -> photo map,
 * so the result screen and the print use it as they are.
 */
export default function PickFavorites({ template, photoUrls, mirrored, seconds, onDone, onEdit }: {
  template: LocalTemplate; photoUrls: string[]; mirrored: boolean; seconds: number | null; onDone: () => void; onEdit: () => void;
}) {
  const need = template.slots.length;
  const taken = photoUrls.map((url, index) => ({ url, index })).filter((p) => p.url);
  const [picked, setPicked] = useState<number[]>(() => taken.slice(0, need).map((p) => p.index));
  const canvas = useRef<HTMLCanvasElement>(null);
  const setTemplatePhotoMap = useKioskSession((s) => s.setTemplatePhotoMap);

  useEffect(() => {
    // -1 leaves a window empty until something is picked for it.
    const map = Object.fromEntries(template.slots.map((_, slot) => [slot, picked[slot] ?? -1]));
    setTemplatePhotoMap(map);
    if (canvas.current) void renderTemplate(photoUrls, template, canvas.current, [], {}, "normal", map, undefined, mirrored).catch(() => undefined);
  }, [picked, template, photoUrls, mirrored, setTemplatePhotoMap]);

  const voice = useBoothConfig((s) => s.config.voiceGuide);
  useEffect(() => { if (voice) window.setTimeout(() => say("favorit"), 600); }, [voice]);

  const toggle = (index: number) => setPicked((now) => (now.includes(index) ? now.filter((i) => i !== index) : now.length < need ? [...now, index] : now));

  return (
    <div className="kinetic-page relative flex h-full w-full flex-col overflow-hidden px-[5vw] pb-[6vh] pt-[5vh] text-fg">
      <header className="flex items-center justify-between"><BrandLogo />{seconds !== null && <TimerChip seconds={seconds} />}</header>
      <div className="mt-[4vh] flex min-h-0 flex-1 gap-[3.5vw] portrait:flex-col">
        <div className="flex min-h-0 shrink-0 items-center justify-center rounded-md bg-surface p-[1.2vh] shadow-sm portrait:h-[34vh]">
          <canvas ref={canvas} className="max-h-full max-w-[24vw] portrait:max-w-full" style={{ height: "100%", width: "auto", objectFit: "contain" }} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col rounded-md bg-surface p-[2.4vh] shadow-sm">
          <h1 className="text-center font-display text-[3.4vh] font-normal">Pilih foto favoritmu untuk dicetak!</h1>
          <div className="mt-[2.4vh] grid min-h-0 flex-1 grid-cols-3 gap-[1.4vh]" style={{ gridTemplateRows: `repeat(${Math.max(2, Math.ceil(taken.length / 3))}, minmax(0, 1fr))` }}>
            {taken.map(({ url, index }) => {
              const order = picked.indexOf(index);
              return (
                <button key={index} type="button" onClick={() => toggle(index)} aria-pressed={order >= 0} className="relative min-h-0 overflow-hidden rounded-[0.6vh]">
                  <img src={url} alt={`Foto ${index + 1}`} className="h-full w-full object-cover" style={mirrored ? { transform: "scaleX(-1)" } : undefined} />
                  {order < 0 && <span className="absolute inset-0 bg-black/55" />}
                </button>
              );
            })}
          </div>
          <div className="mt-[2vh] flex items-center justify-end gap-[2.5vw]">
            <button type="button" onClick={onEdit} className="mr-auto text-[1.9vh] text-muted underline underline-offset-4">Edit dulu (stiker & filter)</button>
            <p><span className="font-display text-[4.2vh] font-semibold">{picked.length}/{Math.min(need, taken.length)}</span> <span className="text-[2.1vh]">dipilih</span></p>
            <button type="button" onClick={onDone} disabled={picked.length < Math.min(need, taken.length)} className={darkPill}>Selesai</button>
          </div>
        </div>
      </div>
    </div>
  );
}
