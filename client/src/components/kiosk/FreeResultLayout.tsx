import type { ReactNode, RefObject } from "react";
import { Icon } from "./Icons";
import StepProgress from "./StepProgress";
import { BlockBox, CustomBlockContent, TitleBlock, alignment, isStyled, surface, textSize, useDesignOrientation } from "./FreeBlocks";
import type { ScreenBlock, ScreenDesign } from "../../../../server/lib/screenDesign";

// The result screen drawn from the tenant's free layout (see server/lib/screenDesign.ts). Only drawing lives here.
//
// The finished photo and the QR code are canvases the screen paints ONCE and also uploads and prints from, so their
// blocks must keep the same elements for as long as the screen is open: blocks are keyed by id and never swapped out.

export interface ResultAction {
  text: string;
  onClick: () => void;
  disabled?: boolean;
}

interface Props {
  design: ScreenDesign;
  title: string;
  /** The tabs and the pictures / videos (it owns the photo canvas). */
  renderPreview: (block: ScreenBlock) => ReactNode;
  qrRef: RefObject<HTMLCanvasElement>;
  /** Whether the photos are saved — always shown with the code, so nobody leaves with a link that is not ready. */
  uploadBadge: ReactNode;
  /** Covers the code while there is no internet. */
  offlineCover: ReactNode;
  qrBusy: boolean;
  secondsLeft: number;
  actions: { finish: ResultAction; print: ResultAction | null; send: ResultAction; extra: ResultAction | null };
}

const BUTTONS = {
  finish: { icon: "refresh", look: "k-btn k-btn-accent" },
  print: { icon: "printer", look: "k-btn k-btn-primary" },
  send: { icon: "phone", look: "k-btn" },
  extra: { icon: "printer", look: "k-btn" },
} as const;

export function ActionBlock({ block, action, icon, look }: { block: ScreenBlock; action: ResultAction; icon: string; look: string }) {
  const styled = isStyled(block);
  const text = block.label ?? action.text;
  return (
    <button
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      className={`flex h-full w-full items-center justify-center gap-[0.45em] overflow-hidden whitespace-nowrap font-semibold disabled:opacity-50 ${styled ? "shadow-lg" : `${look} !min-h-0 !py-0`}`}
      style={{ ...(styled ? surface(block, { bg: "var(--accent)", color: "#FFFFFF", radius: 999 }) : null), fontSize: textSize(block, 34, 155 / Math.max(14, text.length + 3)), paddingInline: "4cqw" }}
    >
      {!block.hideIcon && <span className="flex shrink-0" style={{ width: "1.2em" }}><Icon name={icon} className="h-auto w-full" /></span>}
      <span className="truncate">{text}</span>
    </button>
  );
}

function QrBlock({ block, props }: { block: ScreenBlock; props: Props }) {
  const styled = isStyled(block);
  return (
    <div className={`flex h-full w-full flex-col items-center gap-[2cqh] overflow-hidden p-[3cqmin] ${styled ? "" : "glass-panel rounded-[2rem]"}`} style={styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 28 }) : undefined}>
      <div className="flex shrink-0 justify-center">{props.uploadBadge}</div>
      {/* The code itself stays black on a white square whatever the card's colors are, or phones cannot read it. */}
      <div className="flex min-h-0 w-full flex-1 items-center justify-center" style={{ containerType: "size" }}>
        <div className="relative rounded-2xl bg-white shadow-xl ring-1 ring-black/5" style={{ width: "min(100cqw, 100cqh)", height: "min(100cqw, 100cqh)", padding: "min(5cqw, 5cqh)" }}>
          <canvas ref={props.qrRef} className={`block !h-full !w-full transition-opacity ${props.qrBusy ? "opacity-0" : "opacity-100"}`} />
          {props.qrBusy && <span className="absolute inset-0 m-auto h-10 w-10 animate-spin rounded-full border-2 border-black/15 border-t-accent" />}
          {props.offlineCover}
        </div>
      </div>
      <p className="w-full shrink-0 truncate text-center font-display font-semibold leading-tight" style={{ fontSize: textSize(block, 7.5, 7) }}>{block.label ?? "Scan & unduh"}</p>
      {!block.hideDescription && <p className="w-full shrink-0 truncate text-center leading-tight" style={{ fontSize: textSize(block, 4.5, 4.2), opacity: 0.68 }}>Arahkan kamera HP ke kode ini.</p>}
    </div>
  );
}

function BlockContent({ block, props }: { block: ScreenBlock; props: Props }): ReactNode {
  switch (block.type) {
    case "title":
      return <TitleBlock block={block} text={props.title} subtitle={block.hideDescription ? undefined : "Scan QR untuk mengunduh hasil."} />;
    case "preview": {
      const styled = isStyled(block);
      return (
        <div className={`flex h-full w-full flex-col overflow-hidden p-3 ${styled ? "" : "glass-panel rounded-[2rem]"}`} style={styled ? surface(block, { bg: "var(--kiosk-surface)", color: "var(--kiosk-text)", radius: 28 }) : undefined}>
          {props.renderPreview(block)}
        </div>
      );
    }
    case "qr":
      return <QrBlock block={block} props={props} />;
    case "countdown":
      return (
        <div className="flex h-full w-full items-center overflow-hidden leading-snug" style={{ ...surface(block, { bg: "transparent", color: "var(--kiosk-muted)", radius: 12 }), ...alignment(block), fontSize: textSize(block, 30, 7) }}>
          <span>Kembali ke awal otomatis dalam {props.secondsLeft} detik</span>
        </div>
      );
    case "finish":
    case "print":
    case "send":
    case "extra": {
      // Print is absent with auto-print on, extra prints when the booth does not sell them.
      const action = props.actions[block.type];
      return action ? <ActionBlock block={block} action={action} icon={BUTTONS[block.type].icon} look={BUTTONS[block.type].look} /> : null;
    }
    default:
      return <CustomBlockContent block={block} />;
  }
}

export default function FreeResultLayout(props: Props) {
  const orientation = useDesignOrientation();
  return (
    <>
      {props.design.showSteps && <StepProgress current="result" />}
      {props.design[orientation].map((block) =>
        block.hidden ? null : (
          <BlockBox key={block.id} block={block}>
            <BlockContent block={block} props={props} />
          </BlockBox>
        ),
      )}
    </>
  );
}
