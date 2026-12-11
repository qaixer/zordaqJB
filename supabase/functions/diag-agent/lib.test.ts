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
  const corpus = 'rujukan: {"item":"Battery voltage","value":"13.5-14.8","unit":"V"}\nuser: bateri 12.1 V';
  assertEquals(findUnsourcedSpecs("Jangkaan 13.5-14.8 V. Anda ukur 12.1V.", corpus), []);
  assertEquals(findUnsourcedSpecs("Rintangan coil sepatutnya 0.5-1.0 Ω dan torque 25 Nm", corpus), ["0.5-1.0 Ω", "25 Nm"]);
  assertEquals(findUnsourcedSpecs("Tekanan minyak 350 kPa", ""), ["350 kPa"]);
  assertEquals(findUnsourcedSpecs("Langkah 1 dan 2", ""), []);
  assertEquals(findUnsourcedSpecs("Volt 12,1 V", "12.1"), []);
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
