import { assert, assertEquals, assertStringIncludes, assertThrows } from "jsr:@std/assert@1";
import { DIAG_SYSTEM_PROMPT } from "../diag-agent/prompts.ts";
import {
  ApiError,
  bearerToken,
  casePatch,
  citableText,
  corsHeaders,
  jwtClaims,
  needUuid,
  requestView,
  resultFlag,
  resultPatch,
  engineVariant,
  scrub,
  technicianFacts,
  text,
  WEB_SYSTEM_PROMPT,
} from "./lib.ts";

const ID = "11111111-2222-4333-8444-555555555555";

Deno.test("prompt web: rujukan Telegram ditukar, peraturan asal kekal", () => {
  assertStringIncludes(DIAG_SYSTEM_PROMPT, "melalui Telegram");
  assertStringIncludes(DIAG_SYSTEM_PROMPT, "juruteknik tutup dengan /tutup");
  assert(!WEB_SYSTEM_PROMPT.includes("Telegram"));
  assert(!WEB_SYSTEM_PROMPT.includes("/tutup"));
  for (const rule of ["HANYA boleh diberi jika datang dari tool search_reference", "KESELAMATAN", "Jangan cadang tukar part"]) {
    assertStringIncludes(WEB_SYSTEM_PROMPT, rule);
  }
});

Deno.test("casePatch: hanya medan yang dihantar, DTC dinormalkan", () => {
  assertEquals(casePatch({ action: "x" }), {});
  assertEquals(casePatch({ dtcs: ["p0301", "P 0301", "u0100"], engine_variant: " 1.8 TGDi ", mileage_km: null }), {
    dtcs: ["P0301", "U0100"],
    engine_variant: "1.8 TGDi",
    mileage_km: null,
  });
  assertEquals(casePatch({ car_model_id: "", symptoms: "" }), { car_model_id: null, symptoms: null });
  for (const bad of [{ dtcs: ["P03"] }, { dtcs: "P0301" }, { mileage_km: "85000" }, { mileage_km: -1 }, { car_model_id: "x" }]) {
    assertThrows(() => casePatch(bad), ApiError);
  }
});

Deno.test("pengesahan input", () => {
  assertEquals(needUuid({ a: ID.toUpperCase() }, "a"), ID);
  assertThrows(() => needUuid({}, "a"), ApiError);
  assertThrows(() => text({ a: " " }, "a", 5, true), ApiError);
  assertThrows(() => text({ a: "123456" }, "a", 5), ApiError);
  assertThrows(() => text({ a: { x: 1 } }, "a", 5), ApiError);
  assertEquals(resultFlag({}), "tak_pasti");
  assertThrows(() => resultFlag({ flag: "ok" }), ApiError);
  assertEquals(resultPatch({ value: "9.7" }), { value: "9.7" });
  assertEquals(resultPatch({ note: "" }), { note: null });
  assertThrows(() => resultPatch({}), ApiError);
});

Deno.test("token dan CORS", () => {
  assertEquals(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assertEquals(bearerToken(null), null);
  const payload = btoa(JSON.stringify({ sub: "u", client_id: "c" })).replace(/=+$/, "");
  assertEquals(jwtClaims(`h.${payload}.s`)?.client_id, "c");
  assertEquals(jwtClaims("rosak"), null);
  assertEquals(corsHeaders("https://jahat.example")["Access-Control-Allow-Origin"], "https://workshop.zordaqjb.my");
  assertEquals(corsHeaders("http://localhost:5173")["Access-Control-Allow-Origin"], "http://localhost:5173");
});

Deno.test("requestView: kunci luput = gagal", () => {
  const row = {
    id: ID,
    kind: "analisis",
    status: "diproses",
    error: null,
    busy_until: "2026-12-23T00:00:00Z",
    created_at: "2026-12-22T23:56:00Z",
    finished_at: null,
    reply_message_id: null,
  };
  assertEquals(requestView(row, Date.parse("2026-12-22T23:59:00Z")).status, "diproses");
  assertEquals(requestView(row, Date.parse("2026-12-23T00:01:00Z")).status, "gagal");
});

Deno.test("technicianFacts dan scrub", () => {
  assertEquals(technicianFacts({ mileage_km: 85000, engine_variant: "1.8 TGDi" }), ["85000 km", "Enjin: 1.8 TGDi"]);
  assertEquals(citableText({ symptoms: "misfire", conditions: null }, [null, "jatuh ke 9.1 V"]), ["misfire", "jatuh ke 9.1 V"]);
  assertEquals(scrub("key sk-ant-abc_123 tamat"), "key sk-ant-<key> tamat");
});

Deno.test("engineVariant seragamkan saiz enjin", () => {
  assertEquals(engineVariant("1,5 TGDi"), "1.5 TGDi");
  assertEquals(engineVariant("1332cc CVT"), "1.3 CVT");
  assertEquals(engineVariant("1998 cc"), "2.0");
  for (const v of ["1,500cc", "1.500cc", "1,498 cc", "1500CC"]) assertEquals(engineVariant(v), "1.5");
  assertEquals(engineVariant("1.8 TGDi (JLE-4G18TDB)"), "1.8 TGDi (JLE-4G18TDB)");
  for (const v of ["1.0.5", "1.5 atau 1.8", "11.5", "1.50"]) assertThrows(() => engineVariant(v), ApiError);
  assertEquals(engineVariant("EV"), "EV");
  assertEquals(engineVariant(""), null);
  assertThrows(() => engineVariant("JLH-3G15TD"), ApiError);
});
