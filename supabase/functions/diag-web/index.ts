// diag-web: backend Web UI diagnostik (app workshop). Edge function BARU, berasingan dari bot Telegram.
// Guna semula otak diagnostik ../diag-agent/agent.ts (prompt, tools, semakan nombor, kiraan kos).
//
// Panggilan: supabase.functions.invoke('diag-web', { body: { action: '...', ... } })  (POST sahaja)
// Ralat: { error, code } dengan status HTTP 4xx/5xx.
//
// Keselamatan: verify_jwt = true, kemudian token disahkan semula, profil mesti aktif dan role dibenarkan
// (ALLOWED_ROLES dalam lib.ts). Token sambungan Claude/ChatGPT (ada client_id) ditolak.
// Service role hanya digunakan di sini, tidak pernah dihantar ke browser.
//
// Tiada secret baru. Guna DIAG_ANTHROPIC_API_KEY dan pilihan DIAG_* yang sama dengan bot,
// dan had bajet dikira bersama bot (diag_month_cost_usd).
import { createClient } from "npm:@supabase/supabase-js@2";
import type { Actor } from "../diag-agent/agent.ts";
import { describeError, handleAction } from "./handlers.ts";
import { ALLOWED_ROLES, ApiError, bearerToken, type Body, corsHeaders, jwtClaims, scrub } from "./lib.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

const MAX_BODY_BYTES = 50_000;

function serviceClient() {
  return createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function authenticate(req: Request, db: ReturnType<typeof serviceClient>): Promise<Actor> {
  const token = bearerToken(req.headers.get("Authorization"));
  if (!token) throw new ApiError(401, "login", "Sesi login diperlukan.");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) throw new ApiError(401, "login", "Sesi login tidak sah atau tamat.");
  const claims = jwtClaims(token);
  if (!claims || claims.client_id) throw new ApiError(403, "akses", "Hanya app workshop boleh guna fungsi ini.");

  const { data: profile, error: profileError } = await db.from("profiles")
    .select("id, full_name, nickname, role, is_active").eq("id", data.user.id).maybeSingle();
  if (profileError) throw new Error(`Gagal semak profil: ${profileError.message}`);
  if (!profile?.is_active || !ALLOWED_ROLES.includes(profile.role)) {
    throw new ApiError(403, "akses", "Akaun ini belum dibenarkan guna diagnostik AI.");
  }
  return {
    profileId: profile.id,
    name: profile.nickname || profile.full_name || "Juruteknik",
    telegramUserId: 0, // tidak digunakan oleh otak diagnostik; mesej web tidak menyimpan ID Telegram
    isAdmin: profile.role === "admin",
  };
}

function background(work: Promise<unknown>) {
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(work);
}

Deno.serve(async (req) => {
  const headers = corsHeaders(req.headers.get("Origin"));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  try {
    if (req.method !== "POST") throw new ApiError(405, "input", "Kaedah tidak disokong.");
    const db = serviceClient();
    const actor = await authenticate(req, db);
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) throw new ApiError(413, "input", "Permintaan terlalu besar.");
    let body: Body | null = null;
    try {
      body = JSON.parse(raw);
    } catch (_) {
      // dikendalikan di bawah
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "input", "JSON tidak sah.");
    return json(await handleAction({ db, actor, background }, body));
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message, code: error.code }, error.status);
    console.error(`diag-web gagal: ${scrub(error instanceof Error ? error.message : String(error))}`);
    return json({ error: describeError(error), code: "dalaman" }, 500);
  }
});
