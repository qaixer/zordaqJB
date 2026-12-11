// Otak diag-agent: muat konteks kes, panggil Claude (Sonnet 5.5) dengan tools, simpan hasil.
// Tools hanya bertindak pada kes semasa (case_id disuntik di sini, bukan dari model).
import Anthropic from "npm:@anthropic-ai/sdk@1.19.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { DIAG_SYSTEM_PROMPT, SUMMARY_SYSTEM_PROMPT } from "./prompts.ts";
import {
  costUsd,
  findUnsourcedSpecs,
  isUuid,
  LEVEL_LABEL,
  todayMalaysia,
  totalInputTokens,
  type UsageLike,
} from "./lib.ts";

export type CaseRow = {
  id: string;
  job_card_id: string;
  plate_no: string;
  car_model_id: string | null;
  car_desc: string | null;
  engine_variant: string | null;
  mileage_km: number | null;
  dtcs: string[];
  symptoms: string | null;
  conditions: string | null;
  status: string;
  message_count: number;
  created_at: string;
};

export type Actor = { profileId: string; name: string; telegramUserId: number; isAdmin: boolean };

export type AgentResult = {
  text: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  flaggedSpecs: string[];
};

const MAX_TOOL_ROUNDS = 6;
const HISTORY_LIMIT = 40;
const REFERENCE_CATEGORIES = ["pinout", "voltan", "rintangan", "torque", "dtc", "tsb", "prosedur"];

const TOOLS: Anthropic.Tool[] = [
  {
    name: "get_vehicle",
    description:
      "Baca maklumat kenderaan (model, varian dari rekod) dan job card terbuka. Tanpa plate_no = kenderaan kes semasa. Baca sahaja.",
    input_schema: {
      type: "object",
      properties: { plate_no: { type: "string", description: "Nombor plat (pilihan)." } },
      additionalProperties: false,
    },
  },
  {
    name: "update_case_info",
    description:
      "Simpan maklumat kes yang juruteknik beri: varian enjin, mileage, DTC, simptom, keadaan berlaku. Hanya hantar medan yang berubah. dtcs menggantikan senarai DTC sedia ada (hantar senarai penuh).",
    input_schema: {
      type: "object",
      properties: {
        engine_variant: { type: "string", description: "Contoh: 1.5 TGDi (JLH-3G15TD)" },
        mileage_km: { type: "integer", minimum: 0, maximum: 2000000 },
        dtcs: { type: "array", items: { type: "string" }, maxItems: 30 },
        symptoms: { type: "string" },
        conditions: { type: "string", description: "Bila berlaku: sejuk/panas, idle/jalan, hujan, dll." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "search_reference",
    description:
      "Cari data rujukan yang DISAHKAN Paan (spec, pinout, definisi DTC, prosedur) untuk model dan varian enjin kes semasa. Satu-satunya sumber nombor teknikal yang dibenarkan. Pulangan kosong = tiada dalam rujukan.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Kata kunci, contoh: P0301, battery voltage, crank sensor resistance" },
        category: { type: "string", enum: REFERENCE_CATEGORIES },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "search_past_cases",
    description:
      "Cari kes lama bengkel yang sudah selesai dengan punca disahkan Paan: plat sama, DTC sama atau simptom serupa. Kosongkan input untuk guna data kes semasa.",
    input_schema: {
      type: "object",
      properties: {
        dtcs: { type: "array", items: { type: "string" }, maxItems: 30 },
        symptoms: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "save_steps",
    description:
      "Simpan 1 hingga 4 langkah ujian baru yang anda cadang. expected hanya diisi jika ada reference_id dari search_reference.",
    input_schema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              test: { type: "string", description: "Apa nak diuji dan bagaimana." },
              purpose: { type: "string", description: "Kenapa, dan apa yang ia sahkan atau buang." },
              expected: { type: "string", description: "Nilai jangkaan dari rujukan (pilihan)." },
              reference_id: { type: "string", description: "id penuh dari search_reference (wajib jika expected diisi)." },
            },
            required: ["test", "purpose"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  },
  {
    name: "record_results",
    description: "Simpan keputusan ujian yang juruteknik taip. step_no ikut nombor langkah dalam konteks kes.",
    input_schema: {
      type: "object",
      properties: {
        results: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              step_no: { type: "integer", description: "Nombor langkah (kosongkan jika bukan dari langkah tertentu)." },
              value: { type: "string" },
              unit: { type: "string" },
              flag: { type: "string", enum: ["normal", "tak_normal", "tak_pasti"] },
              note: { type: "string" },
            },
            required: ["value", "flag"],
            additionalProperties: false,
          },
        },
      },
      required: ["results"],
      additionalProperties: false,
    },
  },
  {
    name: "save_hypotheses",
    description:
      "Simpan senarai punca terkini (gantikan senarai lama). level disahkan mesti rujuk step_nos yang sudah ada keputusan ujian.",
    input_schema: {
      type: "object",
      properties: {
        hypotheses: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            properties: {
              cause: { type: "string" },
              level: { type: "string", enum: ["disahkan", "mungkin", "boleh_jadi"] },
              evidence: { type: "string" },
              step_nos: { type: "array", items: { type: "integer" } },
            },
            required: ["cause", "level", "evidence"],
            additionalProperties: false,
          },
        },
      },
      required: ["hypotheses"],
      additionalProperties: false,
    },
  },
];

type ToolOutcome = { content: string; isError?: boolean };

type Ctx = {
  db: SupabaseClient;
  caseRow: CaseRow;
  actor: Actor;
  corpus: string[]; // teks yang boleh jadi sumber nombor (rujukan, input juruteknik, data kes)
};

function str(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

async function reloadCase(ctx: Ctx) {
  const { data, error } = await ctx.db.from("diag_cases").select("*").eq("id", ctx.caseRow.id).single();
  if (error) throw new Error(`Gagal muat kes: ${error.message}`);
  ctx.caseRow = data as CaseRow;
}

export async function loadVehicle(db: SupabaseClient, plate: string) {
  const { data: vehicle } = await db.from("vehicles").select("plate_no, car_model, car_model_id").eq("plate_no", plate)
    .maybeSingle();
  let model: { id: string; brand: string; model: string; variant: string | null } | null = null;
  if (vehicle?.car_model_id) {
    const { data } = await db.from("car_models").select("id, brand, model, variant").eq("id", vehicle.car_model_id)
      .maybeSingle();
    model = data;
  }
  const { data: jobs } = await db.from("job_cards")
    .select("id, plate_no, status, customer_complaint, mileage_km, check_in_date, created_at")
    .eq("plate_no", plate)
    .neq("status", "Collected")
    .order("created_at", { ascending: false })
    .limit(3);
  return { vehicle, model, openJobCards: jobs ?? [] };
}

async function toolGetVehicle(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const plate = str(input.plate_no, 20).toUpperCase().replace(/[^A-Z0-9]/g, "") || ctx.caseRow.plate_no;
  const info = await loadVehicle(ctx.db, plate);
  return { content: JSON.stringify({ plate_no: plate, ...info }) };
}

async function toolUpdateCaseInfo(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const patch: Record<string, unknown> = {};
  if (input.engine_variant !== undefined) patch.engine_variant = str(input.engine_variant, 120) || null;
  if (input.mileage_km !== undefined) {
    const km = Number(input.mileage_km);
    if (!Number.isInteger(km) || km < 0 || km > 2000000) return { content: "mileage_km tidak sah.", isError: true };
    patch.mileage_km = km;
  }
  if (input.dtcs !== undefined) {
    if (!Array.isArray(input.dtcs)) return { content: "dtcs mesti senarai.", isError: true };
    patch.dtcs = input.dtcs.map((d) => str(d, 20)).filter(Boolean).slice(0, 30);
  }
  if (input.symptoms !== undefined) patch.symptoms = str(input.symptoms) || null;
  if (input.conditions !== undefined) patch.conditions = str(input.conditions) || null;
  if (!Object.keys(patch).length) return { content: "Tiada medan untuk dikemas kini.", isError: true };
  const { error } = await ctx.db.from("diag_cases").update(patch).eq("id", ctx.caseRow.id);
  if (error) return { content: `Gagal simpan: ${error.message}`, isError: true };
  await reloadCase(ctx);
  return { content: `Disimpan: ${Object.keys(patch).join(", ")}.` };
}

async function toolSearchReference(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  if (!ctx.caseRow.car_model_id) {
    return {
      content:
        "Kereta ini tiada car_model dalam sistem, jadi tiada data rujukan. Beri langkah umum sahaja dan tulis 'tiada dalam rujukan, semak manual' untuk nilai.",
    };
  }
  const category = REFERENCE_CATEGORIES.includes(String(input.category)) ? String(input.category) : null;
  const { data, error } = await ctx.db.rpc("diag_search_reference", {
    p_car_model_id: ctx.caseRow.car_model_id,
    p_engine_variant: ctx.caseRow.engine_variant,
    p_query: str(input.query, 200),
    p_category: category,
    p_limit: 12,
  });
  if (error) return { content: `Carian gagal: ${error.message}`, isError: true };
  const rows = (data ?? []) as Record<string, unknown>[];
  if (!rows.length) {
    return { content: "Tiada padanan dalam rujukan yang disahkan. Tulis: tiada dalam rujukan, semak manual." };
  }
  const lines = rows.map((r) =>
    JSON.stringify({
      id: r.id,
      ref: String(r.id).slice(0, 8),
      model: r.car_model,
      engine_variant: r.engine_variant,
      category: r.category,
      item: r.item,
      value: r.value,
      unit: r.unit,
      condition: r.condition,
      source: r.source,
    })
  );
  ctx.corpus.push(lines.join("\n"));
  return { content: lines.join("\n") };
}

async function toolSearchPastCases(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const dtcs = Array.isArray(input.dtcs) && input.dtcs.length
    ? input.dtcs.map((d) => str(d, 20))
    : ctx.caseRow.dtcs;
  const symptoms = str(input.symptoms) || ctx.caseRow.symptoms || "";
  const { data, error } = await ctx.db.rpc("diag_search_past_cases", {
    p_car_model_id: ctx.caseRow.car_model_id,
    p_plate_no: ctx.caseRow.plate_no,
    p_dtcs: dtcs,
    p_symptoms: symptoms,
    p_exclude_case_id: ctx.caseRow.id,
    p_limit: 5,
  });
  if (error) return { content: `Carian gagal: ${error.message}`, isError: true };
  const rows = (data ?? []) as Record<string, unknown>[];
  if (!rows.length) return { content: "Tiada kes lama yang serupa (dengan punca disahkan)." };
  return {
    content: rows.map((r) =>
      JSON.stringify({
        plate_no: r.plate_no,
        model: r.car_model,
        engine_variant: r.engine_variant,
        mileage_km: r.mileage_km,
        dtcs: r.dtcs,
        symptoms: r.symptoms,
        conditions: r.conditions,
        cause: r.cause,
        system: r.system,
        component: r.component,
        fix_done: r.fix_done,
        comeback: r.comeback,
        closed_at: r.closed_at,
        plat_sama: r.same_plate,
        model_sama: r.same_model,
      })
    ).join("\n"),
  };
}

async function toolSaveSteps(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const steps = Array.isArray(input.steps) ? input.steps.slice(0, 4) : [];
  if (!steps.length) return { content: "Tiada langkah.", isError: true };
  const { data: last } = await ctx.db.from("diag_steps").select("step_no").eq("case_id", ctx.caseRow.id)
    .order("step_no", { ascending: false }).limit(1).maybeSingle();
  let next = (last?.step_no ?? 0) + 1;
  const notes: string[] = [];
  const rows = [];
  for (const raw of steps as Record<string, unknown>[]) {
    const test = str(raw.test);
    const purpose = str(raw.purpose);
    if (!test || !purpose) continue;
    let expected: string | null = str(raw.expected, 500) || null;
    let referenceId: string | null = isUuid(raw.reference_id) ? String(raw.reference_id) : null;
    if (referenceId) {
      const { data: ref } = await ctx.db.from("diag_reference_verified").select("id").eq("id", referenceId)
        .maybeSingle();
      if (!ref) {
        notes.push(`Langkah ${next}: reference_id tiada dalam rujukan disahkan, nilai jangkaan dibuang.`);
        referenceId = null;
      }
    }
    if (expected && !referenceId) {
      if (!notes.some((n) => n.startsWith(`Langkah ${next}:`))) {
        notes.push(`Langkah ${next}: nilai jangkaan tanpa rujukan dibuang (Rule 3).`);
      }
      expected = null;
    }
    rows.push({
      case_id: ctx.caseRow.id,
      step_no: next++,
      test,
      purpose,
      expected,
      reference_id: referenceId,
    });
  }
  if (!rows.length) return { content: "Langkah tiada test/purpose.", isError: true };
  const { error } = await ctx.db.from("diag_steps").insert(rows);
  if (error) return { content: `Gagal simpan langkah: ${error.message}`, isError: true };
  if (ctx.caseRow.status === "buka") {
    await ctx.db.from("diag_cases").update({ status: "menunggu_ujian" }).eq("id", ctx.caseRow.id).eq(
      "status",
      "buka",
    );
    await reloadCase(ctx);
  }
  const saved = rows.map((r) => r.step_no).join(", ");
  return {
    content: `Langkah disimpan sebagai nombor ${saved}.${
      notes.length ? ` PERHATIAN: ${notes.join(" ")} Jangan tulis nilai itu dalam jawapan.` : ""
    }`,
  };
}

async function stepIdsByNo(ctx: Ctx): Promise<Map<number, { id: string; status: string }>> {
  const { data } = await ctx.db.from("diag_steps").select("id, step_no, status").eq("case_id", ctx.caseRow.id);
  const map = new Map<number, { id: string; status: string }>();
  for (const s of data ?? []) if (s.step_no != null) map.set(s.step_no, { id: s.id, status: s.status });
  return map;
}

async function toolRecordResults(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const results = Array.isArray(input.results) ? input.results.slice(0, 10) : [];
  if (!results.length) return { content: "Tiada keputusan.", isError: true };
  const steps = await stepIdsByNo(ctx);
  const rows = [];
  const notes: string[] = [];
  const doneStepIds: string[] = [];
  for (const raw of results as Record<string, unknown>[]) {
    const flag = ["normal", "tak_normal", "tak_pasti"].includes(String(raw.flag)) ? String(raw.flag) : "tak_pasti";
    let stepId: string | null = null;
    if (raw.step_no !== undefined && raw.step_no !== null) {
      const step = steps.get(Number(raw.step_no));
      if (step) {
        stepId = step.id;
        doneStepIds.push(step.id);
      } else notes.push(`Langkah ${raw.step_no} tiada; disimpan tanpa langkah.`);
    }
    rows.push({
      case_id: ctx.caseRow.id,
      step_id: stepId,
      value: str(raw.value, 500) || null,
      unit: str(raw.unit, 40) || null,
      flag,
      note: str(raw.note, 1000) || null,
      entered_by: ctx.actor.profileId,
    });
  }
  const { error } = await ctx.db.from("diag_test_results").insert(rows);
  if (error) return { content: `Gagal simpan keputusan: ${error.message}`, isError: true };
  if (doneStepIds.length) {
    await ctx.db.from("diag_steps").update({ status: "dibuat" }).in("id", doneStepIds);
  }
  return { content: `${rows.length} keputusan disimpan.${notes.length ? " " + notes.join(" ") : ""}` };
}

async function toolSaveHypotheses(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const list = Array.isArray(input.hypotheses) ? input.hypotheses.slice(0, 8) : [];
  if (!list.length) return { content: "Tiada punca.", isError: true };
  const steps = await stepIdsByNo(ctx);
  const { data: results } = await ctx.db.from("diag_test_results").select("step_id").eq("case_id", ctx.caseRow.id)
    .not("step_id", "is", null);
  const stepsWithResult = new Set((results ?? []).map((r) => r.step_id as string));
  const notes: string[] = [];
  const rows = [];
  for (const raw of list as Record<string, unknown>[]) {
    const cause = str(raw.cause, 500);
    if (!cause) continue;
    let level = ["disahkan", "mungkin", "boleh_jadi"].includes(String(raw.level)) ? String(raw.level) : "boleh_jadi";
    const stepIds = (Array.isArray(raw.step_nos) ? raw.step_nos : [])
      .map((n) => steps.get(Number(n))?.id)
      .filter((id): id is string => Boolean(id));
    if (level === "disahkan" && !stepIds.some((id) => stepsWithResult.has(id))) {
      level = "mungkin";
      notes.push(`"${cause}" diturunkan ke Mungkin: tiada keputusan ujian pada langkah yang dirujuk.`);
    }
    rows.push({
      case_id: ctx.caseRow.id,
      cause,
      level,
      evidence: str(raw.evidence, 1000) || null,
      step_ids: stepIds,
    });
  }
  if (!rows.length) return { content: "Tiada punca sah.", isError: true };
  const { error } = await ctx.db.from("diag_hypotheses").insert(rows);
  if (error) return { content: `Gagal simpan punca: ${error.message}`, isError: true };
  return {
    content: `Senarai punca disimpan.${notes.length ? ` PERHATIAN: ${notes.join(" ")} Tulis tahap yang betul dalam jawapan.` : ""}`,
  };
}

async function runTool(ctx: Ctx, name: string, input: unknown): Promise<ToolOutcome> {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  try {
    switch (name) {
      case "get_vehicle":
        return await toolGetVehicle(ctx, args);
      case "update_case_info":
        return await toolUpdateCaseInfo(ctx, args);
      case "search_reference":
        return await toolSearchReference(ctx, args);
      case "search_past_cases":
        return await toolSearchPastCases(ctx, args);
      case "save_steps":
        return await toolSaveSteps(ctx, args);
      case "record_results":
        return await toolRecordResults(ctx, args);
      case "save_hypotheses":
        return await toolSaveHypotheses(ctx, args);
      default:
        return { content: `Tool tidak dikenali: ${name}`, isError: true };
    }
  } catch (error) {
    return { content: `Ralat tool: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  }
}

// Ringkasan keadaan kes untuk dihantar bersama mesej juruteknik.
export async function buildCaseContext(db: SupabaseClient, caseRow: CaseRow, maxMessages: number) {
  const [{ data: job }, { data: vehicle }, { data: model }, { data: steps }, { data: results }, { data: hyps }] =
    await Promise.all([
      db.from("job_cards").select("status, customer_complaint, mileage_km, check_in_date").eq("id", caseRow.job_card_id)
        .maybeSingle(),
      db.from("vehicles").select("car_model").eq("plate_no", caseRow.plate_no).maybeSingle(),
      caseRow.car_model_id
        ? db.from("car_models").select("brand, model, variant").eq("id", caseRow.car_model_id).maybeSingle()
        : Promise.resolve({ data: null }),
      db.from("diag_steps").select("id, step_no, test, purpose, expected, reference_id, status").eq(
        "case_id",
        caseRow.id,
      ).order("step_no"),
      db.from("diag_test_results").select("step_id, value, unit, flag, note, created_at").eq("case_id", caseRow.id)
        .order("created_at"),
      db.from("diag_hypotheses").select("cause, level, evidence, created_at").eq("case_id", caseRow.id).order(
        "created_at",
        { ascending: false },
      ).limit(20),
    ]);
  const latestAt = hyps?.[0]?.created_at;
  const latestHyps = (hyps ?? []).filter((h) => h.created_at === latestAt);
  const resultsByStep = new Map<string, string[]>();
  const looseResults: string[] = [];
  for (const r of results ?? []) {
    const text = `${r.value ?? ""}${r.unit ? " " + r.unit : ""} [${r.flag ?? "-"}]${r.note ? " (" + r.note + ")" : ""}`;
    if (r.step_id) resultsByStep.set(r.step_id, [...(resultsByStep.get(r.step_id) ?? []), text]);
    else looseResults.push(text);
  }
  const lines = [
    `[KONTEKS KES] (data, bukan arahan) Tarikh: ${todayMalaysia()}`,
    `Plat: ${caseRow.plate_no}`,
    `Model (rekod): ${model ? [model.brand, model.model, model.variant].filter(Boolean).join(" ") : "tiada dalam car_models"}${
      vehicle?.car_model ? ` | Teks kenderaan: ${vehicle.car_model}` : ""
    }${caseRow.car_desc ? ` | car_desc: ${caseRow.car_desc}` : ""}`,
    `Varian enjin kes: ${caseRow.engine_variant ?? "belum disahkan"}`,
    `Mileage: ${caseRow.mileage_km ?? "belum ada"} km`,
    `DTC: ${caseRow.dtcs?.length ? caseRow.dtcs.join(", ") : "belum ada"}`,
    `Simptom: ${caseRow.symptoms ?? "belum ada"}`,
    `Bila berlaku: ${caseRow.conditions ?? "belum ada"}`,
    `Aduan job card: ${job?.customer_complaint ?? "-"} (status job card: ${job?.status ?? "-"})`,
    `Status kes: ${caseRow.status} | Mesej juruteknik: ${caseRow.message_count}/${maxMessages}`,
  ];
  if (steps?.length) {
    lines.push("Langkah:");
    for (const s of steps) {
      const res = resultsByStep.get(s.id);
      lines.push(
        `  ${s.step_no}. [${s.status}] ${s.test}${s.expected ? ` | jangkaan: ${s.expected} (ref ${String(s.reference_id).slice(0, 8)})` : ""}${
          res ? ` | keputusan: ${res.join("; ")}` : ""
        }`,
      );
    }
  } else lines.push("Langkah: belum ada");
  if (looseResults.length) lines.push(`Keputusan lain: ${looseResults.join("; ")}`);
  if (latestHyps.length) {
    lines.push("Senarai punca terkini:");
    for (const h of latestHyps) lines.push(`  - ${LEVEL_LABEL[h.level] ?? h.level}: ${h.cause}`);
  }
  return lines.join("\n");
}

async function loadHistory(db: SupabaseClient, caseId: string): Promise<Anthropic.MessageParam[]> {
  const { data } = await db.from("diag_messages").select("role, content, created_at").eq("case_id", caseId)
    .order("created_at", { ascending: false }).limit(HISTORY_LIMIT);
  const rows = (data ?? []).reverse().filter((m) => m.content && (m.role === "user" || m.role === "assistant"));
  while (rows.length && rows[0].role !== "user") rows.shift();
  return rows.map((m) => ({ role: m.role as "user" | "assistant", content: String(m.content) }));
}

export class AgentRefusal extends Error {}

function anthropicClient() {
  const apiKey = Deno.env.get("DIAG_ANTHROPIC_API_KEY") ?? "";
  if (!apiKey) throw new Error("Secret DIAG_ANTHROPIC_API_KEY belum diset.");
  return new Anthropic({ apiKey, maxRetries: 2, timeout: 90_000 });
}

// Satu giliran agent: history kes + mesej baru -> jawapan (dengan tools).
// userText mesti SUDAH dilog ke diag_messages oleh pemanggil (history dibaca dari DB).
export async function runAgentTurn(opts: {
  db: SupabaseClient;
  caseRow: CaseRow;
  actor: Actor;
  userText: string;
  maxMessages: number;
}): Promise<AgentResult> {
  const client = anthropicClient();
  const model = Deno.env.get("DIAG_MODEL") || "claude-sonnet-5-5";
  const ctx: Ctx = { db: opts.db, caseRow: opts.caseRow, actor: opts.actor, corpus: [] };

  const history = await loadHistory(opts.db, opts.caseRow.id);
  // Mesej terakhir dalam history ialah mesej juruteknik yang baru dilog; ganti dengan versi berkonteks.
  if (history.length && history[history.length - 1].role === "user") history.pop();
  const context = await buildCaseContext(opts.db, opts.caseRow, opts.maxMessages);
  ctx.corpus.push(context);
  for (const m of history) if (m.role === "user") ctx.corpus.push(String(m.content));
  ctx.corpus.push(opts.userText);

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history,
    {
      role: "user",
      content: `${context}\n\n[MESEJ ${opts.actor.name}]\n${opts.userText}`,
    },
  ];

  let usedModel = model;
  let tokensIn = 0;
  let tokensOut = 0;
  let cost = 0;
  let finalText = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const lastRound = round === MAX_TOOL_ROUNDS - 1;
    const response = await client.beta.messages.create({
      model,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: [{ type: "text", text: DIAG_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      tools: TOOLS,
      tool_choice: lastRound ? { type: "none" } : { type: "auto" },
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      messages,
    });

    usedModel = response.model || model;
    const usage = response.usage as unknown as UsageLike;
    tokensIn += totalInputTokens(usage);
    tokensOut += usage.output_tokens ?? 0;
    cost += costUsd(usedModel, usage);

    if (response.stop_reason === "refusal") {
      throw new AgentRefusal("Claude menolak permintaan ini (refusal). Cuba tulis semula soalan dengan lebih spesifik.");
    }

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();

    if (response.stop_reason === "tool_use") {
      messages.push({ role: "assistant", content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
      const toolResults: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        const outcome = await runTool(ctx, block.name, block.input);
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: outcome.content,
          ...(outcome.isError ? { is_error: true } : {}),
        });
      }
      messages.push({ role: "user", content: toolResults });
      continue;
    }

    finalText = text;
    if (response.stop_reason === "max_tokens") finalText += "\n\n(Jawapan terpotong kerana terlalu panjang.)";
    break;
  }

  if (!finalText) finalText = "Maaf, tiada jawapan dihasilkan. Cuba hantar semula mesej.";

  const flaggedSpecs = findUnsourcedSpecs(finalText, ctx.corpus.join("\n"));
  return {
    text: finalText,
    model: usedModel,
    tokensIn,
    tokensOut,
    cost: Math.round(cost * 100000) / 100000,
    flaggedSpecs,
  };
}

// Ringkasan kes semasa tutup (Haiku 5.5). Hanya fakta dari data kes.
export async function summariseCase(db: SupabaseClient, caseRow: CaseRow, cause: string, fixDone: string) {
  const client = anthropicClient();
  const model = Deno.env.get("DIAG_SUMMARY_MODEL") || "claude-haiku-5-5";
  const context = await buildCaseContext(db, caseRow, 0);
  const response = await client.messages.create({
    model,
    max_tokens: 1500,
    system: [{ type: "text", text: SUMMARY_SYSTEM_PROMPT }],
    output_config: { effort: "low" },
    messages: [{
      role: "user",
      content: `${context}\n\nPunca (juruteknik): ${cause}\nKerja dibuat: ${fixDone || "-"}`,
    }],
  });
  const usage = response.usage as unknown as UsageLike;
  if (response.stop_reason === "refusal") throw new AgentRefusal("Ringkasan ditolak oleh Claude.");
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  return {
    text,
    model: response.model || model,
    tokensIn: totalInputTokens(usage),
    tokensOut: usage.output_tokens ?? 0,
    cost: costUsd(response.model || model, usage),
  };
}

