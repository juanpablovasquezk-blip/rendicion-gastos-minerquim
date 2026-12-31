/**
 * Lector liviano de planillas (.xlsx y .csv) sin dependencias externas.
 * Usa DecompressionStream (disponible en navegadores modernos y Node 18+)
 * para abrir el .xlsx (que es un ZIP) y lee la primera hoja.
 */

export type SheetRow = (string | number | null)[];

export type ParsedExpenseRow = {
  rowNumber: number; // fila en la planilla (1 = primera)
  date: string; // YYYY-MM-DD ("" si no se pudo leer)
  supplier_name: string;
  description: string;
  invoice_number: string;
  tax_amount: number;
  total_amount: number;
  errors: string[];
};

// ---------- ZIP ----------
type ZipEntry = { name: string; method: number; compSize: number; localOffset: number };

function readZipEntries(buf: Uint8Array): ZipEntry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("El archivo no es un Excel (.xlsx) válido.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipFile(buf: Uint8Array, e: ZipEntry): Promise<string> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const nameLen = dv.getUint16(e.localOffset + 26, true);
  const extraLen = dv.getUint16(e.localOffset + 28, true);
  const start = e.localOffset + 30 + nameLen + extraLen;
  const data = buf.slice(start, start + e.compSize);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new Error("Formato de compresión no soportado en el Excel.");
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return await new Response(stream).text();
}

// ---------- XML helpers ----------
const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

const textOf = (xml: string) =>
  decodeXml(Array.from(xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) => m[1]).join(""));

const colIndex = (ref: string) => {
  const letters = ref.replace(/[^A-Z]/gi, "").toUpperCase();
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export async function readXlsx(file: ArrayBuffer): Promise<SheetRow[]> {
  const buf = new Uint8Array(file);
  const entries = readZipEntries(buf);
  const get = async (name: string) => {
    const e = entries.find((x) => x.name === name);
    return e ? readZipFile(buf, e) : null;
  };

  // Primera hoja del libro
  let sheetPath = "xl/worksheets/sheet1.xml";
  const wb = await get("xl/workbook.xml");
  const rels = await get("xl/_rels/workbook.xml.rels");
  if (wb && rels) {
    const firstSheet = wb.match(/<sheet\b[^>]*\br:id="([^"]+)"/);
    if (firstSheet) {
      const rel = Array.from(rels.matchAll(/<Relationship\b[^>]*>/g))
        .map((m) => m[0])
        .find((r) => r.includes(`Id="${firstSheet[1]}"`));
      const target = rel?.match(/Target="([^"]+)"/)?.[1];
      if (target) sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    }
  }

  const sstXml = await get("xl/sharedStrings.xml");
  const shared = sstXml ? Array.from(sstXml.matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) => textOf(m[1])) : [];

  const sheet = await get(sheetPath);
  if (!sheet) throw new Error("No se encontró la hoja de cálculo dentro del Excel.");

  const rows: SheetRow[] = [];
  for (const rm of sheet.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rIdx = Number(rm[1].match(/\br="(\d+)"/)?.[1] ?? rows.length + 1) - 1;
    const row: SheetRow = [];
    for (const cm of rm[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const inner = cm[2] ?? "";
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const t = attrs.match(/\bt="([^"]+)"/)?.[1];
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value: string | number | null = null;
      if (t === "s" && v != null) value = shared[Number(v)] ?? "";
      else if (t === "inlineStr") value = textOf(inner);
      else if (t === "str" || t === "e") value = v != null ? decodeXml(v) : null;
      else if (t === "b") value = v === "1" ? "TRUE" : "FALSE";
      else if (v != null) value = Number(v);
      const ci = ref ? colIndex(ref) : row.length;
      row[ci] = value;
    }
    rows[rIdx] = Array.from(row, (x) => (x === undefined ? null : x));
  }
  return Array.from(rows, (r) => r ?? []);
}

export function readCsv(text: string): SheetRow[] {
  const firstLine = text.split(/\r?\n/)[0] ?? "";
  const delim = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: SheetRow[] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ---------- Interpretación de columnas ----------
const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

function toIsoDate(v: string | number | null): string {
  if (v == null || v === "") return "";
  if (typeof v === "number") {
    // Número de serie de Excel (días desde 1899-12-30)
    const d = new Date(Math.round((v - 25569) * 86400000));
    return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
  }
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  if (/^\d+(\.\d+)?$/.test(s)) return toIsoDate(Number(s));
  return "";
}

function toAmount(v: string | number | null): number {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return Math.round(v);
  const s = v.replace(/,\d{1,2}$/, ""); // quita decimales tipo "1.234,00"
  const d = s.replace(/\D/g, "");
  return d ? Number(d) : 0;
}

const NO_DOC = new Set(["", "s/f", "sf", "s/n", "sn", "-", "n/a", "na", "sin", "sin documento"]);

export function extractExpenses(rows: SheetRow[]): ParsedExpenseRow[] {
  const headerIdx = rows.findIndex((r) => {
    const cells = r.map(norm);
    return cells.some((c) => c.startsWith("fecha")) && cells.some((c) => c.includes("total") || c.includes("monto"));
  });
  if (headerIdx < 0) {
    throw new Error('No encontré la fila de encabezados. La planilla debe tener al menos las columnas "Fecha" y "Total".');
  }
  const header = rows[headerIdx].map(norm);
  const find = (...keys: string[]) => header.findIndex((h) => keys.some((k) => h.includes(k)));
  const col = {
    date: find("fecha"),
    supplier: find("proveedor", "emisor"),
    desc: find("glosa", "detalle", "descripcion", "concepto"),
    doc: find("doc", "folio", "n° documento", "numero"),
    tax: find("iva", "impuesto"),
    total: find("total", "monto"),
  };

  const out: ParsedExpenseRow[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const cell = (c: number) => (c >= 0 ? r[c] ?? null : null);
    if (r.every((x) => x == null || String(x).trim() === "")) continue;

    const description = String(cell(col.desc) ?? "").trim();
    const docRaw = String(cell(col.doc) ?? "").trim();
    // Saltar filas de totales al final ("TOTAL", sin fecha)
    if (!cell(col.date) && /total/i.test(r.map((x) => String(x ?? "")).join(" "))) continue;

    const row: ParsedExpenseRow = {
      rowNumber: i + 1,
      date: toIsoDate(cell(col.date)),
      supplier_name: String(cell(col.supplier) ?? "").trim(),
      description,
      invoice_number: NO_DOC.has(norm(docRaw)) ? "" : docRaw,
      tax_amount: toAmount(cell(col.tax)),
      total_amount: toAmount(cell(col.total)),
      errors: [],
    };
    if (!row.date) row.errors.push("Fecha inválida");
    if (row.total_amount <= 0) row.errors.push("Monto total inválido");
    if (row.tax_amount > row.total_amount) row.errors.push("IVA mayor que el total");
    out.push(row);
  }
  return out;
}

export async function parseExpenseFile(file: File): Promise<ParsedExpenseRow[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    return extractExpenses(readCsv(await file.text()));
  }
  if (name.endsWith(".xls")) {
    throw new Error('El formato .xls antiguo no está soportado. Guarda la planilla como "Libro de Excel (.xlsx)".');
  }
  return extractExpenses(await readXlsx(await file.arrayBuffer()));
}
