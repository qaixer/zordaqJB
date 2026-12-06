# CLAUDE.md — Zordaq Workshop (repo `zordaq-jb`)

## Konteks
- Sistem dalaman bengkel **Zordaq Motorsports JB** (Skudai, Johor). Pemilik/admin: Paan.
- Repo ini = **module WORKSHOP**: attendance (GPS clock-in), leave (MC/AL/UPL), appointment (termasuk Telegram & Google Calendar), job card.
- Frontend: Vite → Vercel project `zordaq-jb` → workshop.zordaqjb.my / zordaqjb.my
- Database: Supabase project **Workshop** (`uazvibzsttcazxdbzlwr`) — **DIKONGSI dengan module payroll** (repo `zordaq-payroll`).
- Baca `SYSTEM_MAP.md` untuk peta penuh table, function dan edge function.

## Skop repo ini
Boleh ubah:
- Table: `attendance`, `attendance_audit_log`, `settings`, `leave_balances`, `leave_requests`, `vehicles`, `job_*`, `appointments`, `telegram_appointment_staging`, `google_calendar_*`
- Edge functions: `telegram-appointment-webhook`, `telegram-screenshot-agent`, `notify-telegram-ready`, `google-calendar-appointments`
- Storage: `job-photos`, `leave-attachments`

JANGAN ubah:
- Mana-mana table `payroll_*` — milik repo payroll.

Hati-hati (SHARED / dibaca oleh payroll):
- `profiles`, `is_admin()`, `handle_new_user()`, `complete_own_profile()`, edge function `invite-staff` & `admin-update-password` → perubahan beri kesan pada kedua-dua app.
- `attendance`, `leave_requests`, `leave_balances` → payroll membaca table ini untuk kira gaji/OT/potongan. **Jangan rename/padam/tukar maksud kolum** tanpa semak kod payroll dan maklumkan Paan.

## Peraturan bisnes penting
- Job card sengaja **terbuka untuk semua staff** (kerja berpasukan, no-blame). Jangan tambah sekatan "hanya pemilik job boleh edit" kecuali Paan minta.
- `plate_no` = PK `vehicles`, sentiasa dinormalkan (`normalize_plate_no`). Sejarah kereta dilihat ikut plate_no.
- Status job: `Baru` → `Diagnos` → `Tunggu Parts` → `Sedang Repair` → `Siap` → `Collected`.
- Cuti: tiada carry forward AL. Had MC/AL tahunan diset admin; cron `leave-balances-new-year` jana baki tahun baru.
- Clock-in hanya dalam radius GPS bengkel (`settings.radius_m`). Admin boleh override, wajib ada reason (audit log).
- Bot Telegram utama (ZordaqJB Notification) & webhook booking sedia ada **jangan diubah** bila tambah ciri baru — buat function berasingan.

## Cara kerja
- Perubahan kod & database dibuat dari PC Paan supaya live & local selari.
- Sebelum cadang perubahan database, semak schema **live** di Supabase (`uazvibzsttcazxdbzlwr`) dan pastikan table itu milik workshop ikut `SYSTEM_MAP.md` — jangan agak.
- Perubahan schema → buat sebagai migration. Semak dulu migration sedia ada sebelum tambah.
- Setiap cadangan yang ubah `attendance`, `leave_requests`, `leave_balances` atau komponen SHARED (`profiles`, `is_admin()`, `invite-staff`, `admin-update-password`) **wajib nyatakan kesannya** pada payroll / kedua-dua app sebelum dibuat.
- Semua table baru wajib RLS enabled.
- Bila tambah/ubah table, function atau edge function → kemas kini `SYSTEM_MAP.md` (dan ingatkan Paan salin ke repo payroll).
- Bahasa UI: Bahasa Melayu.

## Subagent & model (jimat token)
Setup dalam `.claude/`: model utama Sonnet + advisor Opus (`.claude/settings.json`). Serahkan kerja kepada subagent dalam `.claude/agents/` ikut jenis:
- Cari fail / faham struktur projek → `pencari-code` (Haiku). Guna ini dulu sebelum baca banyak fail sendiri.
- Error, build log Vercel, log Supabase, stack trace panjang → `pembaca-log` (Haiku).
- Reka table/migration/RLS/module baru, atau bug degil selepas 2 cubaan → `arkitek` (Opus), kemudian laksanakan pelan langkah demi langkah.
- Apa-apa perubahan yang sentuh `attendance`, `leave_requests`, `leave_balances`, `profiles` atau komponen SHARED → `penyemak-kesan-payroll` (Opus) WAJIB semak sebelum dianggap siap.
- Kerja coding yang skop jelas dan tak perlu konteks perbualan → buat sendiri atau serah kepada `tukang-code` (Sonnet).
- Jangan serahkan kerja yang sangat kecil (ubah 1–2 baris) kepada subagent; buat terus, lebih jimat.

`git push`, `supabase db push`/`functions deploy`/`secrets set` dan `vercel` deploy/env disekat dalam `.claude/settings.json` (`permissions.deny`) untuk model utama dan semua subagent. Paan jalankan sendiri bila perlu.
