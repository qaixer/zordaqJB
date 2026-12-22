// Tindakan Web UI diagnostik. Setiap tindakan terima actor yang SUDAH disahkan oleh index.ts.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk@1.19.0";
import {
  type Actor,
  addUsage,
  AgentRefusal,
  AgentTimeout,
  anthropicClient,
  buildCaseContext,
  type CaseRow,
  type Ctx,
  ERROR_LOG_PREFIX,
  loadAllowedSources,
  type Meter,
  newMeter,
  runAgentTurn,
  summariseCase,
  withDeadline,
} from "../diag-agent/agent.ts";
import { findUnsourcedSpecs } from "../diag-agent/lib.ts";
import {
  ACTIVE_STATUSES,
  ApiError,
  type Body,
  casePatch,
  citableText,
  EXPLAIN_SYSTEM_PROMPT,
  MAX_INPUT_CHARS,
  needUuid,
  OPEN_STATUSES,
  optionalUuid,
  type RequestRow,
  requestView,
  resultFlag,
  resultPatch,
  scrub,
  technicianFacts,
  text,
  WEB_SYSTEM_PROMPT,
} from "./lib.ts";

// Had yang sama dengan bot (secret sama), dan kos dikira bersama melalui diag_messages.
const MAX_MESSAGES = Number(Deno.env.get("DIAG_MAX_USER_MESSAGES") || 20);
const BUDGET_USD = Number(Deno.env.get("DIAG_MONTHLY_BUDGET_USD") || 12);
const MAX_EXPLAINS = 20;
const TURN_BUDGET_MS = 100_000;
const LOCK_SECONDS = 200;
const RECENT_FULL_MESSAGES = 6;

export type Deps = { db: SupabaseClient; actor: Actor; background: (work: Promise<unknown>) => void };

function dbFail(what: string, error: { message: string; code?: string }): never {
  // P0001 = raise exception dari function/trigger kita sendiri: mesejnya memang untuk pengguna.
  if (error.code === "P0001") throw new ApiError(409, "ditolak", error.message);
  throw new Error(`${what}: ${error.message}`);
}

async function loadCase(db: SupabaseClient, id: string): Promise<CaseRow> {
  const { data, error } = await db.from("diag_cases").select("*").eq("id", id).maybeSingle();
  if (error) dbFail("Gagal baca kes", error);
  if (!data) throw new ApiError(404, "tiada", "Kes tidak dijumpai.");
  return data as CaseRow;
}

function requireOpen(c: CaseRow) {
  if (!OPEN_STATUSES.includes(c.status)) {
    throw new ApiError(409, "status", `Kes ini berstatus ${c.status}, bukan kes terbuka.`);
  }
}

async function logMessage(db: SupabaseClient, row: Record<string, unknown>): Promise<string> {
  const { data, error } = await db.from("diag_messages").insert(row).select("id").single();
  if (error) dbFail("Gagal rekod mesej", error);
  return data.id as string;
}

function meterColumns(meter: Meter) {
  return { model: meter.model, tokens_in: meter.tokensIn, tokens_out: meter.tokensOut, cost_usd: meter.cost };
}

// Simpan jawapan AI bersama kos (cuba dua kali: jawapan ini sudah dibayar). Jika tetap gagal, rekod kos
// sahaja (had bajet bergantung padanya). Panggil di LUAR try yang merekod kos, supaya kos tidak dikira dua kali.
async function logReply(db: SupabaseClient, caseId: string | null, content: string, meter: Meter): Promise<string> {
  const row = { case_id: caseId, role: "assistant", content, ...meterColumns(meter) };
  try {
    return await logMessage(db, row);
  } catch (_) {
    await new Promise((r) => setTimeout(r, 500));
  }
  try {
    return await logMessage(db, row);
  } catch (error) {
    console.error(`Simpan jawapan gagal: ${scrub(error instanceof Error ? error.message : String(error))}`);
    await logCostOnly(db, caseId, meter, "log jawapan gagal; rekod kos sahaja");
    const saved = meter.saved.length ? ` Sudah disimpan: ${meter.saved.join(", ")}.` : "";
    throw new ApiError(500, "simpan", `AI sudah menjawab tetapi jawapan gagal disimpan.${saved}`);
  }
}

async function logCostOnly(db: SupabaseClient, caseId: string | null, meter: Meter, note: string) {
  if (!meter.cost && !meter.tokensIn) return;
  const { error } = await db.from("diag_messages").insert({
    case_id: caseId,
    role: "assistant",
    content: `${ERROR_LOG_PREFIX} ${note}`.slice(0, 1000),
    ...meterColumns(meter),
  });
  if (error) console.error(`Rekod kos gagal: ${error.message}`);
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError || error instanceof AgentRefusal || error instanceof AgentTimeout) return error.message;
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "Claude lambat menjawab. Cuba lagi sekejap lagi.";
  if (error instanceof Anthropic.APIConnectionError) return "Tak dapat hubungi Claude API. Cuba lagi sekejap lagi.";
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 0;
    const type = String((error.error as { error?: { type?: string } } | undefined)?.error?.type ?? "");
    if (type === "billing_error" || /credit balance|usage limits?|spend limit/i.test(String(error.message))) {
      return "Kredit atau had perbelanjaan Claude Console habis. Paan perlu semak Claude Console.";
    }
    if (status === 401 || status === 403) return `API key Claude ditolak (${status}). Paan perlu semak Supabase secrets.`;
    if (status === 429) return "Had Claude API dicapai (429). Cuba lagi sekejap lagi.";
    if (status >= 500) return "Claude sedang sibuk atau bermasalah. Cuba lagi sekejap lagi.";
    return `Ralat Claude API (${status}).`;
  }
  return "Ralat dalaman. Cuba lagi.";
}

async function assertBudget(db: SupabaseClient) {
  const { data, error } = await db.rpc("diag_month_cost_usd");
  if (error) dbFail("Gagal kira kos bulan ini", error);
  const used = Number(data ?? 0);
  if (used >= BUDGET_USD) {
    throw new ApiError(429, "bajet", `Had bajet AI bulan ini dicapai (USD ${used.toFixed(2)} daripada USD ${BUDGET_USD}).`);
  }
}

// Nota keputusan ujian ditaip dalam borang, jadi nombornya boleh dipetik oleh AI.
async function citable(db: SupabaseClient, c: CaseRow): Promise<string[]> {
  const { data, error } = await db.from("diag_test_results").select("note").eq("case_id", c.id).not("note", "is", null);
  if (error) dbFail("Gagal baca nota keputusan", error);
  return citableText(c, (data ?? []).map((r) => r.note));
}

const BUSY = () => new ApiError(409, "sibuk", "Kes ini sedang diproses. Tunggu sehingga siap.");

// Jawapan 'ok' | 'sibuk' | 'status' daripada RPC tulis tanpa AI.
async function requireOk(db: SupabaseClient, caseId: string, outcome: unknown) {
  if (outcome === "ok") return;
  if (outcome === "sibuk") throw BUSY();
  requireOpen(await loadCase(db, caseId));
  throw new ApiError(409, "status", "Status kes baru berubah. Cuba lagi.");
}

// Analisis bekerja dengan data kes semasa ia bermula. Jangan ubah data itu di tengah jalan.
async function assertIdle(db: SupabaseClient, caseId: string) {
  const { data, error } = await db.rpc("diag_web_case_busy", { p_case_id: caseId });
  if (error) dbFail("Gagal semak kunci kes", error);
  if (data === true) throw BUSY();
}

// Bila rujukan kes ini terakhir ditarik balik atau model/enjin ditukar (null = tidak pernah).
async function outdatedSince(db: SupabaseClient, caseId: string): Promise<string | null> {
  const { data, error } = await db.from("diag_web_requests").select("created_at").eq("case_id", caseId)
    .eq("kind", "lapuk").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) dbFail("Gagal semak rujukan lapuk", error);
  return data?.created_at ?? null;
}

// Enjin dikira sah hanya jika orang mengisinya dalam borang. Bot menyalin varian car_models (contoh "OLD"
// atau saiz yang salah) sebagai engine_variant, jadi nilai yang ada sahaja tidak cukup.
async function engineConfirmed(db: SupabaseClient, c: CaseRow): Promise<boolean> {
  if (!c.engine_variant) return false;
  const { data, error } = await db.from("diag_web_requests").select("input").eq("case_id", c.id).eq("kind", "enjin")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) dbFail("Gagal semak pengesahan enjin", error);
  return data?.input === c.engine_variant;
}

// Bilangan bacaan yang diisi atau dibetulkan tanpa AI selepas AI terakhir membaca kes ini (web atau Telegram).
// Bacaan yang direkod oleh AI sendiri tidak dikira.
async function unreviewedResults(db: SupabaseClient, caseId: string): Promise<number> {
  const [entries, web, bot] = await Promise.all([
    db.from("diag_web_requests").select("input, created_at").eq("case_id", caseId).eq("kind", "bacaan"),
    db.from("diag_web_requests").select("created_at").eq("case_id", caseId).eq("kind", "analisis").eq("status", "siap")
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("diag_messages").select("role, created_at").eq("case_id", caseId).not("telegram_user_id", "is", null)
      .not("content", "like", `${ERROR_LOG_PREFIX}%`).order("created_at", { ascending: false }).limit(20),
  ]);
  for (const r of [entries, web, bot]) if (r.error) dbFail("Gagal kira bacaan baru", r.error);
  // Giliran bot bermula pada mesej juruteknik yang mendahului jawapan terakhir.
  const turns = bot.data ?? [];
  const reply = turns.findIndex((m) => m.role === "assistant");
  const asked = reply < 0 ? undefined : turns.slice(reply).find((m) => m.role === "user");
  const since = Math.max(0, ...[web.data?.created_at, asked?.created_at].filter(Boolean).map((t) => Date.parse(t)));
  return new Set((entries.data ?? []).filter((e) => Date.parse(e.created_at) > since).map((e) => e.input)).size;
}

async function requestById(db: SupabaseClient, id: string) {
  const { data, error } = await db.from("diag_web_requests")
    .select("id, kind, status, error, busy_until, created_at, finished_at, reply_message_id").eq("id", id).single();
  if (error) dbFail("Gagal baca permintaan", error);
  return requestView(data as RequestRow);
}

async function finish(db: SupabaseClient, id: string, error: string | null, replyId: string | null = null) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { error: dbError } = await db.rpc("diag_web_request_finish", {
      p_id: id,
      p_error: error,
      p_reply_message_id: replyId,
    });
    if (!dbError) return;
    console.error(`Tamatkan permintaan gagal (cubaan ${attempt}): ${dbError.message}`);
    if (attempt < 3) await new Promise((r) => setTimeout(r, 500 * attempt));
  }
  // Jangan gagal di sini: kunci akan luput sendiri selepas LOCK_SECONDS.
}

// Ambil kunci kes, jalankan `start` sebelum membalas, kemudian kerja panjang (jika ada) di latar.
// `start` pulangkan kerja latar, atau null jika sudah siap. Ralat dalam mana-mana bahagian direkod.
async function withRequest(
  deps: Deps,
  opts: { id: string; caseId: string; kind: string; input: string | null },
  start: () => Promise<(() => Promise<string | null>) | null>,
) {
  const { db, actor } = deps;
  const { data, error } = await db.rpc("diag_web_request_claim", {
    p_id: opts.id,
    p_case_id: opts.caseId,
    p_profile_id: actor.profileId,
    p_kind: opts.kind,
    p_input: opts.input,
    p_seconds: LOCK_SECONDS,
  });
  if (error) dbFail("Gagal ambil kunci kes", error);
  if (data === "ulangan") return { request: await requestById(db, opts.id), duplicate: true };
  if (data !== "ok") throw BUSY();

  let work: (() => Promise<string | null>) | null;
  try {
    work = await start();
  } catch (e) {
    await finish(db, opts.id, describeError(e));
    throw e;
  }
  if (!work) {
    await finish(db, opts.id, null);
  } else {
    const run = work;
    deps.background((async () => {
      try {
        await finish(db, opts.id, null, await run());
      } catch (e) {
        console.error(`diag-web ${opts.kind} gagal: ${scrub(e instanceof Error ? e.message : String(e))}`);
        await finish(db, opts.id, describeError(e));
      }
    })());
  }
  return { request: await requestById(db, opts.id), duplicate: false };
}

// ---------------------------------------------------------------------------------------------
// Baca
// ---------------------------------------------------------------------------------------------
async function listCases({ db }: Deps, body: Body) {
  const jobCardId = optionalUuid(body, "job_card_id");
  let query = db.from("diag_cases")
    .select("id, job_card_id, plate_no, car_desc, engine_variant, dtcs, symptoms, status, channel, created_at, closed_at")
    .order("created_at", { ascending: false }).limit(50);
  query = jobCardId ? query.eq("job_card_id", jobCardId) : query.in("status", ACTIVE_STATUSES);
  const { data, error } = await query;
  if (error) dbFail("Gagal baca senarai kes", error);
  return { cases: data };
}

async function getCase({ db, actor }: Deps, body: Body) {
  const c = await loadCase(db, needUuid(body, "case_id"));
  const [job, model, steps, results, hyps, messages, cause, feedback, request, explains, stale, outdatedAt, confirmed, unreviewed] = await Promise.all([
    db.from("job_cards").select("id, status, customer_complaint, mileage_km, check_in_date").eq("id", c.job_card_id)
      .maybeSingle(),
    c.car_model_id
      ? db.from("car_models").select("id, brand, model, variant").eq("id", c.car_model_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    db.from("diag_steps").select(
      "id, step_no, test, purpose, expected, status, created_at, reference:diag_reference_data(id, item, value, unit, condition, source)",
    ).eq("case_id", c.id).order("step_no"),
    db.from("diag_test_results").select("id, step_id, value, unit, flag, note, entered_by, created_at").eq("case_id", c.id)
      .order("created_at"),
    db.from("diag_hypotheses").select("id, cause, level, evidence, step_ids, created_at").eq("case_id", c.id)
      .order("created_at", { ascending: false }).limit(20),
    // 200 mesej TERKINI, kemudian disusun semula ikut masa.
    db.from("diag_messages").select("id, role, content, cost_usd, created_at").eq("case_id", c.id)
      .not("content", "like", `${ERROR_LOG_PREFIX}%`).order("created_at", { ascending: false }).limit(200),
    db.from("diag_confirmed_causes").select(
      "cause, fix_done, system, component, closed_by, verified_by, verified_at, comeback",
    ).eq("case_id", c.id).maybeSingle(),
    db.from("diag_feedback").select("id, message_id, note, reported_by").eq("case_id", c.id),
    db.from("diag_web_requests")
      .select("id, kind, status, error, busy_until, created_at, finished_at, reply_message_id").eq("case_id", c.id)
      .in("kind", ["analisis", "terang", "tutup", "batal"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("diag_web_requests").select("id, input, outdated, created_at, message:diag_messages!reply_message_id(content)")
      .eq("case_id", c.id).eq("kind", "terang").eq("status", "siap").order("created_at"),
    db.rpc("diag_web_stale_steps", { p_case_id: c.id }),
    outdatedSince(db, c.id),
    engineConfirmed(db, c),
    unreviewedResults(db, c.id),
  ]);
  for (const r of [job, model, steps, results, hyps, messages, cause, feedback, request, explains, stale]) {
    if (r.error) dbFail("Gagal baca kes", r.error);
  }
  const latest = hyps.data?.[0]?.created_at;
  // Rujukan yang diubah, dinyahaktif atau bukan untuk kereta ini bukan lagi spec yang disahkan: sorok nilainya.
  const withdrawn = new Set<unknown>((stale.data ?? []) as string[]);
  // Jawapan dan punca AI sebelum itu mungkin menyebut nilai lama: skrin mesti menandakannya.
  const isOutdated = (at: string) => withdrawn.size > 0 || (outdatedAt !== null && Date.parse(at) <= Date.parse(outdatedAt));
  const shownSteps = (steps.data ?? []).map(({ reference, ...step }) => {
    const ref = (Array.isArray(reference) ? reference[0] : reference) as Record<string, unknown> | null | undefined;
    if (!ref) return { ...step, expected: null, reference: null };
    if (!withdrawn.has(step.id)) return { ...step, reference: { ...ref, verified: true } };
    return {
      ...step,
      test: `${step.test} [Rujukan ditarik balik: abaikan nilai dalam langkah ini, semak manual.]`,
      expected: null,
      reference: { id: ref.id, verified: false },
    };
  });
  return {
    case: c,
    job_card: job.data,
    car_model: model.data,
    engine_confirmed: confirmed,
    steps: shownSteps,
    // Penerangan mungkin menyalin nilai jangkaan. Jika nilai itu sudah ditarik balik, jangan papar lagi.
    explanations: (explains.data ?? []).map((e) => {
      const message = (Array.isArray(e.message) ? e.message[0] : e.message) as { content: string } | null | undefined;
      const outdated = e.outdated || withdrawn.size > 0;
      return {
        id: e.id,
        step_id: e.input,
        outdated,
        content: outdated ? null : message?.content ?? null,
        created_at: e.created_at,
      };
    }),
    results: results.data,
    unreviewed_results: unreviewed,
    hypotheses: (hyps.data ?? []).filter((h) => h.created_at === latest).map((h) => ({ ...h, outdated: isOutdated(h.created_at) })),
    messages: (messages.data ?? []).reverse().map(({ cost_usd, ...m }) => ({
      ...m,
      outdated: m.role === "assistant" && isOutdated(m.created_at),
      ...(actor.isAdmin ? { cost_usd } : {}),
    })),
    cause: cause.data,
    feedback: feedback.data,
    request: request.data ? requestView(request.data as RequestRow) : null,
    limits: { messages_used: c.message_count, messages_max: MAX_MESSAGES },
  };
}

async function getRequest({ db }: Deps, body: Body) {
  const id = needUuid(body, "request_id");
  const { data, error } = await db.from("diag_web_requests").select("id").eq("id", id).maybeSingle();
  if (error) dbFail("Gagal baca permintaan", error);
  if (!data) throw new ApiError(404, "tiada", "Permintaan tidak dijumpai.");
  return { request: await requestById(db, id) };
}

async function usage({ db }: Deps) {
  const { data, error } = await db.rpc("diag_month_cost_usd");
  if (error) dbFail("Gagal kira kos", error);
  return { month_cost_usd: Number(data ?? 0), budget_usd: BUDGET_USD };
}

// ---------------------------------------------------------------------------------------------
// Tulis tanpa AI
// ---------------------------------------------------------------------------------------------
async function activeCaseFor(db: SupabaseClient, jobCardId: string): Promise<CaseRow | null> {
  const { data, error } = await db.from("diag_cases").select("*").eq("job_card_id", jobCardId)
    .in("status", ACTIVE_STATUSES).maybeSingle();
  if (error) dbFail("Gagal baca kes", error);
  return data as CaseRow | null;
}

async function openCase({ db, actor }: Deps, body: Body) {
  const jobCardId = needUuid(body, "job_card_id");
  const existing = await activeCaseFor(db, jobCardId);
  if (existing) return { case: existing, created: false };

  const { data: job, error: jobError } = await db.from("job_cards").select("id, plate_no, status, mileage_km")
    .eq("id", jobCardId).maybeSingle();
  if (jobError) dbFail("Gagal baca job card", jobError);
  if (!job) throw new ApiError(404, "tiada", "Job card tidak dijumpai.");
  if (job.status === "Collected") {
    throw new ApiError(409, "status", "Job card ini sudah Collected. Kes diagnostik perlukan job card yang terbuka.");
  }
  const { data: vehicle, error: vehicleError } = await db.from("vehicles").select("car_model, car_model_id")
    .eq("plate_no", job.plate_no).maybeSingle();
  if (vehicleError) dbFail("Gagal baca kenderaan", vehicleError);

  // engine_variant SENGAJA kosong: varian dalam car_models tidak semestinya enjin (contoh "OLD").
  // Juruteknik sahkan enjin melalui update_case sebelum analisis pertama.
  const { data: created, error } = await db.from("diag_cases").insert({
    job_card_id: job.id,
    plate_no: job.plate_no,
    car_model_id: vehicle?.car_model_id ?? null,
    car_desc: vehicle?.car_model ?? null,
    mileage_km: job.mileage_km ?? null,
    channel: "app",
    opened_by: actor.profileId,
  }).select("*").single();
  if (error) {
    // Orang lain baru buka kes untuk job card yang sama (index unik kes terbuka).
    const other = error.code === "23505" ? await activeCaseFor(db, jobCardId) : null;
    if (other) return { case: other, created: false };
    dbFail("Gagal buka kes", error);
  }
  return { case: created, created: true };
}

async function updateCase({ db, actor }: Deps, body: Body) {
  const id = needUuid(body, "case_id");
  const patch = casePatch(body);
  if (!Object.keys(patch).length) throw new ApiError(400, "input", "Tiada medan untuk disimpan.");
  if (patch.car_model_id) {
    const [current, { data, error }] = await Promise.all([
      loadCase(db, id),
      db.from("car_models").select("id").eq("id", patch.car_model_id).eq("is_active", true).maybeSingle(),
    ]);
    if (error) dbFail("Gagal baca model", error);
    // Model yang sudah ada pada kes boleh dihantar semula walaupun kini tidak aktif.
    if (!data && patch.car_model_id !== current.car_model_id) throw new ApiError(400, "input", "Model kereta tidak dijumpai atau tidak aktif.");
  }
  const { data, error } = await db.rpc("diag_web_case_update", {
    p_case_id: id,
    p_profile_id: actor.profileId,
    p_patch: patch,
  });
  if (error) dbFail("Gagal simpan kes", error);
  await requireOk(db, id, data);
  return { case: await loadCase(db, id) };
}

async function saveResult({ db, actor }: Deps, body: Body) {
  const id = needUuid(body, "result_id");
  const { data, error } = await db.rpc("diag_web_save_result", {
    p_id: id,
    p_case_id: needUuid(body, "case_id"),
    p_step_id: optionalUuid(body, "step_id"),
    p_profile_id: actor.profileId,
    p_value: text(body, "value", 500, true),
    p_unit: text(body, "unit", 40),
    p_flag: resultFlag(body),
    p_note: text(body, "note", 1000),
  });
  if (error) dbFail("Gagal simpan keputusan", error);
  return { result_id: id, created: data === true };
}

// Betulkan bacaan yang tersalah taip. Pemilik bacaan atau admin, semasa kes masih terbuka.
async function editResult({ db, actor }: Deps, body: Body) {
  const patch = resultPatch(body);
  const id = needUuid(body, "result_id");
  const { data: row, error: readError } = await db.from("diag_test_results").select("id, case_id, entered_by")
    .eq("id", id).maybeSingle();
  if (readError) dbFail("Gagal baca keputusan", readError);
  if (!row) throw new ApiError(404, "tiada", "Keputusan tidak dijumpai.");
  if (!actor.isAdmin && row.entered_by !== actor.profileId) {
    throw new ApiError(403, "akses", "Hanya orang yang mengisi atau admin boleh membetulkan keputusan ini.");
  }
  const { data, error } = await db.rpc("diag_web_edit_result", {
    p_id: id,
    p_profile_id: actor.profileId,
    p_patch: patch,
  });
  if (error) dbFail("Gagal simpan keputusan", error);
  await requireOk(db, row.case_id, data);
  return { result_id: id };
}

async function skipStep({ db }: Deps, body: Body) {
  const id = needUuid(body, "step_id");
  const { data: step, error: readError } = await db.from("diag_steps").select("id, case_id, status").eq("id", id)
    .maybeSingle();
  if (readError) dbFail("Gagal baca langkah", readError);
  if (!step) throw new ApiError(404, "tiada", "Langkah tidak dijumpai.");
  requireOpen(await loadCase(db, step.case_id));
  await assertIdle(db, step.case_id);
  const skip = body.skip !== false;
  const { data, error } = await db.from("diag_steps").update({ status: skip ? "dilangkau" : "dicadang" }).eq("id", id)
    .eq("status", skip ? "dicadang" : "dilangkau").select("id");
  if (error) dbFail("Gagal simpan langkah", error);
  if (!data?.length && step.status !== (skip ? "dilangkau" : "dicadang")) {
    throw new ApiError(409, "status", `Langkah ini berstatus ${step.status}.`);
  }
  return { step_id: id, status: skip ? "dilangkau" : "dicadang" };
}

async function saveFeedback({ db, actor }: Deps, body: Body) {
  const messageId = needUuid(body, "message_id");
  const note = text(body, "note", 1000) || null;
  const { data: message, error: readError } = await db.from("diag_messages").select("id, case_id").eq("id", messageId)
    .eq("role", "assistant").maybeSingle();
  if (readError) dbFail("Gagal baca mesej", readError);
  if (!message?.case_id) throw new ApiError(404, "tiada", "Jawapan tidak dijumpai.");
  // Index unik sedia ada bergantung pada telegram_user_id (NULL untuk web), jadi semak sendiri.
  const { data: existing, error: existingError } = await db.from("diag_feedback").select("id")
    .eq("message_id", messageId).eq("reported_by", actor.profileId).limit(1);
  if (existingError) dbFail("Gagal baca maklum balas", existingError);
  const { error } = existing?.length
    ? await db.from("diag_feedback").update(note ? { note } : { message_id: messageId }).eq("id", existing[0].id)
    : await db.from("diag_feedback").insert({
      case_id: message.case_id,
      message_id: messageId,
      reported_by: actor.profileId,
      note,
    });
  if (error) dbFail("Gagal simpan maklum balas", error);
  return { saved: true };
}

function adminOnly(actor: Actor) {
  if (!actor.isAdmin) throw new ApiError(403, "akses", "Hanya admin boleh buat tindakan ini.");
}

async function verifyCase({ db, actor }: Deps, body: Body) {
  adminOnly(actor);
  const id = needUuid(body, "case_id");
  const { error } = await db.rpc("diag_case_verify", { p_case_id: id, p_admin_profile_id: actor.profileId });
  if (error) dbFail("Gagal sahkan", error);
  return { case: await loadCase(db, id) };
}

async function reopenCase({ db, actor }: Deps, body: Body) {
  adminOnly(actor);
  const id = needUuid(body, "case_id");
  const { error } = await db.rpc("diag_case_reopen", { p_case_id: id, p_admin_profile_id: actor.profileId });
  if (error?.code === "23505") {
    throw new ApiError(409, "status", "Job card ini sudah ada kes lain yang terbuka.");
  }
  if (error) dbFail("Gagal buka semula", error);
  return { case: await loadCase(db, id) };
}

async function cancelCase(deps: Deps, body: Body) {
  const { db } = deps;
  const caseId = needUuid(body, "case_id");
  const reason = text(body, "reason", 500, true);
  return await withRequest(deps, { id: needUuid(body, "request_id"), caseId, kind: "batal", input: reason }, async () => {
    const { data, error } = await db.from("diag_cases").update({ status: "batal" }).eq("id", caseId)
      .in("status", OPEN_STATUSES).select("id");
    if (error) dbFail("Gagal batalkan kes", error);
    if (!data?.length) requireOpen(await loadCase(db, caseId));
    return null;
  });
}

// ---------------------------------------------------------------------------------------------
// Dengan AI
// ---------------------------------------------------------------------------------------------
function withFlags(reply: string, flagged: string[]) {
  return flagged.length
    ? `${reply}\n\n⚠️ Semakan automatik: nilai ini tiada dalam rujukan disahkan atau data juruteknik: ${
      flagged.join(", ")
    }. Anggap belum disahkan, semak manual.`
    : reply;
}

async function analyse(deps: Deps, body: Body) {
  const { db, actor } = deps;
  const caseId = needUuid(body, "case_id");
  const typed = text(body, "text", MAX_INPUT_CHARS);
  const requestId = needUuid(body, "request_id");
  return await withRequest(
    deps,
    { id: requestId, caseId, kind: "analisis", input: typed || null },
    async () => {
      const c = await loadCase(db, caseId);
      requireOpen(c);
      if (!await engineConfirmed(db, c)) throw new ApiError(409, "varian", "Sahkan varian enjin sebelum analisis.");
      // Kereta yang memang tiada dalam Car Model: skrin mesti minta pengesahan dan hantar no_model = true.
      if (!c.car_model_id && body.no_model !== true) {
        throw new ApiError(409, "model", "Pilih model kereta dulu. Tanpa model, AI tidak boleh cari data rujukan.");
      }
      if (c.message_count >= MAX_MESSAGES) {
        throw new ApiError(429, "had_mesej", `Had ${MAX_MESSAGES} mesej untuk kes ini sudah dicapai (kawalan kos).`);
      }
      await assertBudget(db);
      // Dilog walaupun tanpa teks, supaya setiap panggilan Sonnet dikira dalam had mesej kes.
      const userText = typed || "Analisis maklumat dan keputusan ujian terkini, kemudian beri langkah seterusnya.";
      const userMessageId = await logMessage(db, { case_id: caseId, role: "user", content: userText });
      const { error } = await db.from("diag_web_requests").update({ user_message_id: userMessageId }).eq("id", requestId);
      if (error) console.error(`Pautan mesej gagal: ${error.message}`);

      return async () => {
        const fresh = await loadCase(db, caseId);
        const meter = newMeter();
        const outdatedAt = await outdatedSince(db, caseId);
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
            systemPrompt: WEB_SYSTEM_PROMPT,
            recentFull: RECENT_FULL_MESSAGES,
            technicianFacts: technicianFacts(fresh),
            citable: await citable(db, fresh),
            engineLocked: true,
            contextNote: outdatedAt
              ? "[NOTA SISTEM] Rujukan atau model/enjin kes ini pernah ditukar. Jangan guna nilai jangkaan daripada jawapan lama: panggil search_reference semula."
              : undefined,
          });
        } catch (error) {
          await logCostOnly(db, caseId, meter, describeError(error));
          if (!meter.saved.length) throw error;
          console.error(`diag-web analisis separuh jalan: ${scrub(error instanceof Error ? error.message : String(error))}`);
          throw new ApiError(502, "separa", `${describeError(error)} Sudah disimpan sebelum ralat: ${meter.saved.join(", ")}.`);
        }
        return await logReply(db, caseId, withFlags(result.text, result.flaggedSpecs), meter);
      };
    },
  );
}

async function explainStep(deps: Deps, body: Body) {
  const { db, actor } = deps;
  const stepId = needUuid(body, "step_id");
  const { data: found, error } = await db.from("diag_steps").select("case_id").eq("id", stepId).maybeSingle();
  if (error) dbFail("Gagal baca langkah", error);
  if (!found) throw new ApiError(404, "tiada", "Langkah tidak dijumpai.");
  const caseId = found.case_id as string;
  return await withRequest(
    deps,
    { id: needUuid(body, "request_id"), caseId, kind: "terang", input: stepId },
    async () => {
      const c = await loadCase(db, caseId);
      requireOpen(c);
      const { count, error: countError } = await db.from("diag_web_requests").select("id", { count: "exact", head: true })
        .eq("case_id", caseId).eq("kind", "terang");
      if (countError) dbFail("Gagal kira penerangan", countError);
      // Baca langkah SELEPAS kunci diambil: kunci itu sudah membuang nilai jangkaan yang tidak sah lagi.
      const { data: step, error: stepError } = await db.from("diag_steps")
        .select("step_no, test, purpose, expected, reference_id").eq("id", stepId).single();
      if (stepError) dbFail("Gagal baca langkah", stepError);
      const expected = step.reference_id ? step.expected : null;
      if ((count ?? 0) > MAX_EXPLAINS) {
        throw new ApiError(429, "had_mesej", `Had ${MAX_EXPLAINS} penerangan untuk kes ini sudah dicapai (kawalan kos).`);
      }
      await assertBudget(db);

      return async () => {
        const meter = newMeter();
        const model = Deno.env.get("DIAG_SUMMARY_MODEL") || "claude-haiku-5-5";
        let reply: string;
        try {
          const client = anthropicClient();
          const context = await buildCaseContext(db, c, MAX_MESSAGES);
          const response = await withDeadline(Date.now() + TURN_BUDGET_MS, (timeout) =>
            client.messages.create({
              model,
              max_tokens: 3000,
              system: [{ type: "text", text: EXPLAIN_SYSTEM_PROMPT }],
              output_config: { effort: "low" },
              messages: [{
                role: "user",
                content: `${context}\n\nTerangkan langkah ${step.step_no}: ${step.test}\nTujuan: ${step.purpose}\nNilai jangkaan: ${
                  expected ?? "tiada dalam rujukan, abaikan nilai jangkaan dalam konteks"
                }`,
              }],
            }, { timeout }));
          addUsage(meter, model, response);
          if (response.stop_reason === "refusal") throw new AgentRefusal("Penerangan ditolak oleh Claude.");
          const answer = response.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text)
            .join("\n").trim();
          if (!answer || response.stop_reason === "max_tokens") {
            throw new ApiError(502, "ai", "Penerangan tidak lengkap. Cuba lagi.");
          }
          const ctx: Ctx = { db, caseRow: c, actor, corpus: [], technicianText: "", meter, refs: new Map() };
          await loadAllowedSources(ctx, technicianFacts(c));
          ctx.corpus.push(...await citable(db, c));
          reply = withFlags(answer, findUnsourcedSpecs(answer, ctx.corpus.join("\n")));
        } catch (e) {
          await logCostOnly(db, null, meter, describeError(e));
          throw e;
        }
        // case_id kosong SENGAJA: penerangan tidak masuk history Sonnet atau perbualan bot Telegram.
        // Kos tetap dikira dalam bajet, dan pautan ke kes ada pada diag_web_requests.reply_message_id.
        return await logReply(db, null, reply, meter);
      };
    },
  );
}

async function closeCase(deps: Deps, body: Body) {
  const { db, actor } = deps;
  const caseId = needUuid(body, "case_id");
  const cause = text(body, "cause", 1000, true);
  const fixDone = text(body, "fix_done", 2000, true);
  const system = text(body, "system", 100);
  const component = text(body, "component", 100);
  return await withRequest(
    deps,
    { id: needUuid(body, "request_id"), caseId, kind: "tutup", input: `Punca: ${cause}\nKerja: ${fixDone}` },
    async () => {
      const { error } = await db.rpc("diag_case_close", {
        p_case_id: caseId,
        p_profile_id: actor.profileId,
        p_cause: cause,
        p_fix_done: fixDone,
        p_system: system,
        p_component: component,
      });
      if (error) dbFail("Gagal tutup kes", error);

      // Kes sudah ditutup. Ringkasan Haiku ialah tambahan: jika gagal, kes kekal ditutup.
      return async () => {
        const meter = newMeter();
        try {
          let reply: string;
          try {
            await assertBudget(db);
            const c = await loadCase(db, caseId);
            const summary = await summariseCase({
              db,
              caseRow: c,
              actor,
              cause,
              fixDone,
              meter,
              deadline: Date.now() + TURN_BUDGET_MS,
              citable: await citable(db, c),
            });
            reply = `Ringkasan kes:\n${withFlags(summary.text, summary.flaggedSpecs)}`;
          } catch (e) {
            await logCostOnly(db, caseId, meter, `ringkasan: ${describeError(e)}`);
            throw e;
          }
          return await logReply(db, caseId, reply, meter);
        } catch (e) {
          throw new ApiError(502, "ringkasan", `Kes sudah ditutup, tetapi ringkasan gagal: ${describeError(e)}`);
        }
      };
    },
  );
}

// ---------------------------------------------------------------------------------------------
const ACTIONS: Record<string, (deps: Deps, body: Body) => Promise<unknown>> = {
  list_cases: listCases,
  get_case: getCase,
  get_request: getRequest,
  usage,
  open_case: openCase,
  update_case: updateCase,
  save_result: saveResult,
  edit_result: editResult,
  skip_step: skipStep,
  feedback: saveFeedback,
  verify_case: verifyCase,
  reopen_case: reopenCase,
  cancel_case: cancelCase,
  analyse,
  explain_step: explainStep,
  close_case: closeCase,
};

export async function handleAction(deps: Deps, body: Body) {
  const action = Object.hasOwn(ACTIONS, String(body.action)) ? ACTIONS[String(body.action)] : null;
  if (!action) throw new ApiError(400, "input", "Tindakan tidak dikenali.");
  return await action(deps, body);
}
