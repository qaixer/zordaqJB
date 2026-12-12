// diag-agent: bot Telegram "zordaq diag" (Pembantu Diagnostik AI, Fasa 1).
// Edge function BARU dan berasingan. Tidak menyentuh bot ZordaqJB Notification atau zordaq scan.
//
// SECRETS (Supabase -> Edge Functions -> Secrets). Jangan letak nilai dalam kod, chat atau Git:
//   DIAG_TELEGRAM_BOT_TOKEN       token bot "zordaq diag" dari BotFather
//   DIAG_TELEGRAM_WEBHOOK_SECRET  kata rahsia bebas (A-Z a-z 0-9 _ -), dipakai sebagai secret_token masa setWebhook
//   DIAG_ANTHROPIC_API_KEY        API key Claude Console khas diagnostik (had ~USD 12 sebulan)
// PILIHAN:
//   DIAG_MODEL (default claude-sonnet-5-5), DIAG_SUMMARY_MODEL (default claude-haiku-5-5)
//   DIAG_MONTHLY_BUDGET_USD (default 12), DIAG_MAX_USER_MESSAGES (default 20)
// SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY disediakan automatik oleh Supabase.
//
// Semak bot (tanpa dedah token): GET ke URL function dengan header
//   X-Telegram-Bot-Api-Secret-Token: <DIAG_TELEGRAM_WEBHOOK_SECRET>
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@1.19.0";
import {
  type Actor,
  AgentRefusal,
  AgentTimeout,
  type CaseRow,
  ERROR_LOG_PREFIX,
  type Meter,
  newMeter,
  runAgentTurn,
  summariseCase,
} from "./agent.ts";
import { chunkText, isUuid, LEVEL_LABEL, normalizePlate, parseClose, parseCommand, STATUS_LABEL } from "./lib.ts";

const MAX_MESSAGES = Number(Deno.env.get("DIAG_MAX_USER_MESSAGES") || 20);
const BUDGET_USD = Number(Deno.env.get("DIAG_MONTHLY_BUDGET_USD") || 12);
const USD_TO_MYR = 4.15; // anggaran (plan 10 Dis 2026), untuk paparan sahaja
const OPEN_STATUSES = ["buka", "menunggu_ujian"];
const MAX_INPUT_CHARS = 3000;
// Had masa satu giliran Claude (bawah had wall-clock edge function), dan kunci sesi lebih panjang darinya.
const TURN_BUDGET_MS = 100_000;
const LOCK_SECONDS = 200;

const HELP = [
  "Bot diagnostik Zordaq",
  "",
  "/kes PLAT  buka kes (perlu job card terbuka) atau sambung kes sedia ada",
  "/kes  lihat kes aktif",
  "/senarai  kes yang masih terbuka",
  "/tutup punca: ...  (baris baru) kerja: ...  tutup kes, tunggu Paan sahkan",
  "   ringkas: /tutup coil 1 rosak | tukar coil 1",
  "/batal sebab  batalkan kes (contoh pelanggan tarik balik)",
  "/salah nota  tambah sebab pada cadangan yang ditanda salah",
  "",
  "Admin: /sahkan [PLAT], /bukasemula PLAT, /kos",
  "",
  "Selepas buka kes, taip sahaja maklumat atau keputusan ujian (nilai + unit). Bot hanya baca teks.",
].join("\n");

// ---------------------------------------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------------------------------------
type InlineButton = { text: string; callback_data: string };

async function tg(method: string, body: Record<string, unknown>) {
  const token = Deno.env.get("DIAG_TELEGRAM_BOT_TOKEN") ?? "";
  if (!token) throw new Error("Secret DIAG_TELEGRAM_BOT_TOKEN belum diset.");
  let res: Response;
  try {
    res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (_) {
    // Jangan bawa mesej asal: ia mengandungi URL dengan token bot.
    throw new Error(`Telegram ${method}: ralat rangkaian`);
  }
  const data = await res.json().catch(() => ({}));
  if (!data?.ok) console.error(`Telegram ${method} gagal: ${data?.error_code ?? res.status} ${data?.description ?? ""}`);
  return data;
}

async function send(chatId: number, text: string, buttons?: InlineButton[]) {
  const chunks = chunkText(text);
  for (let i = 0; i < chunks.length; i++) {
    const last = i === chunks.length - 1;
    await tg("sendMessage", {
      chat_id: chatId,
      text: chunks[i],
      disable_web_page_preview: true,
      ...(last && buttons?.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------------------------
function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function getActor(db: SupabaseClient, telegramUserId: number): Promise<Actor | null> {
  const { data, error } = await db.from("diag_telegram_users")
    .select("is_active, profiles(id, full_name, nickname, role, is_active)")
    .eq("telegram_user_id", telegramUserId)
    .maybeSingle();
  if (error) throw new Error(`Gagal semak pengguna: ${error.message}`);
  const profile = (Array.isArray(data?.profiles) ? data?.profiles[0] : data?.profiles) as
    | { id: string; full_name: string | null; nickname: string | null; role: string; is_active: boolean }
    | null
    | undefined;
  if (!data?.is_active || !profile?.is_active) return null;
  return {
    profileId: profile.id,
    name: profile.nickname || profile.full_name || "Juruteknik",
    telegramUserId,
    isAdmin: profile.role === "admin",
  };
}

async function loadCase(db: SupabaseClient, caseId: string): Promise<CaseRow | null> {
  const { data } = await db.from("diag_cases").select("*").eq("id", caseId).maybeSingle();
  return (data as CaseRow) ?? null;
}

async function getActiveCase(db: SupabaseClient, telegramUserId: number): Promise<CaseRow | null> {
  const { data } = await db.from("diag_telegram_sessions").select("active_case_id")
    .eq("telegram_user_id", telegramUserId).maybeSingle();
  return data?.active_case_id ? await loadCase(db, data.active_case_id) : null;
}

async function setActiveCase(db: SupabaseClient, telegramUserId: number, caseId: string | null) {
  await db.from("diag_telegram_sessions").upsert({
    telegram_user_id: telegramUserId,
    active_case_id: caseId,
    updated_at: new Date().toISOString(),
  });
}

// Lepas kunci hanya jika ia masih kunci kita (token = nilai busy_until semasa claim).
async function releaseLock(db: SupabaseClient, telegramUserId: number, token: string) {
  await db.from("diag_telegram_sessions").update({ busy_until: null }).eq("telegram_user_id", telegramUserId).eq(
    "busy_until",
    token,
  );
}

async function monthCost(db: SupabaseClient): Promise<number> {
  const { data, error } = await db.rpc("diag_month_cost_usd");
  if (error) throw new Error(`Gagal kira kos bulan ini: ${error.message}`);
  return Number(data ?? 0);
}

async function logMessage(db: SupabaseClient, row: {
  case_id: string | null;
  telegram_user_id: number;
  role: "user" | "assistant";
  content: string;
  model?: string;
  tokens_in?: number;
  tokens_out?: number;
  cost_usd?: number;
}): Promise<string | null> {
  const { data, error } = await db.from("diag_messages").insert(row).select("id").single();
  if (error) {
    console.error(`Log mesej gagal: ${error.message}`);
    return null;
  }
  return data.id as string;
}

function rm(usd: number) {
  return `RM${(usd * USD_TO_MYR).toFixed(2)}`;
}

function caseLabel(c: CaseRow) {
  return `${c.plate_no} (${STATUS_LABEL[c.status] ?? c.status})`;
}

// Buang apa-apa yang menyerupai token bot Telegram dari teks ralat (untuk log dan mesej).
function scrub(text: string): string {
  return text.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot<token>").replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-<key>");
}

function describeError(error: unknown): string {
  if (error instanceof AgentRefusal || error instanceof AgentTimeout) return error.message;
  if (error instanceof Anthropic.APIError) {
    const status = error.status;
    const msg = String(error.message ?? "");
    if (error instanceof Anthropic.APIConnectionTimeoutError) {
      return "Claude lambat menjawab (timeout). Cuba lagi sekejap lagi.";
    }
    if (status === undefined) return "Tak dapat hubungi Claude API (rangkaian). Cuba lagi sekejap lagi.";
    if (status === 401) return "API key Claude tidak sah (secret DIAG_ANTHROPIC_API_KEY). Paan perlu semak di Supabase secrets.";
    if (status === 403) return "Claude API tolak akses (403). Semak kebenaran API key di Claude Console.";
    if (status === 429) {
      return "Had Claude Console dicapai (429: had kadar atau had perbelanjaan bulanan). Semak Limits di Claude Console.";
    }
    const errorType = String((error.error as { error?: { type?: string } } | undefined)?.error?.type ?? "");
    if (errorType === "billing_error" || /credit balance|usage limits?|spend limit/i.test(msg)) {
      return "Kredit Claude API habis atau had perbelanjaan bulanan Claude Console dicapai. Tambah kredit atau naikkan had di Claude Console.";
    }
    if (errorType === "overloaded_error" || status === 529) return "Claude sedang sibuk (overloaded). Cuba lagi sekejap lagi.";
    if (status >= 500) return `Server Claude sedang bermasalah (${status}). Cuba lagi sekejap lagi.`;
    return `Ralat Claude API (${status}): ${msg.slice(0, 200)}`;
  }
  return scrub(`Ralat: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
}

async function budgetBlock(db: SupabaseClient): Promise<string | null> {
  const used = await monthCost(db);
  if (used >= BUDGET_USD) {
    return `⛔ Had bajet bulan ini dicapai: USD ${used.toFixed(2)} (${rm(used)}) daripada USD ${BUDGET_USD} (${
      rm(BUDGET_USD)
    }). Bot berhenti panggil Claude sehingga bulan depan atau Paan naikkan had (DIAG_MONTHLY_BUDGET_USD).`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Kes
// ---------------------------------------------------------------------------------------------
async function caseSummary(db: SupabaseClient, c: CaseRow): Promise<string> {
  const [{ data: model }, { data: steps }, { data: hyps }] = await Promise.all([
    c.car_model_id
      ? db.from("car_models").select("brand, model, variant").eq("id", c.car_model_id).maybeSingle()
      : Promise.resolve({ data: null }),
    db.from("diag_steps").select("step_no, test, status").eq("case_id", c.id).order("step_no"),
    db.from("diag_hypotheses").select("cause, level, created_at").eq("case_id", c.id).order("created_at", {
      ascending: false,
    }).limit(10),
  ]);
  const latestAt = hyps?.[0]?.created_at;
  const lines = [
    `Kes ${caseLabel(c)}`,
    `Model: ${model ? [model.brand, model.model, model.variant].filter(Boolean).join(" ") : c.car_desc ?? "-"}`,
    `Varian enjin: ${c.engine_variant ?? "-"} | Mileage: ${c.mileage_km ?? "-"} km`,
    `DTC: ${c.dtcs?.length ? c.dtcs.join(", ") : "-"}`,
    `Simptom: ${c.symptoms ?? "-"}`,
    `Mesej: ${c.message_count}/${MAX_MESSAGES}`,
  ];
  if (steps?.length) {
    lines.push("Langkah:");
    for (const s of steps) lines.push(`${s.step_no}. [${s.status}] ${s.test}`);
  }
  const latest = (hyps ?? []).filter((h) => h.created_at === latestAt);
  if (latest.length) {
    lines.push("Punca:");
    for (const h of latest) lines.push(`- ${LEVEL_LABEL[h.level] ?? h.level}: ${h.cause}`);
  }
  return lines.join("\n");
}

async function logMeter(db: SupabaseClient, caseId: string, actor: Actor, meter: Meter, note: string) {
  if (!meter.cost && !meter.tokensIn) return;
  await logMessage(db, {
    case_id: caseId,
    telegram_user_id: actor.telegramUserId,
    role: "assistant",
    content: `${ERROR_LOG_PREFIX} ${note}`.slice(0, 1000),
    model: meter.model,
    tokens_in: meter.tokensIn,
    tokens_out: meter.tokensOut,
    cost_usd: meter.cost,
  });
}

async function agentReply(
  db: SupabaseClient,
  chatId: number,
  actor: Actor,
  caseRow: CaseRow,
  userText: string,
  logUser = true,
) {
  if (!OPEN_STATUSES.includes(caseRow.status)) {
    await send(
      chatId,
      `Kes ${caseLabel(caseRow)} sudah ditutup. Buka kes lain dengan /kes PLAT${
        actor.isAdmin ? " atau /bukasemula " + caseRow.plate_no : ""
      }.`,
    );
    return;
  }
  if (logUser && caseRow.message_count >= MAX_MESSAGES) {
    await send(
      chatId,
      `⛔ Had ${MAX_MESSAGES} mesej untuk kes ${caseRow.plate_no} sudah dicapai (kawalan kos). Tutup kes dengan /tutup, atau minta Paan naikkan had.`,
    );
    return;
  }
  const blocked = await budgetBlock(db);
  if (blocked) {
    await send(chatId, blocked);
    return;
  }

  let userMessageId: string | null = null;
  if (logUser) {
    userMessageId = await logMessage(db, {
      case_id: caseRow.id,
      telegram_user_id: actor.telegramUserId,
      role: "user",
      content: userText,
    });
    if (!userMessageId) {
      await send(chatId, "❌ Mesej tidak dapat direkod (ralat pangkalan data). Cuba hantar semula.");
      return;
    }
  }
  const fresh = (await loadCase(db, caseRow.id)) ?? caseRow;
  await tg("sendChatAction", { chat_id: chatId, action: "typing" });

  const meter = newMeter();
  let result;
  try {
    result = await runAgentTurn({
      db,
      caseRow: fresh,
      actor,
      userText,
      userMessageId,
      maxMessages: MAX_MESSAGES,
      meter,
      deadline: Date.now() + TURN_BUDGET_MS,
    });
  } catch (error) {
    const reason = describeError(error);
    console.error(`Agent gagal: ${scrub(error instanceof Error ? error.message : String(error))}`);
    // Kos pusingan yang sudah berjalan tetap direkod supaya had bajet tepat.
    await logMeter(db, fresh.id, actor, meter, reason);
    const saved = meter.saved.length
      ? `\nSudah disimpan sebelum ralat: ${meter.saved.join(", ")}. Jangan hantar semula keputusan yang sama; taip "teruskan" untuk sambung.`
      : logUser
      ? "\nMesej anda sudah direkod. Cuba hantar semula bila sedia."
      : "\nTaip maklumat kes untuk sambung.";
    await send(chatId, `❌ ${reason}${saved}`);
    return;
  }

  let text = result.text;
  if (result.flaggedSpecs.length) {
    text += `\n\n⚠️ Semakan automatik: nilai ini tiada dalam rujukan disahkan atau mesej anda: ${
      result.flaggedSpecs.join(", ")
    }. Anggap belum disahkan, semak manual.`;
  }
  const after = await loadCase(db, fresh.id);
  const left = MAX_MESSAGES - (after?.message_count ?? fresh.message_count);
  if (left <= 3) text += `\n\nBaki mesej kes ini: ${Math.max(left, 0)}.`;
  try {
    const used = await monthCost(db) + meter.cost;
    if (used >= BUDGET_USD * 0.8) {
      text += `\n\n⚠️ Kos API bulan ini USD ${used.toFixed(2)} (${rm(used)}) daripada had USD ${BUDGET_USD}.`;
    }
  } catch (_) {
    // kos hanya untuk paparan
  }

  const messageId = await logMessage(db, {
    case_id: fresh.id,
    telegram_user_id: actor.telegramUserId,
    role: "assistant",
    content: text,
    model: meter.model,
    tokens_in: meter.tokensIn,
    tokens_out: meter.tokensOut,
    cost_usd: meter.cost,
  });
  // Jangan hilang rekod kos jika log jawapan gagal (had bajet bergantung padanya).
  if (!messageId) await logMeter(db, fresh.id, actor, meter, "log jawapan gagal; rekod kos sahaja");
  await send(chatId, text, messageId ? [{ text: "❌ Cadangan salah", callback_data: `salah:${messageId}` }] : []);
}

async function openCase(db: SupabaseClient, chatId: number, actor: Actor, args: string) {
  const plate = normalizePlate(args);
  if (!plate) {
    await send(chatId, "Format: /kes WXX1234");
    return;
  }
  const { data: jobs, error } = await db.from("job_cards")
    .select("id, status, customer_complaint, mileage_km, created_at")
    .eq("plate_no", plate)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Gagal baca job card: ${error.message}`);
  const open = (jobs ?? []).filter((j) => j.status !== "Collected");
  if (!open.length) {
    await send(
      chatId,
      jobs?.length
        ? `Semua job card untuk ${plate} sudah Collected. Buka job card baru dalam app dulu.`
        : `Tiada job card untuk ${plate}. Buka job card dalam app dulu, kemudian /kes ${plate}.`,
    );
    return;
  }

  const { data: existing } = await db.from("diag_cases").select("*")
    .in("job_card_id", open.map((j) => j.id))
    .in("status", [...OPEN_STATUSES, "menunggu_semakan"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) {
    const c = existing as CaseRow;
    if (c.status === "menunggu_semakan") {
      await send(
        chatId,
        `Kes ${plate} untuk job card ini sedang menunggu semakan Paan.${
          actor.isAdmin ? ` Guna /sahkan ${plate} atau /bukasemula ${plate}.` : ""
        }`,
      );
      return;
    }
    await setActiveCase(db, actor.telegramUserId, c.id);
    await send(chatId, `Sambung kes sedia ada.\n\n${await caseSummary(db, c)}\n\nTaip maklumat atau keputusan ujian.`);
    return;
  }

  const job = open[0];
  const { data: vehicle } = await db.from("vehicles").select("car_model, car_model_id").eq("plate_no", plate)
    .maybeSingle();
  let variant: string | null = null;
  let modelText = vehicle?.car_model ?? "tiada rekod model";
  if (vehicle?.car_model_id) {
    const { data: model } = await db.from("car_models").select("brand, model, variant").eq(
      "id",
      vehicle.car_model_id,
    ).maybeSingle();
    if (model) {
      variant = model.variant ?? null;
      modelText = [model.brand, model.model, model.variant].filter(Boolean).join(" ");
    }
  }
  const { data: created, error: insertError } = await db.from("diag_cases").insert({
    job_card_id: job.id,
    plate_no: plate,
    car_model_id: vehicle?.car_model_id ?? null,
    car_desc: vehicle?.car_model ?? null,
    engine_variant: variant,
    mileage_km: job.mileage_km ?? null,
    channel: "telegram",
    opened_by: actor.profileId,
  }).select("*").single();
  if (insertError) {
    // Juruteknik lain baru buka kes untuk job card yang sama (unique index kes terbuka).
    if (insertError.code === "23505") {
      const { data: other } = await db.from("diag_cases").select("*").eq("job_card_id", job.id)
        .in("status", [...OPEN_STATUSES, "menunggu_semakan"]).order("created_at", { ascending: false }).limit(1)
        .maybeSingle();
      if (other) {
        const c = other as CaseRow;
        if (OPEN_STATUSES.includes(c.status)) await setActiveCase(db, actor.telegramUserId, c.id);
        await send(chatId, `Kes untuk job card ini baru dibuka oleh juruteknik lain.\n\n${await caseSummary(db, c)}`);
        return;
      }
    }
    throw new Error(`Gagal buka kes: ${insertError.message}`);
  }
  const caseRow = created as CaseRow;
  await setActiveCase(db, actor.telegramUserId, caseRow.id);
  await send(
    chatId,
    `Kes dibuka: ${plate}\nModel: ${modelText}\nJob card: ${job.status}${
      job.customer_complaint ? `\nAduan: ${job.customer_complaint}` : ""
    }\n\nSedang semak...`,
  );
  // Arahan pembukaan tidak dilog sebagai mesej juruteknik (tidak makan kuota 20 mesej).
  await agentReply(
    db,
    chatId,
    actor,
    caseRow,
    `/kes ${plate} (kes baru dibuka). Semak maklumat yang belum ada dan kes lama yang serupa.`,
    false,
  );
}

async function closeCase(db: SupabaseClient, chatId: number, actor: Actor, args: string) {
  const c = await getActiveCase(db, actor.telegramUserId);
  if (!c || !OPEN_STATUSES.includes(c.status)) {
    await send(chatId, "Tiada kes terbuka yang aktif. Pilih kes dengan /kes PLAT dulu.");
    return;
  }
  const parsed = parseClose(args);
  if (!parsed) {
    await send(chatId, "Format:\n/tutup punca: coil 1 rosak\nkerja: tukar coil 1\n\natau: /tutup coil 1 rosak | tukar coil 1");
    return;
  }
  const { error } = await db.rpc("diag_case_close", {
    p_case_id: c.id,
    p_profile_id: actor.profileId,
    p_cause: parsed.cause,
    p_fix_done: parsed.fixDone,
    p_system: parsed.system,
    p_component: parsed.component,
  });
  if (error) {
    await send(chatId, `❌ Gagal tutup kes: ${error.message}`);
    return;
  }
  await send(chatId, `✅ Kes ${c.plate_no} ditutup. Status: menunggu semakan Paan.\nPunca: ${parsed.cause}`);

  const closed = (await loadCase(db, c.id)) ?? c;
  const blocked = await budgetBlock(db);
  if (blocked) {
    await send(chatId, `Ringkasan tidak dibuat. ${blocked}`);
    return;
  }
  const meter = newMeter();
  try {
    const summary = await summariseCase({
      db,
      caseRow: closed,
      actor,
      cause: parsed.cause,
      fixDone: parsed.fixDone,
      meter,
      deadline: Date.now() + TURN_BUDGET_MS,
    });
    let text = summary.text;
    if (summary.flaggedSpecs.length) {
      text += `\n\n⚠️ Semakan automatik: nilai ini tiada dalam rujukan disahkan atau mesej juruteknik: ${
        summary.flaggedSpecs.join(", ")
      }.`;
    }
    const summaryId = await logMessage(db, {
      case_id: c.id,
      telegram_user_id: actor.telegramUserId,
      role: "assistant",
      content: text,
      model: meter.model,
      tokens_in: meter.tokensIn,
      tokens_out: meter.tokensOut,
      cost_usd: meter.cost,
    });
    if (!summaryId) await logMeter(db, c.id, actor, meter, "log ringkasan gagal; rekod kos sahaja");
    await send(
      chatId,
      `Ringkasan kes:\n${text}`,
      actor.isAdmin ? [{ text: "✅ Sahkan punca", callback_data: `sahkan:${c.id}` }] : [],
    );
  } catch (error) {
    const reason = describeError(error);
    await logMeter(db, c.id, actor, meter, `ringkasan: ${reason}`);
    await send(chatId, `Ringkasan gagal (${reason}). Kes tetap ditutup.`);
  }
}

async function cancelCase(db: SupabaseClient, chatId: number, actor: Actor, args: string) {
  const c = await getActiveCase(db, actor.telegramUserId);
  if (!c || !OPEN_STATUSES.includes(c.status)) {
    await send(chatId, "Tiada kes terbuka yang aktif.");
    return;
  }
  const { data: changed, error } = await db.from("diag_cases").update({ status: "batal" }).eq("id", c.id).in(
    "status",
    OPEN_STATUSES,
  ).select("id");
  if (error) {
    await send(chatId, `❌ Gagal batal: ${error.message}`);
    return;
  }
  if (!changed?.length) {
    const now = await loadCase(db, c.id);
    await send(chatId, `Kes ${now ? caseLabel(now) : c.plate_no} tidak dibatalkan kerana statusnya sudah berubah.`);
    return;
  }
  await logMessage(db, {
    case_id: c.id,
    telegram_user_id: actor.telegramUserId,
    role: "user",
    content: `/batal ${args}`.trim(),
  });
  await send(chatId, `Kes ${c.plate_no} dibatalkan.`);
}

async function findCaseForAdmin(db: SupabaseClient, actor: Actor, args: string, statuses: string[]) {
  const plate = normalizePlate(args);
  if (!plate) {
    const active = await getActiveCase(db, actor.telegramUserId);
    return active && statuses.includes(active.status) ? active : null;
  }
  const { data } = await db.from("diag_cases").select("*").eq("plate_no", plate).in("status", statuses)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data as CaseRow) ?? null;
}

async function verifyCase(db: SupabaseClient, chatId: number, actor: Actor, caseId: string) {
  const { error } = await db.rpc("diag_case_verify", { p_case_id: caseId, p_admin_profile_id: actor.profileId });
  const c = await loadCase(db, caseId);
  if (error) {
    await send(chatId, `❌ Gagal sahkan: ${error.message}`);
    return;
  }
  await send(chatId, `✅ Punca disahkan. Kes ${c?.plate_no ?? ""} selesai dan akan muncul dalam carian kes lama.`);
}

async function feedbackNote(db: SupabaseClient, chatId: number, actor: Actor, args: string) {
  const note = args.trim().slice(0, 1000);
  if (!note) {
    await send(chatId, "Format: /salah sebab cadangan itu salah (contoh: spec salah, langkah tak sesuai).");
    return;
  }
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: pending } = await db.from("diag_feedback").select("id")
    .eq("telegram_user_id", actor.telegramUserId).is("note", null).gte("created_at", since)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (pending) {
    await db.from("diag_feedback").update({ note }).eq("id", pending.id);
    await send(chatId, "Nota dicatat untuk semakan Paan.");
    return;
  }
  const c = await getActiveCase(db, actor.telegramUserId);
  if (!c) {
    await send(chatId, "Tiada kes aktif. Tekan butang ❌ Cadangan salah pada jawapan bot dulu.");
    return;
  }
  const { data: lastReply } = await db.from("diag_messages").select("id").eq("case_id", c.id).eq("role", "assistant")
    .not("content", "like", `${ERROR_LOG_PREFIX}%`)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  const { error } = await db.from("diag_feedback").insert({
    case_id: c.id,
    message_id: lastReply?.id ?? null,
    reported_by: actor.profileId,
    telegram_user_id: actor.telegramUserId,
    note,
  });
  if (error) {
    // Jawapan itu sudah ditanda: tambah nota pada tanda sedia ada.
    if (error.code === "23505" && lastReply) {
      await db.from("diag_feedback").update({ note }).eq("message_id", lastReply.id).eq(
        "telegram_user_id",
        actor.telegramUserId,
      );
    } else {
      await send(chatId, `❌ Gagal catat: ${error.message}`);
      return;
    }
  }
  await send(chatId, "Dicatat sebagai cadangan salah untuk semakan Paan.");
}

async function listCases(db: SupabaseClient, chatId: number) {
  const { data } = await db.from("diag_cases").select("*").in("status", [...OPEN_STATUSES, "menunggu_semakan"])
    .order("created_at", { ascending: false }).limit(15);
  const rows = (data ?? []) as CaseRow[];
  if (!rows.length) {
    await send(chatId, "Tiada kes terbuka.");
    return;
  }
  await send(chatId, ["Kes terbuka:", ...rows.map((c) => `- ${caseLabel(c)} ${c.symptoms ? "· " + c.symptoms.slice(0, 60) : ""}`)].join("\n"));
}

// ---------------------------------------------------------------------------------------------
// Penghala
// ---------------------------------------------------------------------------------------------
type TgUser = { id: number };
type TgChat = { id: number; type: string };
type TgMessage = { message_id: number; from?: TgUser; chat: TgChat; text?: string };
type TgCallback = { id: string; from: TgUser; data?: string; message?: TgMessage };

async function handleMessage(db: SupabaseClient, msg: TgMessage) {
  if (msg.chat?.type !== "private" || !msg.from || msg.from.id !== msg.chat.id) return; // private chat sahaja
  const chatId = msg.chat.id;
  const actor = await getActor(db, msg.from.id);
  if (!actor) {
    await send(chatId, `Akaun Telegram ini belum didaftarkan untuk bot diagnostik. Beri ID ini kepada Paan: ${msg.from.id}`);
    return;
  }
  const text = (msg.text ?? "").trim();
  if (!text) {
    await send(chatId, "Bot ini hanya baca teks buat masa ini. Taip nilai dan unit keputusan ujian.");
    return;
  }
  if (text.length > MAX_INPUT_CHARS) {
    await send(chatId, `Mesej terlalu panjang (maksimum ${MAX_INPUT_CHARS} aksara). Ringkaskan dan hantar semula.`);
    return;
  }

  const command = parseCommand(text);
  if (command && ["start", "help", "bantuan"].includes(command.name)) {
    await send(chatId, HELP);
    return;
  }

  const { data: lockToken, error: claimError } = await db.rpc("diag_session_claim", {
    p_telegram_user_id: actor.telegramUserId,
    p_seconds: LOCK_SECONDS,
  });
  if (claimError) throw new Error(`Gagal ambil kunci sesi: ${claimError.message}`);
  if (!lockToken) {
    await send(chatId, "⏳ Mesej sebelum ini masih diproses. Tunggu jawapan, kemudian hantar semula.");
    return;
  }

  try {
    if (!command) {
      const c = await getActiveCase(db, actor.telegramUserId);
      if (!c) {
        await send(chatId, "Tiada kes aktif. Mula dengan /kes PLAT (contoh /kes WXX1234).");
        return;
      }
      await agentReply(db, chatId, actor, c, text);
      return;
    }
    switch (command.name) {
      case "kes": {
        if (command.args) await openCase(db, chatId, actor, command.args);
        else {
          const c = await getActiveCase(db, actor.telegramUserId);
          await send(chatId, c ? await caseSummary(db, c) : "Tiada kes aktif. Guna /kes PLAT.");
        }
        return;
      }
      case "senarai":
        await listCases(db, chatId);
        return;
      case "tutup":
        await closeCase(db, chatId, actor, command.args);
        return;
      case "batal":
        await cancelCase(db, chatId, actor, command.args);
        return;
      case "salah":
        await feedbackNote(db, chatId, actor, command.args);
        return;
      case "sahkan": {
        if (!actor.isAdmin) {
          await send(chatId, "Hanya Paan (admin) boleh sahkan punca.");
          return;
        }
        const c = await findCaseForAdmin(db, actor, command.args, ["menunggu_semakan"]);
        if (!c) {
          await send(chatId, "Tiada kes menunggu semakan untuk itu. Format: /sahkan PLAT");
          return;
        }
        await verifyCase(db, chatId, actor, c.id);
        return;
      }
      case "bukasemula": {
        if (!actor.isAdmin) {
          await send(chatId, "Hanya Paan (admin) boleh buka semula kes.");
          return;
        }
        const c = await findCaseForAdmin(db, actor, command.args, ["menunggu_semakan", "selesai", "batal"]);
        if (!c) {
          await send(chatId, "Tiada kes tertutup untuk plat itu. Format: /bukasemula PLAT");
          return;
        }
        const { error } = await db.rpc("diag_case_reopen", { p_case_id: c.id, p_admin_profile_id: actor.profileId });
        if (error) {
          await send(chatId, `❌ Gagal buka semula: ${error.message}`);
          return;
        }
        await setActiveCase(db, actor.telegramUserId, c.id);
        await send(chatId, `Kes ${c.plate_no} dibuka semula (menunggu ujian). Pengesahan punca dikosongkan.`);
        return;
      }
      case "kos": {
        if (!actor.isAdmin) {
          await send(chatId, "Hanya admin.");
          return;
        }
        const used = await monthCost(db);
        await send(chatId, `Kos API diagnostik bulan ini: USD ${used.toFixed(4)} (${rm(used)}). Had: USD ${BUDGET_USD} (${rm(BUDGET_USD)}).`);
        return;
      }
      default:
        await send(chatId, `Arahan tidak dikenali.\n\n${HELP}`);
    }
  } finally {
    await releaseLock(db, actor.telegramUserId, String(lockToken));
  }
}

async function handleCallback(db: SupabaseClient, cb: TgCallback) {
  const chatId = cb.message?.chat?.id;
  const answer = (text: string) => tg("answerCallbackQuery", { callback_query_id: cb.id, text });
  if (!chatId || cb.message?.chat?.type !== "private") {
    await answer("");
    return;
  }
  const actor = await getActor(db, cb.from.id);
  if (!actor) {
    await answer("Akaun belum didaftarkan.");
    return;
  }
  const [kind, id] = String(cb.data ?? "").split(":");
  if (!isUuid(id)) {
    await answer("Butang tidak sah.");
    return;
  }

  if (kind === "salah") {
    const { data: message } = await db.from("diag_messages").select("id, case_id").eq("id", id).eq("role", "assistant")
      .maybeSingle();
    if (!message?.case_id) {
      await answer("Mesej tidak dijumpai.");
      return;
    }
    const { error } = await db.from("diag_feedback").insert({
      case_id: message.case_id,
      message_id: message.id,
      reported_by: actor.profileId,
      telegram_user_id: actor.telegramUserId,
    });
    if (error && error.code !== "23505") {
      await answer("Gagal catat.");
      return;
    }
    await answer(error ? "Sudah ditanda sebelum ini." : "Ditanda: cadangan salah.");
    if (!error) await send(chatId, "Dicatat untuk semakan Paan. Taip /salah sebab (pilihan) untuk tambah nota.");
    return;
  }

  if (kind === "sahkan") {
    if (!actor.isAdmin) {
      await answer("Hanya admin boleh sahkan.");
      return;
    }
    await answer("Mengesahkan...");
    await verifyCase(db, chatId, actor, id);
    return;
  }

  await answer("Butang tidak dikenali.");
}

async function handleUpdate(db: SupabaseClient, update: Record<string, unknown>) {
  if (update.callback_query) return await handleCallback(db, update.callback_query as TgCallback);
  if (update.message) return await handleMessage(db, update.message as TgMessage);
  // edited_message dan jenis lain diabaikan
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const ok = () => new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } });

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

Deno.serve(async (req) => {
  const secret = Deno.env.get("DIAG_TELEGRAM_WEBHOOK_SECRET") ?? "";
  const given = req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!secret || !safeEqual(given, secret)) return new Response("Unauthorized", { status: 401 });

  const db = serviceClient();

  if (req.method === "GET") {
    // Semakan kesihatan: token tidak dicetak; hanya username bot.
    const me = await tg("getMe", {}).catch(() => null);
    let cost: number | null = null;
    try {
      cost = await monthCost(db);
    } catch (_) {
      cost = null;
    }
    return new Response(
      JSON.stringify({
        ok: Boolean(me?.ok),
        bot_username: me?.result?.username ?? null,
        anthropic_key_set: Boolean(Deno.env.get("DIAG_ANTHROPIC_API_KEY")),
        month_cost_usd: cost,
        budget_usd: BUDGET_USD,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  }
  if (req.method !== "POST") return new Response("POST required", { status: 405 });

  const update = await req.json().catch(() => null);
  if (!update || typeof update.update_id !== "number") return ok();

  // Elak proses berulang bila Telegram hantar semula update yang sama.
  const { error } = await db.from("diag_telegram_updates").insert({ update_id: update.update_id });
  if (error) {
    if (error.code === "23505") return ok();
    console.error(`Simpan update_id gagal: ${error.message}`);
    return new Response("DB error", { status: 500 });
  }

  const work = handleUpdate(db, update).catch(async (error) => {
    console.error(`handleUpdate gagal: ${scrub(error instanceof Error ? error.message : String(error))}`);
    // Beritahu pengguna berdaftar sahaja (jangan dedah ralat dalaman kepada orang luar).
    const chatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id;
    const fromId = update?.message?.from?.id ?? update?.callback_query?.from?.id;
    const isPrivate = (update?.message?.chat?.type ?? update?.callback_query?.message?.chat?.type) === "private";
    if (chatId && fromId && isPrivate) {
      const actor = await getActor(db, fromId).catch(() => null);
      if (actor) await send(chatId, `❌ ${describeError(error)}`).catch(() => {});
    }
  });
  // Balas Telegram segera; kerja diteruskan di latar (elak Telegram hantar semula bila Claude lambat).
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(work);
  else await work;
  return ok();
});
