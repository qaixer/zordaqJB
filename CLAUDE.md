# CLAUDE.md — Zordaq Workshop (repo `zordaq-jb`)

## Konteks
- Sistem dalaman bengkel **Zordaq Motorsports JB** (Skudai, Johor). Pemilik/admin: Paan.
- Repo ini = **module WORKSHOP**: attendance (GPS clock-in), cuti (MC/AL/UPL), appointment (Telegram & Google Calendar), job card.
- Stack: Vite + React + Tailwind (PWA) → Vercel `zordaq-jb` (workshop.zordaqjb.my). Edge function Deno di Supabase.
- Database: Supabase project **Workshop** (`uazvibzsttcazxdbzlwr`) — **DIKONGSI dengan module payroll** (repo `zordaq-payroll`).
- **Baca `SYSTEM_MAP.md` dulu** untuk peta table, function, edge function dan fail frontend. Buka fail lain ikut keperluan sahaja.

## Arahan
- Package manager: **pnpm**. Build: `pnpm build`. Test: `node --test src/lib/*.test.js` (tiada script lint).

## Skop & sempadan
- Milik workshop (boleh ubah): `attendance*`, `settings`, `leave_*`, `vehicles`, `job_*`, `appointments`, `telegram_appointment_staging`, `google_calendar_*`, bucket `job-photos` & `leave-attachments`, edge function Telegram/Google Calendar.
- **SHARED** (`profiles`, `is_admin()`, `handle_new_user()`, `complete_own_profile()`, `invite-staff`, `admin-update-password`) → beri kesan pada kedua-dua app.
- Payroll **membaca** `attendance`, `leave_requests`, `leave_balances` untuk gaji/OT/potongan. Jangan rename/padam/tukar maksud kolum tanpa semak kod payroll.
- Table `payroll_*` milik repo payroll. Workshop **hanya** guna: tulis `payroll_employees.date_joined/date_left`, baca `payroll_employees` & `payroll_public_holidays` (kira cuti). Jangan ubah struktur/policy table `payroll_*` dari sini tanpa Paan setuju.
- Apa-apa perubahan pada komponen di atas **wajib nyatakan kesan pada payroll** sebelum dibuat, dan semak dengan subagent `penyemak-kesan-payroll`.

## Peraturan bisnes
- Job card sengaja **terbuka untuk semua staff** (kerja berpasukan, no-blame); semua perubahan masuk `job_card_audit_log`. Jangan tambah sekatan "hanya pemilik job boleh edit" kecuali Paan minta.
- `plate_no` = PK `vehicles`, sentiasa dinormalkan (`normalize_plate_no`). Sejarah kereta ikut plate_no.
- Status job: `Baru` → `Diagnos` → `Tunggu Parts` → `Sedang Repair` → `Siap` → `Collected`.
- Cuti (Akta Kerja 1955, logik dalam `src/lib/leave.js`): AL tiada carry forward, tetapi baki AL tahun lepas boleh guna hingga 31 Dis tahun ini. AL/MC tak kira Ahad & cuti umum; UPL kira hari kalendar. Had minimum ikut `date_joined`, prorata bila `date_left`. Cron `leave-balances-new-year` jana baki tahun baru.
- Clock-in hanya dalam radius GPS bengkel (`settings.radius_m`). Admin boleh override, wajib ada reason (audit log).
- Bot Telegram utama (ZordaqJB Notification) & webhook booking sedia ada **jangan diubah** bila tambah ciri baru — buat function berasingan.

## Cara kerja
- Kerja dari cloud diserahkan sebagai **PR**; Paan pull ke PC. Database live & deploy dibuat oleh Paan dari PC (deploy/push disekat dalam `.claude/settings.json`).
- Sebelum cadang perubahan database, semak schema **live** dan pemilikan table dalam `SYSTEM_MAP.md` — jangan agak.
- Perubahan schema → migration baru (format `YYYYMMDDHHMMSS_nama.sql`). Semak migration sedia ada dulu. Semua table baru wajib RLS enabled.
- **Jangan guna `supabase db push` / `migration up` / `migration repair`.** Rekod migration di live (`supabase_migrations`) tak sepadan dengan nama fail repo (versi live = masa apply, fail lama tiada timestamp, migration 16–17 Dis tiada rekod). Push akan gagal atau (selepas `repair`) cuba jalankan semula migration yang dah ada di live, termasuk `004_sample_data`. Apply migration secara manual satu-satu (SQL Editor / MCP `apply_migration`) selepas Paan setuju.
- Tambah/ubah table, function atau edge function → kemas kini `SYSTEM_MAP.md` dan ingatkan Paan salin ke repo payroll.
- Bahasa UI: asalnya ditetapkan Bahasa Melayu, tapi teks skrin sekarang kebanyakannya English. Ikut bahasa skrin sedia ada; tanya Paan sebelum tukar bahasa.

## Subagent
Model utama Sonnet + advisor Opus. Guna subagent dalam `.claude/agents/` ikut description masing-masing (cari kod → `pencari-code`, log → `pembaca-log`, reka DB/bug degil → `arkitek`, coding → `tukang-code`, kesan payroll → `penyemak-kesan-payroll` WAJIB). Kerja 1–2 baris buat terus.
