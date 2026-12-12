// Fungsi tulen (tiada I/O) untuk diag-agent. Diuji dengan: deno test supabase/functions/diag-agent/

export const DIAG_MODEL_DEFAULT = "claude-sonnet-5-5";
export const SUMMARY_MODEL_DEFAULT = "claude-haiku-5-5";

// Harga USD setiap juta token (Claude API, cache 5 minit). Semak semula bila harga berubah.
// Model yang tiada dalam senarai (contoh model fallback) dikira dengan harga konservatif.
type Price = { input: number; output: number; cacheWrite: number; cacheRead: number };
const PRICES: Record<string, Price> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
};
const FALLBACK_PRICE: Price = { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 };

export type UsageLike = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

export function priceFor(model: string): Price {
  return PRICES[model] ?? FALLBACK_PRICE;
}

export function costUsd(model: string, usage: UsageLike): number {
  const p = priceFor(model);
  const cost = ((usage.input_tokens ?? 0) * p.input +
    (usage.cache_creation_input_tokens ?? 0) * p.cacheWrite +
    (usage.cache_read_input_tokens ?? 0) * p.cacheRead +
    (usage.output_tokens ?? 0) * p.output) / 1_000_000;
  return Math.round(cost * 100000) / 100000;
}

type IterationLike = UsageLike & { type?: string; model?: string | null };

// Kos satu response. Dengan server-side fallback, usage.iterations ialah rekod setiap percubaan
// (termasuk percubaan yang ditolak); top-level usage hanya percubaan terakhir. Kira semua percubaan
// (konservatif: percubaan yang ditolak sebelum output mungkin tidak dicaj).
export function responseCost(requestedModel: string, servedModel: string, usage: UsageLike & {
  iterations?: IterationLike[] | null;
}): { cost: number; tokensIn: number; tokensOut: number } {
  const attempts = (usage.iterations ?? []).filter((it) => it.type === "message" || it.type === "fallback_message");
  if (!attempts.length) {
    return { cost: costUsd(servedModel, usage), tokensIn: totalInputTokens(usage), tokensOut: usage.output_tokens ?? 0 };
  }
  let cost = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  for (const it of attempts) {
    cost += costUsd(it.model || requestedModel, it);
    tokensIn += totalInputTokens(it);
    tokensOut += it.output_tokens ?? 0;
  }
  return { cost: Math.round(cost * 100000) / 100000, tokensIn, tokensOut };
}

export function totalInputTokens(usage: UsageLike): number {
  return (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0);
}

export function normalizePlate(value: string): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export type Command = { name: string; args: string };

// "/kes@zordaq_diag_bot WXX 1234" -> { name: "kes", args: "WXX 1234" }. Bukan arahan -> null.
export function parseCommand(text: string): Command | null {
  const match = String(text ?? "").match(/^\/([a-zA-Z_]+)(?:@\S+)?(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return { name: match[1].toLowerCase(), args: (match[2] ?? "").trim() };
}

export type CloseInput = { cause: string; fixDone: string; system: string; component: string };

// Format /tutup yang diterima:
//   /tutup punca: coil 1 rosak
//   kerja: tukar coil 1          (pilihan: sistem: ..., komponen: ...)
// atau ringkas: /tutup coil 1 rosak | tukar coil 1
export function parseClose(args: string): CloseInput | null {
  const text = String(args ?? "").trim();
  if (!text) return null;
  const fields: Record<string, string> = {};
  let labelled = false;
  let current = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(punca|cause|kerja|kerja dibuat|fix|sistem|system|komponen|component)\s*:\s*(.*)$/i);
    if (m) {
      labelled = true;
      const key = m[1].toLowerCase();
      current = key.startsWith("punca") || key === "cause"
        ? "cause"
        : key.startsWith("kerja") || key === "fix"
        ? "fix"
        : key === "sistem" || key === "system"
        ? "system"
        : "component";
      fields[current] = m[2].trim();
    } else if (current) {
      fields[current] = `${fields[current]} ${line}`.trim();
    } else {
      fields.cause = `${fields.cause ?? ""} ${line}`.trim();
    }
  }
  if (!labelled && text.includes("|")) {
    const [cause, ...rest] = text.split("|");
    fields.cause = cause.trim();
    fields.fix = rest.join("|").trim();
  }
  const cause = (fields.cause ?? "").trim();
  if (!cause) return null;
  return {
    cause,
    fixDone: (fields.fix ?? "").trim(),
    system: (fields.system ?? "").trim(),
    component: (fields.component ?? "").trim(),
  };
}

// Pecah teks panjang ikut perenggan supaya muat had Telegram (4096 aksara).
export function chunkText(text: string, max = 3800): string[] {
  const clean = String(text ?? "").trim();
  if (!clean) return [];
  if (clean.length <= max) return [clean];
  const out: string[] = [];
  let buf = "";
  const push = () => {
    if (buf.trim()) out.push(buf.trim());
    buf = "";
  };
  for (const para of clean.split(/\n{2,}/)) {
    const piece = para.trim();
    if (!piece) continue;
    if ((buf ? buf.length + 2 : 0) + piece.length <= max) {
      buf = buf ? `${buf}\n\n${piece}` : piece;
      continue;
    }
    push();
    if (piece.length <= max) {
      buf = piece;
      continue;
    }
    for (let i = 0; i < piece.length; i += max) out.push(piece.slice(i, i + max));
  }
  push();
  return out;
}

// Nombor teknikal berunit (dan nombor pin) dalam teks agent yang TIDAK muncul dalam sumber yang
// dibenarkan. Jaring keselamatan untuk Rule 3: nombor seperti ini mungkin dari ingatan model.
// Padanan ikut PASANGAN nombor+unit (13.5 V hanya disahkan oleh 13.5 V dalam sumber, bukan oleh
// "1.5 TGDi" atau "P0300"); nombor pin hanya disahkan oleh nombor pin dalam sumber.
// corpus MESTI hanya mengandungi: nilai baris rujukan disahkan + teks yang juruteknik taip sendiri.
// Had: warna wayar dan part number tidak dapat dikesan di sini (dikawal oleh arahan sistem).
const UNIT = String.raw`(?:volts?|amperes?|amps?|darjah|celsius|kilohms?|kilo\s?ohms?|k\s?ohms?|ohms?|mbar|mmHg|cmHg|inHg|kgf?\s?\/\s?cm\s?(?:2|²)|kgf?\s?[·.-]?\s?cm|kgf?\s?[·.-]?\s?m|lbf?\s?[·.-]?\s?ft|ft\s?[·.-]?\s?lbf?|N\s?[·.-]?\s?m|Nm|kPa|MPa|bar|psi|kHz|Hz|µs|us|ms|µA|uA|mA|mV|kV|kW|W|V|A|kΩ|MΩ|Ω|rpm|g\/s|CCA|lit(?:er|re)s?|L|ml|kg|(?:°|deg)\s?[CF]|°|mm|%)`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+(?![\d,])|\d+(?:[.,]\d+)?)`;
const RANGE_SEP = String.raw`(?:-|–|~|to|hingga|sampai|dan|and)`;
const SPEC_RE = new RegExp(
  String.raw`${NUM}(?:\s*${RANGE_SEP}\s*${NUM})?\s*(${UNIT})(?![A-Za-z])`,
  "gi",
);
const PIN_RE = /\b(?:pin|kaki|terminal)\s*(?:no\.?\s*|#\s*)?(\d+(?:\s*(?:,|dan|and|&|\/|-)\s*\d+)*)/gi;

function canonNumber(value: string): string {
  const raw = /^\d{1,3}(,\d{3})+$/.test(value) ? value.replace(/,/g, "") : value.replace(",", ".");
  const n = Number(raw);
  return Number.isFinite(n) ? String(n) : value;
}

function canonUnit(unit: string): string {
  let u = unit.toLowerCase().replace(/[\s·.-]/g, "");
  if (u === "volt" || u === "volts") return "v";
  if (u === "ohm" || u === "ohms") return "ω";
  if (["kohm", "kohms", "kilohm", "kilohms", "kiloohm", "kiloohms"].includes(u)) return "kω";
  if (u === "amp" || u === "amps" || u === "ampere" || u === "amperes") return "a";
  if (u === "darjah" || u === "celsius") return "°c";
  if (u.startsWith("deg")) u = "°" + u.slice(3);
  if (u === "us") return "µs";
  if (u === "ua") return "µa";
  if (u === "ftlb" || u === "ftlbf" || u === "lbft" || u === "lbfft") return "lbft";
  if (/^lit(er|re)s?$/.test(u)) return "l";
  return u.replace("kgf", "kg").replace("²", "2");
}

type SpecHit = { text: string; pairs: string[] };

function specHits(text: string): SpecHit[] {
  const hits: SpecHit[] = [];
  for (const m of String(text ?? "").matchAll(SPEC_RE)) {
    const unit = canonUnit(m[3]);
    const nums = [m[1], m[2]].filter(Boolean) as string[];
    hits.push({ text: m[0].trim(), pairs: nums.map((n) => `${canonNumber(n)}|${unit}`) });
  }
  return hits;
}

function pinHits(text: string): SpecHit[] {
  const hits: SpecHit[] = [];
  for (const m of String(text ?? "").matchAll(PIN_RE)) {
    const nums = m[1].match(/\d+/g) ?? [];
    hits.push({ text: m[0].trim(), pairs: nums.map((n) => `${canonNumber(n)}|pin`) });
  }
  return hits;
}

function knownPairs(corpus: string): Set<string> {
  const set = new Set<string>();
  for (const h of [...specHits(corpus), ...pinHits(corpus)]) for (const p of h.pairs) set.add(p);
  return set;
}

export function numbersIn(text: string): Set<string> {
  const set = new Set<string>();
  for (const m of String(text ?? "").matchAll(/\d{1,3}(?:,\d{3})+(?![\d,])|\d+(?:[.,]\d+)?/g)) {
    set.add(canonNumber(m[0]));
  }
  return set;
}

export function findUnsourcedSpecs(text: string, corpus: string): string[] {
  const known = knownPairs(corpus);
  const flagged: string[] = [];
  for (const h of [...specHits(text), ...pinHits(text)]) {
    if (h.pairs.some((p) => !known.has(p))) flagged.push(h.text);
  }
  return [...new Set(flagged)];
}

// Nilai jangkaan (expected) sepadan dengan baris rujukan? Pasangan nombor+unit mesti ada dalam
// rujukan, dan nombor tanpa unit mesti ada dalam rujukan.
export function numbersSubset(text: string, source: string): boolean {
  if (findUnsourcedSpecs(text, source).length) return false;
  const allowed = numbersIn(source);
  return [...numbersIn(text)].every((n) => allowed.has(n));
}

// Varian enjin yang model mahu simpan mesti datang dari juruteknik (atau rekod car_models).
// Dalam teks juruteknik, saiz enjin mesti dalam konteks enjin ("enjin 1.8", "1.8 TGDi", "1.8L"),
// bukan bacaan ukuran ("1.8 bar"). Rekod car_models dianggap sahih.
export function variantConfirmed(variant: string, technicianText: string, recordVariant: string | null): boolean {
  const v = String(variant ?? "").trim();
  if (!v) return true;
  const cc = v.match(/\d\.\d/)?.[0];
  if (cc) {
    const n = cc.replace(".", "\\.");
    if (recordVariant && new RegExp(String.raw`(^|[^\d.])${n}(?!\d)`).test(recordVariant)) return true;
    // "1.5L"/"1.5T" (melekat) atau "1.5 TGDi" dikira saiz enjin; "1.5 l minyak" (isipadu) tidak.
    const engineContext = new RegExp(
      String.raw`(?:enjin|engine|varian|variant|model)\s*:?\s*${n}(?![\d.])|(^|[^\d.])${n}(?:\s*(?:tgdi|tgi|tdi|td|turbo|tsi|vvt\w*|cc|dohc|sohc)|[lt])(?![a-z])(?!\s*(?:minyak|oil|coolant|atf|air|fuel|petrol|diesel|gear|brake))`,
      "i",
    );
    return engineContext.test(technicianText);
  }
  return [technicianText, recordVariant ?? ""].join("\n").toLowerCase().includes(v.toLowerCase());
}

// Kod DTC (P/B/C/U + 4 aksara hex) dari teks bebas, huruf besar, tanpa pendua.
export function extractDtcs(text: string): string[] {
  const set = new Set<string>();
  for (const m of String(text ?? "").toUpperCase().matchAll(/\b([PBCU][0-9][0-9A-F]{3})\b/g)) set.add(m[1]);
  return [...set];
}

export const LEVEL_LABEL: Record<string, string> = {
  disahkan: "Disahkan",
  mungkin: "Mungkin",
  boleh_jadi: "Boleh jadi",
};

export const STATUS_LABEL: Record<string, string> = {
  buka: "buka",
  menunggu_ujian: "menunggu ujian",
  menunggu_semakan: "menunggu semakan Paan",
  selesai: "selesai",
  batal: "batal",
};

export function todayMalaysia(now = new Date()): string {
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kuala_Lumpur",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(now);
  return date;
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

// Bacaan mileage yang juruteknik taip: "85k", "85 ribu", "85,000 km", "mileage 85000", atau nombor
// 4-7 digit yang berdiri sendiri (bukan sebahagian kod DTC atau plat).
export function typedMileages(text: string): Set<number> {
  const out = new Set<number>();
  const t = String(text ?? "");
  for (const m of t.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|ribu|km)\b/gi)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(n)) out.add(Math.round(/^(k|ribu)$/i.test(m[2]) ? n * 1000 : n));
  }
  for (const m of t.matchAll(/(?:mileage|odo(?:meter)?|meter|batu)\s*:?\s*(\d[\d,]*)/gi)) {
    out.add(Number(m[1].replace(/,/g, "")));
  }
  for (const m of t.matchAll(/(?<![\w.,])(\d{1,3}(?:,\d{3})+|\d{4,7})(?![\w.,]?\d)(?![A-Za-z])/g)) {
    out.add(Number(m[1].replace(/,/g, "")));
  }
  return out;
}
