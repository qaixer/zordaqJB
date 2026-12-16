// Pitstop Sync Bot — /sync dari Telegram → GitHub Actions (repo pitstop-sync)
// Supabase Edge Function BARU (berasingan). Tidak mengubah bot utama / webhook booking.
// Tidak baca atau tulis mana-mana table.
//
// Aliran: Paan hantar /sync kepada bot "Zordaq_pitstop_bot" → function ni cetus
// workflow_dispatch "sync.yml" di GitHub → GitHub tarik data Pitstop dan hantar CSV
// melalui bot ZordaqJB Notification (secret di GitHub, bukan di sini).
//
// SECRETS yang perlu diset (Edge Functions → Secrets):
//   PITSTOP_BOT_TOKEN       = token bot Zordaq_pitstop_bot (BUKAN bot utama)
//   PITSTOP_WEBHOOK_SECRET  = kata rahsia bebas, guna masa setWebhook (secret_token)
//   PITSTOP_CHAT_ID         = chat ID Telegram Paan — hanya chat ni dilayan
//   PITSTOP_GITHUB_TOKEN    = GitHub fine-grained token: repo pitstop-sync sahaja,
//                             permission "Actions: Read and write" (ada tarikh luput)
//   PITSTOP_GITHUB_REPO     = (pilihan) default: qaixer/pitstop-sync

const ok = () => new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });

const HELP = [
  "Arahan Pitstop Sync",
  "",
  "Hari ini:",
  "/sync",
  "",
  "Satu hari:",
  "/sync 15/12/2026",
  "",
  "Julat tarikh:",
  "/sync 10/12/2026 - 15/12/2026",
  "/sync 10/12/2026 15/12/2026",
  "",
  "Senarai arahan:",
  "/help",
  "",
  "Sync berjalan di GitHub (tanpa PC), lebih kurang 2 minit.",
  "CSV dihantar oleh bot ZordaqJB Notification.",
  "Kalau dapat ❌ sesi tamat: login semula di PC (shortcut Pitstop Login), kemudian upload sesi ke GitHub.",
].join("\n");

// Banding secret dalam masa tetap (elak teka melalui masa respons)
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function tg(token: string, method: string, body: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json().catch(() => ({}));
}

// Terima 16/12/2026, 16-12-2026 atau 2026-12-16 → "2026-12-16". Tak sah → null.
export function parseDate(text: string): string | null {
  let y: number, m: number, d: number;
  let match = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (match) {
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else if ((match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

const SEPARATORS = new Set(["-", "–", "hingga", "sampai", "to"]);

// [] → {}; [d] → {from:d,to:d}; [d1,d2] → {from,to}. Ralat → {error}.
export function parseRange(args: string[]): { from?: string; to?: string; error?: string } {
  const parts = args.filter((a) => !SEPARATORS.has(a.toLowerCase()));
  if (parts.length === 0) return {};
  if (parts.length > 2) return { error: "terlalu banyak tarikh" };
  const from = parseDate(parts[0]);
  const to = parts.length === 2 ? parseDate(parts[1]) : from;
  if (!from || !to) return { error: `tarikh tak sah: ${!from ? parts[0] : parts[1]}` };
  if (to < from) return { error: "tarikh akhir sebelum tarikh mula" };
  return { from, to };
}

const fmt = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${Number(d)}/${Number(m)}/${y}`;
};

async function dispatch(range: { from?: string; to?: string }) {
  const token = Deno.env.get("PITSTOP_GITHUB_TOKEN") ?? "";
  const repo = Deno.env.get("PITSTOP_GITHUB_REPO") || "qaixer/pitstop-sync";
  if (!token) return { ok: false, msg: "PITSTOP_GITHUB_TOKEN belum diset di Supabase." };
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/sync.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "zordaq-pitstop-sync-bot",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ref: "main",
      inputs: { from: range.from ?? "", to: range.to ?? "", telegram: "true" },
    }),
  });
  if (res.status === 204) return { ok: true, msg: "" };
  await res.body?.cancel();
  if (res.status === 401) return { ok: false, msg: "GitHub token tak sah atau dah luput. Buat token baru dan kemas kini PITSTOP_GITHUB_TOKEN." };
  if (res.status === 403) return { ok: false, msg: "GitHub token tiada kebenaran Actions: Read and write untuk repo pitstop-sync." };
  if (res.status === 404) return { ok: false, msg: `Repo/workflow tak dijumpai (${repo}, sync.yml), atau token tiada akses repo tu.` };
  return { ok: false, msg: `GitHub balas ${res.status}.` };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");

  const secret = Deno.env.get("PITSTOP_WEBHOOK_SECRET") ?? "";
  if (!secret || !safeEqual(req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "", secret)) {
    return new Response("forbidden", { status: 403 });
  }

  const token = Deno.env.get("PITSTOP_BOT_TOKEN") ?? "";
  const allowedChat = Deno.env.get("PITSTOP_CHAT_ID") ?? "";
  if (!token || !allowedChat) return ok();

  const update = await req.json().catch(() => null);
  const msg = update?.message;
  const chatId = String(msg?.chat?.id ?? "");
  const text: string = msg?.text ?? "";
  if (!chatId || chatId !== allowedChat || !text.startsWith("/")) return ok();

  const reply = (t: string) => tg(token, "sendMessage", { chat_id: chatId, text: t });
  const parts = text.trim().split(/\s+/);
  const cmd = parts[0].split("@")[0].toLowerCase();

  try {
    if (cmd === "/start" || cmd === "/help") {
      await reply(HELP);
    } else if (cmd === "/sync") {
      const range = parseRange(parts.slice(1));
      if (range.error) {
        await reply(`Format tarikh salah (${range.error}). Contoh: /sync 10/12/2026 - 15/12/2026`);
        return ok();
      }
      const result = await dispatch(range);
      if (!result.ok) {
        await reply(`❌ Gagal mulakan sync: ${result.msg}`);
        return ok();
      }
      const label = !range.from ? "hari ini" : range.from === range.to ? fmt(range.from) : `${fmt(range.from)} – ${fmt(range.to!)}`;
      await reply(`⏳ Sync ${label} dimulakan di GitHub. CSV sampai melalui ZordaqJB Notification dalam lebih kurang 2 minit.`);
    } else {
      await reply("Arahan tak dikenali. Hantar /help.");
    }
  } catch (e) {
    console.error("pitstop-sync-bot", e instanceof Error ? e.message : e);
    await reply("❌ Ralat dalaman bot. Cuba lagi sebentar.").catch(() => {});
  }
  // Sentiasa 200 supaya Telegram tak hantar semula update yang sama
  return ok();
});
