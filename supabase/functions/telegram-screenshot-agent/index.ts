// Zordaq Scan Bot — screenshot appointment → template /appointment
// Supabase Edge Function BARU (berasingan). Tidak mengubah sistem sedia ada.
//
// SECRETS yang perlu diset (Edge Functions → Secrets):
//   SCAN_BOT_TOKEN        = token bot KEDUA dari @BotFather
//   SCAN_WEBHOOK_SECRET   = kata rahsia bebas (cth: <rahsia-sendiri>), guna masa setWebhook
//   SCAN_CHAT_ID          = user ID Telegram Paan (dari @userinfobot) — hanya Paan boleh guna bot ni
//                           (jika kosong, guna TELEGRAM_CHAT_ID sedia ada)
//   ANTHROPIC_API_KEY     = API key dari console.anthropic.com
//   ANTHROPIC_MODEL       = (pilihan) default: claude-haiku-5-5
//
// PILIHAN B sahaja (auto masuk booking tanpa forward):
//   AUTO_SUBMIT           = true
//   MAIN_WEBHOOK_URL      = https://<project-ref>.supabase.co/functions/v1/telegram-appointment-webhook
//   (guna TELEGRAM_WEBHOOK_SECRET sedia ada — tak perlu set baru)

import { encodeBase64 } from "jsr:@std/encoding@1/base64";

type Extracted = {
  tarikh: string | null;      // DD/MM/YYYY
  masa: string | null;        // HH:MM (24 jam)
  tempoh_minit: number | null;
  pelanggan: string | null;
  telefon: string | null;
  no_plat: string | null;
  model: string | null;
  kerja: string[] | null;
};

const ok = () => new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });

function todayMY() {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "2-digit", year: "numeric" }).format(now);
  const day = new Intl.DateTimeFormat("ms-MY", { timeZone: "Asia/Kuala_Lumpur", weekday: "long" }).format(now);
  return `${date} (${day})`;
}

async function tg(token: string, method: string, body: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json().catch(() => ({}));
}

async function downloadTelegramFile(token: string, fileId: string) {
  const info = await tg(token, "getFile", { file_id: fileId });
  const path = info?.result?.file_path;
  if (!path) throw new Error("Gagal dapatkan fail dari Telegram");
  const res = await fetch(`https://api.telegram.org/file/bot${token}/${path}`);
  if (!res.ok) throw new Error(`Download gambar gagal (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

const SYSTEM_PROMPT = `Kamu pembantu bengkel kereta Zordaq Motorsports JB. Tugas kamu: baca screenshot appointment (biasanya dari WhatsApp Business) dan caption, kemudian keluarkan data booking.

Peraturan:
- Pulangkan JSON SAHAJA, tiada teks lain, tiada markdown.
- Format: {"tarikh":"DD/MM/YYYY","masa":"HH:MM","tempoh_minit":60,"pelanggan":"","telefon":"","no_plat":"","model":"","kerja":["..."]}
- Jika maklumat tiada, isi null. JANGAN reka maklumat.
- Tahun: jika gambar tiada tahun, pilih tarikh AKAN DATANG yang hari minggunya sepadan dengan yang tertulis (cth "Fri, 25 Dec").
- Masa dalam format 24 jam. Jika ada julat (09:00–10:00), masa = masa mula, tempoh_minit = beza minit.
- Abaikan lokasi/alamat (itu alamat bengkel).
- Nama, telefon, no plat, model kereta dan kerja biasanya dari CAPTION.
- no_plat: huruf besar tanpa jarak (cth JVG2401).
- telefon: format +60xxxxxxxxx jika boleh.
- kerja: senarai kerja, satu item setiap kerja.`;

async function extractWithAI(image: Uint8Array, mediaType: string, caption: string): Promise<Extracted> {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
  const model = Deno.env.get("ANTHROPIC_MODEL") || "claude-haiku-5-5";
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model,
      max_tokens: 800,
      system: SYSTEM_PROMPT,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: encodeBase64(image) } },
          { type: "text", text: `Tarikh hari ini: ${todayMY()}\nCaption: ${caption || "(tiada caption)"}` },
        ],
      }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `AI gagal (${res.status})`);
  const text: string = data?.content?.find((c: { type: string }) => c.type === "text")?.text ?? "";
  const jsonText = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!jsonText) throw new Error("AI tidak pulangkan data yang sah");
  return JSON.parse(jsonText);
}

function buildTemplate(d: Extracted) {
  const kerja = (d.kerja ?? []).filter(Boolean);
  return [
    "/appointment",
    `Tarikh: ${d.tarikh ?? ""}`,
    `Masa: ${d.masa ?? ""}`,
    `Tempoh: ${d.tempoh_minit ? `${d.tempoh_minit} minit` : ""}`,
    `Pelanggan: ${d.pelanggan ?? ""}`,
    `Telefon: ${d.telefon ?? ""}`,
    `No Plat: ${(d.no_plat ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")}`,
    `Model: ${d.model ?? ""}`,
    "Kerja:",
    ...kerja.map((k, i) => `${i + 1}. ${k}`),
  ].join("\n");
}

function missingFields(d: Extracted) {
  const missing: string[] = [];
  if (!d.tarikh) missing.push("Tarikh");
  if (!d.masa) missing.push("Masa");
  if (!d.no_plat) missing.push("No Plat");
  if (!d.kerja?.length) missing.push("Kerja");
  return missing;
}

async function autoSubmit(template: string, message: Record<string, any>) {
  const url = Deno.env.get("MAIN_WEBHOOK_URL") ?? "";
  const secret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") ?? "";
  if (!url || !secret) throw new Error("MAIN_WEBHOOK_URL / TELEGRAM_WEBHOOK_SECRET belum diset");
  // Nombor offset supaya message_id tak bertembung dengan mesej bot utama
  const fakeId = 1_000_000_000 + Number(message.message_id);
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({
      update_id: fakeId,
      message: { message_id: fakeId, chat: message.chat, from: message.from, date: message.date, text: template },
    }),
  });
  if (!res.ok) throw new Error(`Sistem booking tolak (${res.status})`);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST required", { status: 405 });

  const secret = Deno.env.get("SCAN_WEBHOOK_SECRET") ?? "";
  if (!secret || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  const token = Deno.env.get("SCAN_BOT_TOKEN") ?? "";
  const allowedChat = Deno.env.get("SCAN_CHAT_ID") || Deno.env.get("TELEGRAM_CHAT_ID") || "";
  const update = await req.json().catch(() => null);
  const message = update?.message;
  if (!message?.chat?.id || String(message.chat.id) !== allowedChat) {
    console.log(`Diabaikan: chat ${message?.chat?.id} bukan chat yang dibenarkan`);
    return ok();
  }
  const chatId = message.chat.id;

  // Gambar: sama ada dihantar sebagai "photo" atau sebagai "file"
  let fileId = "";
  let mediaType = "image/jpeg";
  if (message.photo?.length) {
    fileId = message.photo[message.photo.length - 1].file_id;
  } else if (message.document?.mime_type?.startsWith("image/")) {
    fileId = message.document.file_id;
    mediaType = message.document.mime_type;
  }

  if (!fileId) {
    await tg(token, "sendMessage", {
      chat_id: chatId,
      text: "Hantar screenshot appointment.\nTaip caption sekali: nama, telefon, no plat, model, kerja.\nCth: Farhan 0167308748 JVG2401 X70 Service Ceramic",
    });
    return ok();
  }

  try {
    await tg(token, "sendChatAction", { chat_id: chatId, action: "typing" });
    const image = await downloadTelegramFile(token, fileId);
    const data = await extractWithAI(image, mediaType, String(message.caption ?? ""));
    const template = buildTemplate(data);
    const missing = missingFields(data);
    const auto = (Deno.env.get("AUTO_SUBMIT") ?? "").toLowerCase() === "true";

    if (missing.length) {
      await tg(token, "sendMessage", { chat_id: chatId, text: `⚠️ Belum lengkap: ${missing.join(", ")}\nBetulkan dulu sebelum hantar ke bot utama:` });
      await tg(token, "sendMessage", { chat_id: chatId, text: template });
    } else if (auto) {
      await autoSubmit(template, message);
      await tg(token, "sendMessage", { chat_id: chatId, text: `✅ Dihantar ke sistem booking:\n\n${template}` });
    } else {
      await tg(token, "sendMessage", { chat_id: chatId, text: "✅ Semak, kemudian forward mesej di bawah ke bot utama:" });
      await tg(token, "sendMessage", { chat_id: chatId, text: template });
    }
  } catch (error) {
    console.error(error);
    await tg(token, "sendMessage", { chat_id: chatId, text: `❌ Gagal proses gambar: ${error instanceof Error ? error.message : String(error)}` });
  }
  return ok(); // sentiasa 200 supaya Telegram tak hantar semula berulang kali
});
