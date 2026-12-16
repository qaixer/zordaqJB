# MCP Workshop: sambung Claude & ChatGPT

Edge function `workshop-mcp` ialah MCP server (Streamable HTTP, stateless). Staff login guna akaun workshop sendiri melalui **Supabase OAuth 2.1 Server**. Semua tool berjalan sebagai staff tersebut, jadi RLS, audit log dan peranan admin/staff sama seperti dalam app. Function ini tidak guna service role.

**URL connector:** `https://uazvibzsttcazxdbzlwr.supabase.co/functions/v1/workshop-mcp`

## Tool

| Tool | Jenis | Nota |
|---|---|---|
| `whoami` | baca | Akaun & tarikh hari ini (MYT) |
| `search_job_cards` | baca | Ikut plate / status / teks aduan. Default: job belum Collected |
| `get_job_card` | baca | Work items, parts, sejarah status, kenderaan, nota |
| `vehicle_history` | baca | Semua job satu plate |
| `list_appointments` | baca | Default hari ini + 6 hari |
| `attendance_today` | baca | Staff: rekod sendiri. Admin: status semua staff |
| `my_leave` | baca | Baki MC/AL (logik `src/lib/leave.js`) + permohonan |
| `list_leave_requests` | baca | Admin semua; staff sendiri |
| `update_job_status` | tulis | Wajib `expected_plate_no` padan. Compare-and-set. Masuk `job_status_history` & audit |
| `create_appointment` | tulis | Status `Pending Review`, sync Google Calendar (sama macam app) |
| `apply_leave` | tulis | MC/AL sahaja, status Pending, semak baki & bertindih seperti app |
| `clock_in_out` | tulis | Rekod `source='ai'`, tiada GPS, ditanda "Via AI" untuk admin |

## Langkah Paan (dari PC / Dashboard)

1. **Migration**: JANGAN `supabase db push`. Sejarah migration live tak sama dengan fail repo (migration 8 Dis tiada dalam sejarah, versi diag berbeza), jadi push akan cuba jalankan semula migration lama. Jalankan **satu fail sahaja**, `supabase/migrations/20261216150000_attendance_source_ai.sql`, melalui SQL Editor (atau cara sama macam migration terbaru).
2. **Deploy function**: `supabase functions deploy workshop-mcp`. `verify_jwt = false` dah ada dalam `config.toml`, dan tiada secret baru diperlukan.
3. **Deploy frontend** (Vercel) untuk halaman `/oauth/consent`.
4. **Supabase Dashboard → Authentication → OAuth Server**:
   - Enable OAuth 2.1 server.
   - **Authorization Path** = `/oauth/consent`.
   - **Allow dynamic client registration** = ON. Claude & ChatGPT daftar sendiri.
5. **Authentication → URL Configuration**: semak **Site URL**, sebab path consent disambung pada Site URL. Jika Site URL = `workshop.zordaqjb.my`, `zordaqjb.my` atau `www.zordaqjb.my` (semua projek Vercel workshop yang sama), **jangan ubah apa-apa**. Jika ia menghala ke payroll, berhenti dan bincang dulu: tukar Site URL juga mengubah link email jemputan/reset password untuk app payroll (Auth dikongsi).
6. **JWT signing key**: projek dah guna ES256 (disemak 16 Dis 2026, `/auth/v1/.well-known/jwks.json`), jadi scope `openid` OK. Tiada tindakan.

**Kesan pada payroll bila OAuth server dihidupkan:** login payroll tak berubah (token biasa sama). Yang baru hanyalah client OAuth (Claude/ChatGPT) yang boleh dapat token staff selepas staff klik Allow. Token itu juga boleh baca data payroll yang RLS benarkan kepada staff/admin tersebut (contoh admin → `payroll_*`), tetapi tool MCP tidak menyentuh table `payroll_*` kecuali `payroll_public_holidays` (baca) untuk kira cuti.

## Sambung

- **Claude** (claude.ai / desktop / mobile): Settings → Connectors → *Add custom connector* → tampal URL di atas → Connect → login akaun workshop → **Allow**.
- **ChatGPT**: Settings → Apps & Connectors → Advanced → hidupkan *Developer mode* → *Create* → tampal URL, Authentication = OAuth → login → **Allow**.

Setiap staff sambung sendiri. Untuk tarik balik akses, buang connector dalam Claude/ChatGPT. Admin boleh lihat/padam client OAuth di Dashboard → Authentication → OAuth Apps.

## Ujian selepas sambung

1. Tanya Claude: "whoami". Ia patut papar nama & peranan anda.
2. Staff: minta "clock in" sekali. Jika keluar *"only available through the workshop MCP connector"*, bermakna claim `client_id` tiada di tempat yang dijangka dalam token, dan RPC `attendance_clock_via_ai` perlu dilaraskan. Semak rekod di Attendance: patut tertanda **Via AI · no GPS**.
3. Cuba `search_job_cards` dan `list_appointments`.

## Keselamatan

- Token OAuth = JWT Supabase + claim `client_id`. RPC `attendance_clock_via_ai` hanya terima token yang ada `client_id`, jadi sesi browser biasa tak boleh buat rekod 'ai'. Policy insert staff kini wajib `source='app'`.
- Teks aduan/nota/booking datang dari customer. Tool tulis dihadkan kepada argumen eksplisit dan arahan server suruh AI anggap teks itu sebagai data.
- Uji: `node --test supabase/functions/workshop-mcp/` dan `node --test src/lib/*.test.js` (termasuk semakan salinan `_shared/leave.js` & `date.js`).
- `supabase/functions/_shared/leave.js` & `date.js` = salinan `src/lib/`. Bila ubah `src/lib/leave.js` atau `date.js`, salin semula: `cp src/lib/leave.js src/lib/date.js supabase/functions/_shared/`. Test akan gagal jika berbeza.
