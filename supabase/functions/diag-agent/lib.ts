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
// corpus MESTI hanya mengandungi: nilai baris rujukan disahkan + teks yang juruteknik taip sendiri.
// Jangan masukkan konteks kes (tarikh, plat, id, kiraan mesej) atau teks yang model tulis.
// Had: warna wayar dan part number tidak dapat dikesan di sini (dikawal oleh arahan sistem).
const UNIT = String.raw`(?:volts?|mV|kV|V|mA|A|kΩ|MΩ|Ω|k?ohms?|kgf\s?[·.-]?\s?m|lb[\s·.-]?ft|N\s?[·.-]?\s?m|Nm|kPa|MPa|bar|psi|kHz|Hz|ms|rpm|°\s?[CF]|mm|%)`;
const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const SPEC_RE = new RegExp(
  String.raw`${NUM}(?:\s*(?:-|–|~|to|hingga|sampai)\s*${NUM})?\s*(${UNIT})(?![A-Za-z])`,
  "gi",
);
const PIN_RE = /\bpin\s*(?:no\.?\s*|#\s*)?(\d+)/gi;

function canonNumber(value: string): string {
  const n = Number(value.replace(",", "."));
  return Number.isFinite(n) ? String(n) : value;
}

export function numbersIn(text: string): Set<string> {
  const set = new Set<string>();
  for (const m of String(text ?? "").matchAll(/\d+(?:[.,]\d+)?/g)) set.add(canonNumber(m[0]));
  return set;
}

export function findUnsourcedSpecs(text: string, corpus: string): string[] {
  const known = numbersIn(corpus);
  const flagged: string[] = [];
  for (const m of String(text ?? "").matchAll(SPEC_RE)) {
    const nums = [m[1], m[2]].filter(Boolean) as string[];
    if (nums.some((n) => !known.has(canonNumber(n)))) flagged.push(m[0].trim());
  }
  for (const m of String(text ?? "").matchAll(PIN_RE)) {
    if (!known.has(canonNumber(m[1]))) flagged.push(m[0].trim());
  }
  return [...new Set(flagged)];
}

// Semua nombor dalam `text` ada dalam `source`? (untuk expected lawan nilai baris rujukan)
export function numbersSubset(text: string, source: string): boolean {
  const allowed = numbersIn(source);
  return [...numbersIn(text)].every((n) => allowed.has(n));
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
