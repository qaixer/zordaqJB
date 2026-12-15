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

1. **Migration**: `supabase db push` (fail `20261216150000_attendance_source_ai.sql`).
2. **Deploy function**: `supabase functions deploy workshop-mcp`. `verify_jwt = false` dah ada dalam `config.toml`, dan tiada secret baru diperlukan.
3. **Deploy frontend** (Vercel) untuk halaman `/oauth/consent`.
4. **Supabase Dashboard → Authentication → OAuth Server**:
   - Enable OAuth 2.1 server.
   - **Authorization Path** = `/oauth/consent`.
   - **Allow dynamic client registration** = ON. Claude & ChatGPT daftar sendiri.
5. **Authentication → URL Configuration**: pastikan **Site URL** = `https://workshop.zordaqjb.my`. Path consent disambung pada Site URL. Auth dikongsi dengan payroll, jadi semak dulu sebelum ubah apa-apa.
6. (Disyorkan) **Authentication → JWT Keys**: guna kunci asimetrik (RS256/ES256), kerana diperlukan jika client minta scope `openid`.

## Sambung

- **Claude** (claude.ai / desktop / mobile): Settings → Connectors → *Add custom connector* → tampal URL di atas → Connect → login akaun workshop → **Allow**.
- **ChatGPT**: Settings → Apps & Connectors → Advanced → hidupkan *Developer mode* → *Create* → tampal URL, Authentication = OAuth → login → **Allow**.

Setiap staff sambung sendiri. Untuk tarik balik akses, buang connector dalam Claude/ChatGPT. Admin boleh lihat/padam client OAuth di Dashboard → Authentication → OAuth Apps.

## Keselamatan

- Token OAuth = JWT Supabase + claim `client_id`. RPC `attendance_clock_via_ai` hanya terima token yang ada `client_id`, jadi sesi browser biasa tak boleh buat rekod 'ai'. Policy insert staff kini wajib `source='app'`.
- Teks aduan/nota/booking datang dari customer. Tool tulis dihadkan kepada argumen eksplisit dan arahan server suruh AI anggap teks itu sebagai data.
- Uji: `node --test supabase/functions/workshop-mcp/` dan `node --test src/lib/*.test.js` (termasuk semakan salinan `_shared/leave.js` & `date.js`).
- `supabase/functions/_shared/leave.js` & `date.js` = salinan `src/lib/`. Bila ubah `src/lib/leave.js` atau `date.js`, salin semula: `cp src/lib/leave.js src/lib/date.js supabase/functions/_shared/`. Test akan gagal jika berbeza.
