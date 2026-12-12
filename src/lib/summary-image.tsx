import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import type { CardData } from "./engine/summary-card";

// The summary as a till receipt: Namma Paisa on top, dashed lines, a barcode, and a torn edge along the bottom. Drawn with satori (next/og)
// and saved as JPEG so it looks the same on every phone.

const INK = "#312e81";
const HALDI = "#b45309";
const LOGO = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect x="10" y="8" width="100" height="84" rx="30" fill="#3730a3"/><path d="M26 82L24 114L58 90Z" fill="#3730a3" stroke="#3730a3" stroke-width="4" stroke-linejoin="round"/><g transform="translate(60 50) scale(0.86) translate(-60 -62)" fill="none" stroke="#f5b81c" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M38 34H82"/><path d="M38 48H82"/><path d="M42 34H56C73 34 73 62 56 62H42"/><path d="M44 62L72 90"/></g></svg>').toString("base64")}`;

let fonts: { name: string; data: Buffer; weight: 400 | 700; style: "normal" }[] | null = null;
async function loadFonts() {
  if (fonts) return fonts;
  const dir = path.join(process.cwd(), "src/assets/fonts");
  const [regular, bold] = await Promise.all([readFile(path.join(dir, "DejaVuSansMono.ttf")), readFile(path.join(dir, "DejaVuSansMono-Bold.ttf"))]);
  fonts = [{ name: "Mono", data: regular, weight: 400, style: "normal" }, { name: "Mono", data: bold, weight: 700, style: "normal" }];
  return fonts;
}

const W = 720, PAPER_W = 600, TEETH = 26, TOOTH = 30;
const dash = { display: "flex", width: "100%", borderTop: "2px dashed #a8a29e", margin: "18px 0" } as const;

const Row = ({ label, value, bold, color, small }: { label: string; value: string; bold?: boolean; color?: string; small?: boolean }) => (
  <div style={{ display: "flex", justifyContent: "space-between", width: "100%", fontSize: bold ? 30 : small ? 22 : 25, fontWeight: bold ? 700 : 400, color: color ?? "#292524", marginTop: 8 }}>
    <span>{label}</span>
    <span>{value}</span>
  </div>
);

/** A barcode-looking strip, different for every bill number. */
const bars = (seed: string) => {
  let h = 7;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < 46; i++) { h = (h * 1103515245 + 12345) >>> 0; out.push(2 + (h >> 16) % 5); }
  return out;
};

export function receiptHeight(d: CardData): number {
  const lines = 3 + d.topSpend.length + (d.topSpend.length ? 1 : 0) + (d.best ? 1 : 0) + (d.owed ? 1 : 0) + (d.topay ? 1 : 0);
  return 520 + lines * 44 + (d.bizName ? 36 : 0) + TEETH + 60;
}

export async function renderSummaryJpeg(d: CardData): Promise<Buffer> {
  const H = receiptHeight(d);
  const teeth = Math.ceil(PAPER_W / TOOTH);
  const zig = `M0 0 ${Array.from({ length: teeth }, (_, i) => `L${i * TOOTH + TOOTH / 2} ${TEETH} L${(i + 1) * TOOTH} 0`).join(" ")} Z`;
  const res = new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: W, height: H, background: "#fdf4cf", paddingTop: 36, fontFamily: "Mono" }}>
        <div style={{ display: "flex", flexDirection: "column", width: PAPER_W, background: "#fffefa", padding: "34px 36px 8px", boxShadow: "0 6px 18px rgba(49,46,129,0.18)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={LOGO} width={74} height={74} alt="" />
            <div style={{ display: "flex", flexDirection: "column", marginLeft: 16 }}>
              <span style={{ fontSize: 36, fontWeight: 700, color: INK }}>NAMMA PAISA</span>
              <span style={{ fontSize: 17, color: "#78716c" }}>your khata, on WhatsApp</span>
            </div>
          </div>
          {d.bizName ? <div style={{ display: "flex", justifyContent: "center", marginTop: 16, fontSize: 24, fontWeight: 700 }}>{d.bizName.toUpperCase()}</div> : null}
          <div style={dash} />
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 22, color: "#57534e" }}>
            <span>{d.title}</span>
            <span>{d.dateLabel}</span>
          </div>
          <div style={{ display: "flex", fontSize: 17, color: "#a8a29e", marginTop: 4 }}>BILL {d.billNo}</div>
          <div style={dash} />
          <Row label="SALES" value={d.sales} />
          <Row label="SPENT" value={d.spent} />
          <div style={dash} />
          <Row label={d.netNegative ? "NET (EST.) -" : "NET (EST.)"} value={d.net} bold color={d.netNegative ? "#b91c1c" : INK} />
          {d.topSpend.length ? (
            <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
              <div style={dash} />
              <span style={{ fontSize: 19, color: "#78716c" }}>BIGGEST SPENDING</span>
              {d.topSpend.map((x) => <Row key={x.label} label={x.label.length > 22 ? `${x.label.slice(0, 21)}…` : x.label} value={x.amount} small />)}
            </div>
          ) : null}
          {d.best || d.owed || d.topay ? <div style={dash} /> : null}
          {d.best ? <Row label="BEST SELLER" value={d.best.label.slice(0, 14)} /> : null}
          {d.owed ? <Row label="CUSTOMERS OWE" value={d.owed.amount} color={HALDI} /> : null}
          {d.topay ? <Row label="YOU OWE" value={d.topay} /> : null}
          <div style={dash} />
          <div style={{ display: "flex", justifyContent: "center", fontSize: 18, color: "#78716c" }}>AN ESTIMATE, NOT PROFIT</div>
          <div style={{ display: "flex", justifyContent: "center", alignItems: "flex-end", height: 56, marginTop: 18 }}>
            {bars(d.billNo).map((w, i) => <div key={i} style={{ display: "flex", width: w, height: 56, background: i % 2 === 0 ? "#292524" : "#fffefa", marginRight: 0 }} />)}
          </div>
          <div style={{ display: "flex", justifyContent: "center", fontSize: 22, fontWeight: 700, color: INK, margin: "18px 0 22px" }}>THANK YOU! KEEP RECORDING</div>
        </div>
        <svg width={PAPER_W} height={TEETH} viewBox={`0 0 ${PAPER_W} ${TEETH}`} style={{ display: "flex" }}>
          <path d={zig} fill="#fffefa" />
        </svg>
      </div>
    ),
    { width: W, height: H, fonts: await loadFonts() },
  );
  const png = Buffer.from(await res.arrayBuffer());
  const sharp = (await import("sharp")).default;
  return sharp(png).flatten({ background: "#fdf4cf" }).jpeg({ quality: 90 }).toBuffer();
}
