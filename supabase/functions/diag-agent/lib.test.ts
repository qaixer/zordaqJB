import { assertEquals } from "jsr:@std/assert@1";
import {
  chunkText,
  costUsd,
  extractDtcs,
  findUnsourcedSpecs,
  normalizePlate,
  numbersSubset,
  parseClose,
  parseCommand,
  responseCost,
  typedMileages,
  variantConfirmed,
} from "./lib.ts";

Deno.test("parseCommand", () => {
  assertEquals(parseCommand("/kes WXX 1234"), { name: "kes", args: "WXX 1234" });
  assertEquals(parseCommand("/KES@zordaq_diag_bot jvg2401"), { name: "kes", args: "jvg2401" });
  assertEquals(parseCommand("/tutup punca: a\nkerja: b"), { name: "tutup", args: "punca: a\nkerja: b" });
  assertEquals(parseCommand("bateri 12.4 V"), null);
});

Deno.test("normalizePlate", () => {
  assertEquals(normalizePlate(" wxx-1234 "), "WXX1234");
});

Deno.test("parseClose labelled", () => {
  assertEquals(parseClose("punca: coil 1 rosak\nkerja: tukar coil 1\nsistem: ignition"), {
    cause: "coil 1 rosak",
    fixDone: "tukar coil 1",
    system: "ignition",
    component: "",
  });
});

Deno.test("parseClose pipe and plain", () => {
  assertEquals(parseClose("coil 1 rosak | tukar coil")?.fixDone, "tukar coil");
  assertEquals(parseClose("coil rosak")?.cause, "coil rosak");
  assertEquals(parseClose("  "), null);
  assertEquals(parseClose("kerja: tukar coil"), null);
});

Deno.test("costUsd sonnet 5.5 and haiku", () => {
  assertEquals(costUsd("claude-sonnet-5-5", { input_tokens: 1_000_000, output_tokens: 100_000 }), 3);
  assertEquals(
    costUsd("claude-sonnet-5-5", { input_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 }),
    2.6,
  );
  assertEquals(costUsd("claude-haiku-5-5", { input_tokens: 2000, output_tokens: 400 }), 0.0004);
  // model tak dikenali: harga konservatif
  assertEquals(costUsd("model-lain", { input_tokens: 1_000_000 }), 5);
});

Deno.test("findUnsourcedSpecs flags numbers not in corpus", () => {
  const corpus = "13.5-14.8 V engine running\nuser: bateri 12.1 V";
  assertEquals(findUnsourcedSpecs("Jangkaan 13.5-14.8 V. Anda ukur 12.1V.", corpus), []);
  assertEquals(findUnsourcedSpecs("Rintangan coil sepatutnya 0.5-1.0 Ω dan torque 25 Nm", corpus), ["0.5-1.0 Ω", "25 Nm"]);
  assertEquals(findUnsourcedSpecs("Tekanan minyak 350 kPa", ""), ["350 kPa"]);
  assertEquals(findUnsourcedSpecs("Langkah 1 dan 2", ""), []);
  assertEquals(findUnsourcedSpecs("Volt 12,1 V", "12.1 V"), []);
});

Deno.test("extractDtcs", () => {
  assertEquals(extractDtcs("p0301, P0302 dan u0100 p0301"), ["P0301", "P0302", "U0100"]);
});

Deno.test("chunkText", () => {
  const long = Array.from({ length: 50 }, (_, i) => `Perenggan ${i} ` + "x".repeat(200)).join("\n\n");
  const chunks = chunkText(long, 1000);
  assertEquals(chunks.every((c) => c.length <= 1000), true);
  assertEquals(chunks.join("").replace(/\s/g, "").length, long.replace(/\s/g, "").length);
  assertEquals(chunkText(""), []);
});

Deno.test("findUnsourcedSpecs wider units and pins", () => {
  assertEquals(findUnsourcedSpecs("Bateri patut 12 volts, idle 800 rpm, trim 10%", ""), ["12 volts", "800 rpm", "10%"]);
  assertEquals(findUnsourcedSpecs("Semak pin 3 pada connector", ""), ["pin 3"]);
  assertEquals(findUnsourcedSpecs("Semak pin 3 pada connector", "Pin 3: signal"), []);
  assertEquals(findUnsourcedSpecs("torque 25 lb-ft", ""), ["25 lb-ft"]);
});

Deno.test("numbersSubset", () => {
  assertEquals(numbersSubset("13.5-14.8 V", "13.5-14.8 V engine running"), true);
  assertEquals(numbersSubset("0.5 ohm", "13.5-14.8 V"), false);
  assertEquals(numbersSubset("tiada nombor", "x"), true);
});

Deno.test("responseCost sums fallback iterations", () => {
  const usage = {
    input_tokens: 100,
    output_tokens: 10,
    iterations: [
      { type: "message", model: null, input_tokens: 1_000_000, output_tokens: 0 },
      { type: "fallback_message", model: "claude-sonnet-5", input_tokens: 1_000_000, output_tokens: 0 },
    ],
  };
  assertEquals(responseCost("claude-sonnet-5-5", "claude-sonnet-5", usage).cost, 4);
  assertEquals(responseCost("claude-sonnet-5-5", "claude-sonnet-5-5", { input_tokens: 1_000_000, output_tokens: 0 }).cost, 2);
});

Deno.test("unit-aware guard: digits from DTC, plate or variant do not validate specs", () => {
  const typed = "X70 1.5 TGDi, P0300, misfire silinder 3, plat WXX1234";
  assertEquals(findUnsourcedSpecs("semak pin 3, bekalan 1.5 V, tekanan 300 kPa", typed), [
    "1.5 V",
    "300 kPa",
    "pin 3",
  ]);
  assertEquals(findUnsourcedSpecs("bekalan 12.1 V", "bateri 12.1 volt"), []);
  assertEquals(findUnsourcedSpecs("idle 1,500 rpm", "1500 rpm"), []);
  assertEquals(findUnsourcedSpecs("antara 0.5 dan 1.0 Ω", "0.5-1.0 ohm"), []);
  assertEquals(findUnsourcedSpecs("pin 3 dan 4", "Pin 3: signal"), ["pin 3 dan 4"]);
  assertEquals(findUnsourcedSpecs("tekanan 980 mbar, MAF 4 g/s, timing 10°", ""), ["980 mbar", "4 g/s", "10°"]);
});

Deno.test("numbersSubset is unit-aware", () => {
  assertEquals(numbersSubset("2000 V", "13.5-14.8 V at 2000 rpm"), false);
  assertEquals(numbersSubset("13.5-14.8 V", "13.5-14.8 V at 2000 rpm"), true);
});

Deno.test("variantConfirmed", () => {
  assertEquals(variantConfirmed("1.8 TGDi", "kereta ni 1.5 TGDi", null), false);
  assertEquals(variantConfirmed("1.8 TGDi", "enjin 1.8", null), true);
  assertEquals(variantConfirmed("1.5 TGDi (JLH-3G15TD)", "", "1.5 TGDi AWD"), true);
  assertEquals(variantConfirmed("1.8 TGDi", "mileage 11.8k", null), false);
  assertEquals(variantConfirmed("3G15", "enjin 3g15", null), true);
  assertEquals(variantConfirmed("1.8 TGDi", "tekanan fuel 1.8 bar", null), false);
  assertEquals(variantConfirmed("1.8 TGDi", "ni X70 1.8L", null), true);
  assertEquals(variantConfirmed("1.8 TGDi", "", "1.8 6-SPEED 2WD"), true);
});

Deno.test("guard covers torque, pressure and current units", () => {
  assertEquals(findUnsourcedSpecs("torque 36 ft-lb", "").length, 1);
  assertEquals(findUnsourcedSpecs("tekanan 3.0 kg/cm2", "").length, 1);
  assertEquals(findUnsourcedSpecs("parasitic 50 µA", "").length, 1);
  assertEquals(findUnsourcedSpecs("ketatkan bolt 3.5 kg-m", "").length, 1);
  assertEquals(findUnsourcedSpecs("vakum 60 cmHg, bateri 600 CCA, minyak 4.2 liter, coolant 90 deg C", "").length, 4);
  assertEquals(findUnsourcedSpecs("injector 2.5 ms, 15 kilohm, 55 W", "").length, 3);
});

Deno.test("guard covers BM and spelled-out units", () => {
  assertEquals(findUnsourcedSpecs("semak fius 15 amp, coolant 90 darjah", "").length, 2);
  assertEquals(findUnsourcedSpecs("tayar 2.2 kg, minyak 500 ml, sensor 10 k ohm, 4 kilo ohm", "").length, 4);
  assertEquals(findUnsourcedSpecs("90 celsius", "coolant 90 °C"), []);
  assertEquals(findUnsourcedSpecs("fius 15 A", "fius 15 amp"), []);
});

Deno.test("bare L capacity, fluid amount not engine size, mileage tokens", () => {
  assertEquals(findUnsourcedSpecs("Tambah ATF 3.5 L, minyak 4.2L", ""), ["3.5 L", "4.2L"]);
  assertEquals(findUnsourcedSpecs("enjin 1.5L", "1.5 L"), []);
  assertEquals(variantConfirmed("1.5 TGDi", "tambah 1.5 l minyak", null), false);
  assertEquals(variantConfirmed("1.5 TGDi", "kereta 1.5T", null), true);
  const m = typedMileages("DTC P0301, bateri 12.4 V, mileage 85k");
  assertEquals(m.has(85000), true);
  assertEquals(m.has(301000), false);
  assertEquals(m.has(12400), false);
  assertEquals(typedMileages("odo 123,456").has(123456), true);
  assertEquals(typedMileages("plat WXX1234").has(1234), false);
});
