// Otak diag-agent: muat konteks kes, panggil Claude (Sonnet 5.5) dengan tools, simpan hasil.
// Tools hanya bertindak pada kes semasa (case_id disuntik di sini, bukan dari model).
import Anthropic from "npm:@anthropic-ai/sdk@1.19.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { DIAG_SYSTEM_PROMPT, SUMMARY_SYSTEM_PROMPT } from "./prompts.ts";
import {
  extractDtcs,
  findUnsourcedSpecs,
  isUuid,
  LEVEL_LABEL,
  numbersIn,
  numbersSubset,
  responseCost,
  todayMalaysia,
  typedMileages,
  variantConfirmed,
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

// Kos dan token dikumpul di sini sepanjang giliran, supaya pemanggil boleh log kos walaupun giliran gagal.
// `saved` = apa yang tools sudah simpan dalam giliran ini (untuk dilapor jika giliran gagal separuh jalan).
export type Meter = { model: string; tokensIn: number; tokensOut: number; cost: number; saved: string[] };

export function newMeter(model = ""): Meter {
  return { model, tokensIn: 0, tokensOut: 0, cost: 0, saved: [] };
}

export function addUsage(meter: Meter, requestedModel: string, response: { model?: string; usage: unknown }) {
  const served = response.model || requestedModel;
  const r = responseCost(requestedModel, served, response.usage as Parameters<typeof responseCost>[2]);
  meter.model = served;
  meter.tokensIn += r.tokensIn;
  meter.tokensOut += r.tokensOut;
  meter.cost = Math.round((meter.cost + r.cost) * 100000) / 100000;
}

export type AgentResult = { text: string; flaggedSpecs: string[] };

export class AgentTimeout extends Error {}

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

type RefRow = { id: string; value: string; unit: string | null; condition: string | null };

export type Ctx = {
  db: SupabaseClient;
  caseRow: CaseRow;
  actor: Actor;
  // Sumber nombor yang dibenarkan: teks juruteknik + nilai baris rujukan disahkan sahaja.
  corpus: string[];
  // Teks yang juruteknik taip sendiri sahaja (untuk sahkan keputusan ujian dan varian enjin).
  technicianText: string;
  meter: Meter;
  // Baris rujukan yang boleh dirujuk oleh langkah: dipulangkan search_reference giliran ini,
  // atau sudah dilekat pada langkah kes ini sebelum ini.
  refs: Map<string, RefRow>;
  // Web UI: enjin sudah disahkan orang dalam borang, jadi AI tidak boleh menukarnya.
  engineLocked?: boolean;
};

function refText(r: RefRow) {
  return [r.value, r.unit, r.condition].filter(Boolean).join(" ");
}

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
  // Setiap medan disemak berasingan: medan yang sah disimpan, yang ditolak dilapor satu per satu.
  // Nilai mesti datang dari juruteknik (atau rekod job card / kenderaan), bukan tekaan model.
  const patch: Record<string, unknown> = {};
  const rejected: string[] = [];
  const corpus = ctx.corpus.join("\n");

  if (input.engine_variant !== undefined && ctx.engineLocked) {
    rejected.push("engine_variant (sudah disahkan dalam borang; jika salah, minta juruteknik tukar dalam borang kes)");
  } else if (input.engine_variant !== undefined) {
    const variant = str(input.engine_variant, 120);
    let recordVariant: string | null = null;
    if (ctx.caseRow.car_model_id) {
      const { data } = await ctx.db.from("car_models").select("variant").eq("id", ctx.caseRow.car_model_id)
        .maybeSingle();
      recordVariant = data?.variant ?? null;
    }
    if (!variantConfirmed(variant, ctx.technicianText, recordVariant)) {
      rejected.push("engine_variant (tiada dalam mesej juruteknik atau rekod kenderaan; tanya juruteknik dulu)");
    } else if (findUnsourcedSpecs(variant, corpus + "\n" + (recordVariant ?? "")).length) {
      rejected.push("engine_variant (mengandungi nombor spec tanpa sumber; simpan saiz dan kod enjin sahaja)");
    } else patch.engine_variant = variant || null;
  }

  if (input.mileage_km !== undefined) {
    const km = Number(input.mileage_km);
    let jobMileage: number | null = null;
    const { data: job } = await ctx.db.from("job_cards").select("mileage_km").eq("id", ctx.caseRow.job_card_id)
      .maybeSingle();
    jobMileage = job?.mileage_km ?? null;
    const typed = typedMileages(ctx.technicianText).has(km);
    if (!Number.isInteger(km) || km < 0 || km > 2000000) rejected.push("mileage_km (tidak sah)");
    else if (!typed && km !== jobMileage) rejected.push("mileage_km (tiada dalam mesej juruteknik atau job card)");
    else patch.mileage_km = km;
  }

  if (input.dtcs !== undefined) {
    if (!Array.isArray(input.dtcs)) rejected.push("dtcs (mesti senarai)");
    else {
      // Kod yang sudah ada dalam kes (ditaip dalam chat atau diisi melalui borang web) kekal sah.
      const typedCodes = new Set([...extractDtcs(ctx.technicianText), ...(ctx.caseRow.dtcs ?? [])]);
      const codes = input.dtcs.map((d) => str(d, 20).toUpperCase().replace(/\s/g, "")).filter(Boolean);
      const bad = codes.filter((c) => !/^[PBCU][0-9][0-9A-F]{3}$/.test(c) || !typedCodes.has(c));
      if (bad.length) rejected.push(`dtcs (${bad.join(", ")} tiada dalam mesej juruteknik atau bukan kod DTC)`);
      else patch.dtcs = codes.slice(0, 30);
    }
  }

  // Teks bebas yang model tulis tidak boleh membawa nombor spec tanpa sumber (ia dipaparkan semula
  // sebagai data kes dan dikongsi melalui carian kes lama).
  for (const field of ["symptoms", "conditions"] as const) {
    if (input[field] === undefined) continue;
    const text = str(input[field]);
    const flagged = findUnsourcedSpecs(text, corpus);
    if (flagged.length) rejected.push(`${field} (nombor tanpa sumber: ${flagged.join(", ")})`);
    else patch[field] = text || null;
  }

  const savedFields = Object.keys(patch);
  if (savedFields.length) {
    const { error } = await ctx.db.from("diag_cases").update(patch).eq("id", ctx.caseRow.id);
    if (error) return { content: `Gagal simpan: ${error.message}`, isError: true };
    await reloadCase(ctx);
    ctx.meter.saved.push(`maklumat kes (${savedFields.join(", ")})`);
  }
  const parts = [
    savedFields.length ? `Disimpan: ${savedFields.join(", ")}.` : "Tiada medan disimpan.",
    rejected.length ? `TIDAK disimpan: ${rejected.join("; ")}.` : "",
  ].filter(Boolean);
  return { content: parts.join(" "), isError: !savedFields.length };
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
    const variantHint = ctx.caseRow.engine_variant
      ? ""
      : " Varian enjin kes belum disahkan, jadi data yang bergantung pada enjin tidak dipulangkan: tanya juruteknik dulu.";
    return {
      content: `Tiada padanan dalam rujukan yang disahkan. Tulis: tiada dalam rujukan, semak manual.${variantHint}`,
    };
  }
  for (const r of rows) {
    const ref = {
      id: String(r.id),
      value: String(r.value ?? ""),
      unit: (r.unit as string) ?? null,
      condition: (r.condition as string) ?? null,
    };
    ctx.refs.set(ref.id, ref);
    ctx.corpus.push(refText(ref));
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

async function nextStepNo(ctx: Ctx): Promise<number> {
  const { data: last } = await ctx.db.from("diag_steps").select("step_no").eq("case_id", ctx.caseRow.id)
    .order("step_no", { ascending: false }).limit(1).maybeSingle();
  return (last?.step_no ?? 0) + 1;
}

async function toolSaveSteps(ctx: Ctx, input: Record<string, unknown>): Promise<ToolOutcome> {
  const steps = Array.isArray(input.steps) ? input.steps.slice(0, 4) : [];
  if (!steps.length) return { content: "Tiada langkah.", isError: true };
  const notes: string[] = [];
  const accepted: { test: string; purpose: string; expected: string | null; reference_id: string | null }[] = [];
  for (const [index, raw] of (steps as Record<string, unknown>[]).entries()) {
    const label = `Langkah cadangan ${index + 1}`;
    const test = str(raw.test);
    const purpose = str(raw.purpose);
    if (!test || !purpose) {
      notes.push(`${label}: test/purpose kosong, tidak disimpan.`);
      continue;
    }
    let expected: string | null = str(raw.expected, 500) || null;
    const ref = isUuid(raw.reference_id) ? ctx.refs.get(String(raw.reference_id)) ?? null : null;
    if (raw.reference_id && !ref) {
      notes.push(`${label}: reference_id bukan dari search_reference kes ini, nilai jangkaan dibuang.`);
    }
    if (expected && (!ref || !numbersSubset(expected, refText(ref)))) {
      if (ref) notes.push(`${label}: nilai jangkaan tidak sama dengan baris rujukan, dibuang.`);
      else if (!raw.reference_id) notes.push(`${label}: nilai jangkaan tanpa rujukan dibuang (Rule 3).`);
      expected = null;
    }
    const allowed = ctx.corpus.join("\n") + (ref ? "\n" + refText(ref) : "");
    const flagged = findUnsourcedSpecs(`${test}\n${purpose}`, allowed);
    if (flagged.length) {
      notes.push(
        `${label} DITOLAK: nombor tanpa rujukan (${flagged.join(", ")}). Tulis semula tanpa nombor itu, atau cari dengan search_reference dulu.`,
      );
      continue;
    }
    accepted.push({ test, purpose, expected, reference_id: ref ? ref.id : null });
  }
  if (!accepted.length) return { content: `Tiada langkah disimpan. ${notes.join(" ")}`, isError: true };

  // step_no unik bagi setiap kes (index diag_steps_case_step_no_key). Cuba semula jika bertembung
  // dengan juruteknik lain yang simpan langkah pada masa sama.
  let saved = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const start = await nextStepNo(ctx);
    const rows = accepted.map((a, i) => ({ case_id: ctx.caseRow.id, step_no: start + i, ...a }));
    const { error } = await ctx.db.from("diag_steps").insert(rows);
    if (!error) {
      saved = rows.map((r) => r.step_no).join(", ");
      ctx.meter.saved.push(`langkah ${saved}`);
      break;
    }
    if (error.code !== "23505") return { content: `Gagal simpan langkah: ${error.message}`, isError: true };
  }
  if (!saved) return { content: "Gagal simpan langkah (nombor langkah bertembung). Cuba lagi.", isError: true };

  if (ctx.caseRow.status === "buka") {
    await ctx.db.from("diag_cases").update({ status: "menunggu_ujian" }).eq("id", ctx.caseRow.id).eq(
      "status",
      "buka",
    );
    await reloadCase(ctx);
  }
  return {
    content: `Langkah disimpan sebagai nombor ${saved}.${
      notes.length ? ` PERHATIAN: ${notes.join(" ")} Jangan tulis nilai yang dibuang dalam jawapan.` : ""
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
  const typed = numbersIn(ctx.technicianText);
  for (const raw of results as Record<string, unknown>[]) {
    const value = str(raw.value, 500);
    // Keputusan mesti dari juruteknik: setiap nombor dalam nilai mesti ada dalam teks yang dia taip.
    if ([...numbersIn(value)].some((n) => !typed.has(n))) {
      notes.push(`Keputusan "${value}" DITOLAK: nilai itu tiada dalam mesej juruteknik.`);
      continue;
    }
    // Nilai berunit dalam `value` itu sendiri mesti ditaip juruteknik dengan unit yang sama.
    if (findUnsourcedSpecs(value, ctx.technicianText).length) {
      notes.push(`Keputusan "${value}" DITOLAK: nilai+unit itu tiada dalam mesej juruteknik.`);
      continue;
    }
    // Unit hanya disimpan jika juruteknik taip nilai itu bersama unit yang sama.
    let unit = str(raw.unit, 40);
    if (unit && numbersIn(value).size && findUnsourcedSpecs(`${value} ${unit}`, ctx.technicianText).length) {
      notes.push(`Unit "${unit}" untuk "${value}" tidak disimpan: juruteknik tidak taip unit itu.`);
      unit = "";
    }
    const note = str(raw.note, 1000);
    if (note && findUnsourcedSpecs(note, ctx.corpus.join("\n")).length) {
      notes.push(`Keputusan "${value}" DITOLAK: nota mengandungi nombor tanpa rujukan.`);
      continue;
    }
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
      value: value || null,
      unit: unit || null,
      flag,
      note: note || null,
      entered_by: ctx.actor.profileId,
    });
  }
  if (!rows.length) return { content: `Tiada keputusan disimpan. ${notes.join(" ")}`, isError: true };
  const { error } = await ctx.db.from("diag_test_results").insert(rows);
  if (error) return { content: `Gagal simpan keputusan: ${error.message}`, isError: true };
  if (doneStepIds.length) {
    await ctx.db.from("diag_steps").update({ status: "dibuat" }).in("id", doneStepIds);
  }
  ctx.meter.saved.push(`${rows.length} keputusan ujian`);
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
  const corpus = ctx.corpus.join("\n");
  for (const raw of list as Record<string, unknown>[]) {
    const cause = str(raw.cause, 500);
    if (!cause) continue;
    const evidence = str(raw.evidence, 1000);
    const flagged = findUnsourcedSpecs(`${cause}\n${evidence}`, corpus);
    if (flagged.length) {
      notes.push(`"${cause}" DITOLAK: nombor tanpa rujukan (${flagged.join(", ")}). Tulis semula tanpa nombor itu.`);
      continue;
    }
    let level = ["disahkan", "mungkin", "boleh_jadi"].includes(String(raw.level)) ? String(raw.level) : "boleh_jadi";
    const stepIds = (Array.isArray(raw.step_nos) ? raw.step_nos : [])
      .map((n) => steps.get(Number(n))?.id)
      .filter((id): id is string => Boolean(id));
    if (level === "disahkan" && !stepIds.some((id) => stepsWithResult.has(id))) {
      level = "mungkin";
      notes.push(`"${cause}" diturunkan ke Mungkin: tiada keputusan ujian pada langkah yang dirujuk.`);
    }
    rows.push({ case_id: ctx.caseRow.id, cause, level, evidence: evidence || null, step_ids: stepIds });
  }
  if (!rows.length) return { content: `Tiada punca disimpan. ${notes.join(" ")}`, isError: true };
  const { error } = await ctx.db.from("diag_hypotheses").insert(rows);
  if (error) return { content: `Gagal simpan punca: ${error.message}`, isError: true };
  ctx.meter.saved.push("senarai punca");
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

// Rekod job card yang staff tulis dalam app (dibaca sahaja): mechanic notes, work items dan parts.
const JOB_NOTES_MAX = 2000;
// App simpan semula semua item serentak (created_at sama): susunan tidak semestinya ikut app.
const JOB_LIST_MAX = 30;

type JobCardRecords = {
  notes: string | null;
  items: { description: string; is_done: boolean }[];
  parts: { name: string; qty: number | null }[];
  failed: string[];
  more: { items: boolean; parts: boolean };
};

export async function loadJobCardRecords(db: SupabaseClient, jobCardId: string): Promise<JobCardRecords> {
  const [jobRes, itemRes, partRes] = await Promise.all([
    db.from("job_cards").select("notes").eq("id", jobCardId).maybeSingle(),
    db.from("job_items").select("id, description, is_done, created_at").eq("job_id", jobCardId)
      .order("created_at").order("id").limit(JOB_LIST_MAX + 1),
    db.from("job_parts").select("id, name, qty, created_at").eq("job_id", jobCardId)
      .order("created_at").order("id").limit(JOB_LIST_MAX + 1),
  ]);
  const failed: string[] = [];
  if (jobRes.error) failed.push("mechanic notes");
  if (itemRes.error) failed.push("work items");
  if (partRes.error) failed.push("parts");
  // Staff tambah kemas kini di hujung notes: jika terlalu panjang, simpan bahagian HUJUNG (terkini).
  const notes = String(jobRes.data?.notes ?? "").trim();
  const items = itemRes.data ?? [];
  const parts = partRes.data ?? [];
  return {
    notes: notes
      ? (notes.length > JOB_NOTES_MAX ? "(awal dipotong) ..." + notes.slice(-JOB_NOTES_MAX) : notes)
      : null,
    items: items.slice(0, JOB_LIST_MAX).filter((i) => String(i.description ?? "").trim()).map((i) => ({
      description: String(i.description).trim().slice(0, 150),
      is_done: Boolean(i.is_done),
    })),
    parts: parts.slice(0, JOB_LIST_MAX).filter((p) => String(p.name ?? "").trim()).map((p) => ({
      name: String(p.name).trim().slice(0, 100),
      qty: p.qty ?? null,
    })),
    failed,
    more: { items: items.length > JOB_LIST_MAX, parts: parts.length > JOB_LIST_MAX },
  };
}

export function jobCardRecordsText(r: JobCardRecords): string[] {
  const lines: string[] = [];
  if (r.failed.length) lines.push(`Rekod job card GAGAL dibaca (${r.failed.join(", ")}); jangan anggap kosong.`);
  if (!r.failed.includes("mechanic notes")) {
    lines.push(`Mechanic notes (job card, ditulis staff): ${r.notes ? r.notes.replace(/\s*\n\s*/g, " / ") : "-"}`);
  }
  if (r.items.length) {
    lines.push(
      `Work items job card (susunan mungkin tidak ikut app): ${r.items.map((i) => `[${i.is_done ? "siap" : "belum"}] ${i.description}`).join("; ")}${
        r.more.items ? " (ada lagi, tidak disenarai)" : ""
      }`,
    );
  }
  if (r.parts.length) {
    lines.push(
      `Parts job card (disenarai, belum tentu dipasang): ${r.parts.map((p) => `${p.name}${p.qty != null ? ` x${p.qty}` : ""}`).join("; ")}${
        r.more.parts ? " (ada lagi, tidak disenarai)" : ""
      }`,
    );
  }
  return lines;
}

// Ringkasan keadaan kes untuk dihantar bersama mesej juruteknik.
export async function buildCaseContext(db: SupabaseClient, caseRow: CaseRow, maxMessages: number) {
  const [{ data: job }, { data: vehicle }, { data: model }, { data: steps }, { data: results }, { data: hyps }, jobRecords] =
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
      loadJobCardRecords(db, caseRow.job_card_id),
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
    ...jobCardRecordsText(jobRecords),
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

// Rekod ralat yang dilog (untuk kos) bermula dengan penanda ini dan tidak dihantar semula kepada model.
export const ERROR_LOG_PREFIX = "[ralat]";

// recentFull (Web UI sahaja): hanya N mesej terakhir dihantar penuh; sebelum itu, mesej juruteknik sahaja
// (jawapan lama AI dibuang untuk jimat token; langkah, keputusan dan punca sudah ada dalam konteks kes).
async function loadHistory(
  db: SupabaseClient,
  caseId: string,
  excludeMessageId: string | null,
  recentFull?: number,
): Promise<Anthropic.MessageParam[]> {
  const { data } = await db.from("diag_messages").select("id, role, content, created_at").eq("case_id", caseId)
    .not("content", "like", `${ERROR_LOG_PREFIX}%`)
    .order("created_at", { ascending: false }).limit(HISTORY_LIMIT);
  const rows = (data ?? []).reverse().filter((m) =>
    m.id !== excludeMessageId && m.content && (m.role === "user" || m.role === "assistant")
  );
  const kept = rows.filter((m, i) => recentFull === undefined || i >= rows.length - recentFull || m.role === "user");
  const history = kept.map((m) => ({ role: m.role as "user" | "assistant", content: String(m.content) }));
  // Mesej pertama mesti user. Jawapan pembukaan kes tidak ada mesej user yang dilog sebelumnya.
  if (history.length && history[0].role !== "user") history.unshift({ role: "user", content: "(Kes dibuka.)" });
  return history;
}

// Sumber nombor yang dibenarkan dari pangkalan data: SEMUA mesej juruteknik kes ini (tanpa had
// history), keputusan ujian (sudah disemak ada dalam mesej juruteknik), dan nilai baris rujukan
// yang dilekat pada langkah kes ini.
export async function loadAllowedSources(ctx: Ctx, extraTechnicianText: string[]) {
  const [{ data: userRows }, { data: results }, { data: steps }] = await Promise.all([
    ctx.db.from("diag_messages").select("content").eq("case_id", ctx.caseRow.id).eq("role", "user"),
    ctx.db.from("diag_test_results").select("value, unit").eq("case_id", ctx.caseRow.id),
    ctx.db.from("diag_steps").select("reference_id").eq("case_id", ctx.caseRow.id).not("reference_id", "is", null),
  ]);
  const technician = [...(userRows ?? []).map((r) => String(r.content ?? "")), ...extraTechnicianText];
  ctx.technicianText = technician.join("\n");
  ctx.corpus.push(ctx.technicianText);
  // Mechanic notes / work items / parts SENGAJA tidak dimasukkan dalam corpus: teks bebas staff
  // boleh mengandungi spec dari ingatan (Rule 3). Nombor dari situ akan ditanda untuk semakan manual.
  // Saiz enjin kes (contoh "1.5 L") bukan spec rekaan: benarkan model menyebutnya.
  let recordVariant: string | null = null;
  if (ctx.caseRow.car_model_id) {
    const { data } = await ctx.db.from("car_models").select("variant").eq("id", ctx.caseRow.car_model_id).maybeSingle();
    recordVariant = data?.variant ?? null;
  }
  for (const v of [ctx.caseRow.engine_variant, recordVariant]) {
    const cc = String(v ?? "").match(/\d\.\d/)?.[0];
    if (cc) ctx.corpus.push(`${cc} L`);
  }
  for (const r of results ?? []) ctx.corpus.push(`${r.value ?? ""} ${r.unit ?? ""}`);
  const ids = [...new Set((steps ?? []).map((s) => s.reference_id as string))];
  if (ids.length) {
    const { data: refs } = await ctx.db.from("diag_reference_verified").select("id, value, unit, condition").in(
      "id",
      ids,
    );
    for (const r of refs ?? []) {
      const ref = { id: r.id, value: r.value, unit: r.unit, condition: r.condition } as RefRow;
      ctx.refs.set(ref.id, ref);
      ctx.corpus.push(refText(ref));
    }
  }
}

export class AgentRefusal extends Error {}

export function anthropicClient() {
  const apiKey = Deno.env.get("DIAG_ANTHROPIC_API_KEY") ?? "";
  if (!apiKey) throw new Error("Secret DIAG_ANTHROPIC_API_KEY belum diset.");
  // Tiada cubaan semula automatik SDK: cubaan semula dibuat di bawah, hanya jika masa giliran cukup.
  return new Anthropic({ apiKey, maxRetries: 0 });
}

const PER_CALL_TIMEOUT_MS = 60_000;

function retryable(error: unknown) {
  if (error instanceof Anthropic.APIConnectionError) return true; // termasuk timeout
  if (error instanceof Anthropic.APIError) {
    const status = error.status ?? 0;
    return status === 429 || status === 529 || status >= 500;
  }
  return false;
}

// Satu panggilan Claude dengan had masa ikut deadline giliran, dan satu cubaan semula jika masa cukup.
export async function withDeadline<T>(deadline: number, call: (timeout: number) => Promise<T>): Promise<T> {
  for (let attempt = 0;; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 10_000) throw new AgentTimeout("Masa proses tamat sebelum jawapan siap.");
    try {
      return await call(Math.min(PER_CALL_TIMEOUT_MS, remaining - 5_000));
    } catch (error) {
      const left = deadline - Date.now();
      if (attempt === 0 && retryable(error) && left > 40_000) {
        await new Promise((r) => setTimeout(r, 2_000));
        continue;
      }
      throw error;
    }
  }
}

// Satu giliran agent: history kes + mesej baru -> jawapan (dengan tools).
// userMessageId = id baris diag_messages untuk mesej juruteknik ini (null jika tidak dilog, contoh
// arahan pembukaan kes); baris itu dikeluarkan dari history kerana dihantar semula bersama konteks.
// Kos dan apa yang disimpan dikumpul dalam `meter` walaupun giliran gagal separuh jalan.
export async function runAgentTurn(opts: {
  db: SupabaseClient;
  caseRow: CaseRow;
  actor: Actor;
  userText: string;
  userMessageId: string | null;
  maxMessages: number;
  meter: Meter;
  deadline: number; // epoch ms
  // Pilihan untuk Web UI (diag-web). Bot Telegram tidak menghantar medan ini, jadi kelakuannya sama.
  systemPrompt?: string;
  recentFull?: number;
  // Medan berstruktur dari borang (mileage, enjin): dikira sebagai teks yang juruteknik taip sendiri.
  technicianFacts?: string[];
  // Teks lain yang nombornya boleh dipetik (simptom, nota keputusan), tetapi BUKAN bukti juruteknik menaipnya.
  citable?: string[];
  engineLocked?: boolean;
  // Nota sistem yang ditambah selepas konteks kes.
  contextNote?: string;
}): Promise<AgentResult> {
  const client = anthropicClient();
  const model = Deno.env.get("DIAG_MODEL") || "claude-sonnet-5-5";
  const ctx: Ctx = {
    db: opts.db,
    caseRow: opts.caseRow,
    actor: opts.actor,
    corpus: [],
    technicianText: "",
    meter: opts.meter,
    refs: new Map(),
    engineLocked: opts.engineLocked,
  };

  const history = await loadHistory(opts.db, opts.caseRow.id, opts.userMessageId, opts.recentFull);
  const context = await buildCaseContext(opts.db, opts.caseRow, opts.maxMessages);
  // Mesej pembukaan (tidak dilog) bukan teks juruteknik, jadi tidak dikira sebagai sumber nombor.
  await loadAllowedSources(ctx, [
    ...(opts.userMessageId ? [opts.userText] : []),
    ...(opts.technicianFacts ?? []),
  ]);
  ctx.corpus.push(...(opts.citable ?? []));

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history,
    { role: "user", content: `${context}${opts.contextNote ? `\n\n${opts.contextNote}` : ""}\n\n[MESEJ ${opts.actor.name}]\n${opts.userText}` },
  ];

  let finalText = "";
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    // Pusingan terakhir (had pusingan atau masa hampir tamat): paksa jawapan teks tanpa tool.
    const lastRound = round === MAX_TOOL_ROUNDS - 1 || opts.deadline - Date.now() < 35_000;
    const response = await withDeadline(opts.deadline, (timeout) =>
      client.beta.messages.create({
        model,
        max_tokens: 6000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: opts.systemPrompt ?? DIAG_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        tools: TOOLS,
        tool_choice: lastRound ? { type: "none" } : { type: "auto" },
        output_config: { effort: "medium" },
        // Cache automatik pada blok terakhir: pusingan tool seterusnya dalam giliran yang sama baca semula
        // prefix ini. Antara giliran (biasanya > 5 minit) cache tidak dijangka kena.
        cache_control: { type: "ephemeral" },
        messages,
      }, { timeout }));
    addUsage(opts.meter, model, response);

    if (response.stop_reason === "refusal") {
      throw new AgentRefusal("Claude menolak permintaan ini (refusal). Cuba tulis semula soalan dengan lebih spesifik.");
    }

    if (response.stop_reason === "tool_use" && !lastRound) {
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

    finalText = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    if (response.stop_reason === "max_tokens") finalText += "\n\n(Jawapan terpotong kerana terlalu panjang.)";
    break;
  }

  if (!finalText) finalText = "Maaf, tiada jawapan dihasilkan. Cuba hantar semula mesej.";
  return { text: finalText, flaggedSpecs: findUnsourcedSpecs(finalText, ctx.corpus.join("\n")) };
}

// Ringkasan kes semasa tutup (Haiku 5.5). Hanya fakta dari data kes.
export async function summariseCase(opts: {
  db: SupabaseClient;
  caseRow: CaseRow;
  actor: Actor;
  cause: string;
  fixDone: string;
  meter: Meter;
  deadline: number;
  citable?: string[]; // Web UI sahaja
}) {
  const client = anthropicClient();
  const model = Deno.env.get("DIAG_SUMMARY_MODEL") || "claude-haiku-5-5";
  const context = await buildCaseContext(opts.db, opts.caseRow, 0);
  const response = await withDeadline(opts.deadline, (timeout) =>
    client.messages.create({
      model,
      max_tokens: 4000,
      system: [{ type: "text", text: SUMMARY_SYSTEM_PROMPT }],
      output_config: { effort: "low" },
      messages: [{
        role: "user",
        content: `${context}\n\nPunca (juruteknik): ${opts.cause}\nKerja dibuat: ${opts.fixDone || "-"}`,
      }],
    }, { timeout }));
  addUsage(opts.meter, model, response);
  if (response.stop_reason === "refusal") throw new AgentRefusal("Ringkasan ditolak oleh Claude.");
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
  if (!text || response.stop_reason === "max_tokens") {
    throw new Error(response.stop_reason === "max_tokens" ? "Ringkasan terpotong (had token)." : "Ringkasan kosong.");
  }
  // Semakan nombor: sumber = semua teks juruteknik, keputusan ujian, rujukan pada langkah.
  const ctx: Ctx = {
    db: opts.db,
    caseRow: opts.caseRow,
    actor: opts.actor,
    corpus: [],
    technicianText: "",
    meter: opts.meter,
    refs: new Map(),
  };
  await loadAllowedSources(ctx, [opts.cause, opts.fixDone]);
  ctx.corpus.push(...(opts.citable ?? []));
  return { text, flaggedSpecs: findUnsourcedSpecs(text, ctx.corpus.join("\n")) };
}
