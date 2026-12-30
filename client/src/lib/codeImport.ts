// Reads a list of voucher codes out of a CSV/TXT or Excel (.xlsx) file, without a spreadsheet library: an .xlsx is a zip of
// XML files and the browser can inflate it itself.

export interface ImportedCodes {
  codes: string[];
  /** Which column was taken, in words, so the operator can check it. */
  column: string;
}

const HEADER = /^(kode|code|voucher|kode voucher|voucher code|no\.? voucher|nomor voucher)$/i;

/** Takes the column headed "Kode"/"Voucher"; without such a header, the first column that has anything in it. */
export function codesFromRows(rows: string[][]): ImportedCodes {
  const filled = rows.map((row) => row.map((cell) => (cell ?? "").trim())).filter((row) => row.some(Boolean));
  if (filled.length === 0) return { codes: [], column: "" };
  // A title line or two may sit above the header.
  for (let r = 0; r < Math.min(5, filled.length); r++) {
    const c = filled[r].findIndex((cell) => HEADER.test(cell));
    if (c >= 0) return { codes: filled.slice(r + 1).map((row) => row[c] ?? "").filter(Boolean), column: `kolom "${filled[r][c]}"` };
  }
  const width = Math.max(...filled.map((row) => row.length));
  let c = 0;
  while (c < width - 1 && !filled.some((row) => row[c])) c++;
  return { codes: filled.map((row) => row[c] ?? "").filter(Boolean), column: width > 1 ? "kolom pertama" : "" };
}

export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  // Excel in Indonesian settings saves CSV with semicolons; a title line above the header has no delimiter at all.
  const head = clean.split("\n", 10).join("\n");
  const delimiter = [";", "\t", ","].reduce((best, d) => (head.split(d).length > head.split(best).length ? d : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (clean[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function unzip(buffer: ArrayBuffer): Promise<(name: string) => Promise<string | null>> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("File Excel tidak bisa dibaca.");
  const entries = new Map<string, { method: number; size: number; offset: number }>();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const nameLength = view.getUint16(at + 28, true);
    entries.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)), { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), offset: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return async (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const data = bytes.slice(start, start + entry.size);
    if (entry.method === 0) return new TextDecoder().decode(data);
    return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
  };
}

const unescapeXml = (value: string) => value.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, code: string) => {
  if (code[0] === "#") return String.fromCodePoint(code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
  return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[code.toLowerCase()];
});
const textOf = (xml: string) => unescapeXml([...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Rows of the first sheet. */
export async function parseXlsx(buffer: ArrayBuffer): Promise<string[][]> {
  const read = await unzip(buffer);
  const workbook = (await read("xl/workbook.xml")) ?? "";
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const firstId = attr(/<sheet\s[^>]*>/.exec(workbook)?.[0] ?? "", "r:id");
  const target = [...rels.matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).find((tag) => attr(tag, "Id") === firstId);
  const path = attr(target ?? "", "Target")?.replace(/^\//, "") ?? "worksheets/sheet1.xml";
  const sheet = await read(path.startsWith("xl/") ? path : `xl/${path}`);
  if (sheet === null) throw new Error("File Excel tidak bisa dibaca.");
  const shared = [...((await read("xl/sharedStrings.xml")) ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));

  // Numbers shown with leading zeros ("000123") are stored as 123: the printed ticket carries the zeros, so keep them.
  const styles = (await read("xl/styles.xml")) ?? "";
  const zeroFormats = new Map([...styles.matchAll(/<numFmt\s[^>]*>/g)].map((m) => [attr(m[0], "numFmtId"), attr(m[0], "formatCode") ?? ""]));
  const cellStyles = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? "").matchAll(/<xf\s[^>]*>/g)].map((m) => zeroFormats.get(attr(m[0], "numFmtId")) ?? "");

  return [...sheet.matchAll(/<row[\s>][\s\S]*?<\/row>/g)].map((rowMatch) => {
    const row: string[] = [];
    for (const cell of rowMatch[0].matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1] ?? "";
      const body = cell[2] ?? "";
      const letters = /^[A-Z]+/.exec(attr(attrs, "r") ?? "")?.[0];
      const column = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const type = attr(attrs, "t");
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
      let value = type === "s" ? shared[Number(raw)] ?? "" : type === "inlineStr" ? textOf(body) : unescapeXml(raw);
      if ((!type || type === "n") && raw) {
        if (Number.isInteger(Number(raw))) value = BigInt(Number(raw)).toString();
        const format = cellStyles[Number(attr(attrs, "s") ?? 0)] ?? "";
        if (/^0+$/.test(format)) value = value.padStart(format.length, "0");
      }
      while (row.length < column) row.push("");
      row[column] = value;
    }
    return row;
  });
}

/** Numbered codes the way organisers print them: "PB-" 1..100 with 3 digits gives PB-001 … PB-100. */
export function numberedCodes(prefix: string, from: number, to: number, digits: number, suffix = ""): string[] {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to - from >= MAX_NUMBERED) return [];
  return Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${String(from + i).padStart(digits, "0")}${suffix}`.trim().toUpperCase());
}
export const MAX_NUMBERED = 2000;

export async function readCodeFile(file: File): Promise<ImportedCodes> {
  if (/\.xls$/i.test(file.name)) throw new Error("Format .xls lama belum didukung. Simpan sebagai .xlsx atau .csv.");
  const rows = /\.xlsx$/i.test(file.name) ? await parseXlsx(await file.arrayBuffer()) : parseCsv(await file.text());
  return codesFromRows(rows);
}
