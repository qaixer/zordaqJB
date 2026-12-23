# SYSTEM MAP — Sistem Zordaq Motorsports JB

> Peta induk sistem. Letak fail yang SAMA dalam kedua-dua repo (workshop & payroll).
> Bila ada table / function / edge function baru, kemas kini fail ini dalam KEDUA-DUA repo.
> Disemak terus dari Supabase & Vercel pada 6 Dis 2026. Bahagian sempadan payroll & peta frontend disemak semula dari kod repo workshop pada 6 Dis 2026.
> 8 Dis 2026: tambah `car_models`, `vehicle_model_audit` dan `vehicles.car_model_id` (migration `20261208090000_car_models.sql`, sudah di live). `20261208100000_car_models_trim_variant.sql` buang nama model yang berulang dalam variant. `20261208120000_seed_perodua_models.sql` seed 29 model/generasi Perodua. `20261208110000_car_models_admin_delete.sql` benarkan admin padam model yang sedang digunakan (kereta jadi NULL, audit simpan id lama sebagai NULL).
> 8 Dis 2026: tambah `job_cards.mileage_km` dan table `service_schedule_items` (jadual servis ikut mileage, data ProCare tanpa harga) — migration `20261208130000_service_schedule.sql`, sudah di live. Tab Edit jadual servis. `20261208140000_service_schedule_staff_edit.sql` (sudah di live, disemak 16 Dis: `service_schedule_audit` wujud): staff boleh edit + `service_schedule_audit`. Nota: migration 8 Dis (`car_models_trim_variant`, `seed_perodua_models`, `service_schedule`, `service_schedule_staff_edit`) sudah berkesan di live tetapi tiada dalam sejarah migration Supabase (dijalankan terus, bukan melalui `db push`).
> 11 Dis 2026: halaman admin Diagnostic Reference + RPC `20261211150000_diag_reference_rpc.sql` (sudah di live 11 Dis, versi live `20261211143801`).
> 11 Dis 2026: modul Pembantu Diagnostik AI, 8 table `diag_*` + view `diag_reference_verified` + extension `pg_trgm` (migration `20261211130000_diag_tables.sql`, sudah di live 11 Dis, versi live `20261211135636`).
> 11 Dis 2026: Fasa 1 diagnostik: edge function `diag-agent` (bot Telegram "zordaq diag") + migration `20261211170000_diag_agent_phase1.sql` (3 table `diag_*` baru, guard punca, RPC service_role). Migration di live 12 Dis (versi `20261212002739`), `diag-agent` deploy 12 Dis.
> 16 Dis 2026: MCP server `workshop-mcp` (Claude & ChatGPT, login OAuth 2.1 Supabase, consent `/oauth/consent`) + migration `20261216150000_attendance_source_ai.sql` (`attendance.source` `app`/`ai`, GPS NULL bila `ai`, RPC `attendance_clock_via_ai`). Sudah di live 16 Dis (function `workshop-mcp` deploy, OAuth 2.1 Server aktif, migration dijalankan melalui SQL Editor — tiada dalam sejarah migration). Panduan: `docs/MCP_SETUP.md`.
> 16 Dis 2026: edge function `pitstop-sync-bot` (bot Telegram "Zordaq_pitstop_bot", berasingan dari bot utama) — `/sync` cetus GitHub Actions repo `qaixer/pitstop-sync` (tarik bayaran + no kereta dari portal Pitstop, CSV dihantar melalui bot ZordaqJB Notification). Tiada table, tiada kesan payroll. Sudah di live 16 Dis (function deploy, secrets diset, webhook Zordaq_pitstop_bot diset, diuji hujung-ke-hujung).

> 16 Dis 2026 (payroll): table `payroll_meal_ledger` + edge function `payroll-gxbank-ingest` (rekod duit makan GXBank dari Gmail). Tiada kesan workshop.
> 17 Dis 2026: notifikasi dalaman admin → staff: table `staff_notifications` + `staff_notification_recipients`, RPC `send_staff_notification`, `acknowledge_staff_notification`, `dismiss_staff_notification` (migration `20261217090000_staff_notifications.sql`, sudah di live 17 Dis). Tiada kesan payroll.
> 17 Dis 2026: status ABSENT (tidak hadir tanpa kebenaran): table `attendance_absences` + `attendance_absence_audit`, RPC `mark_attendance_absent`, `resolve_attendance_absence`, `link_leave_to_absences`, cron `attendance-auto-absent` → `mark_unrecorded_absences()` (migration `20261217120000_attendance_absences.sql`, sudah di live 17 Dis; cron dalam `supabase/manual/attendance_auto_absent_cron.sql`, dijadual semula di live 17 Dis selepas PR payroll merge, aktif).
> 18 Dis 2026 (payroll): **HR Fasa 3** — (1) **potongan gantung kerja s14 dalam enjin gaji** (tiada migration): gantung siasatan s14(2) & hukuman s14(1)(c) dari `payroll_hr_case_events` dipotong ikut bulan variabel (`previousMonth`), wages ÷ hari kalendar × hari × (100% − % dibayar), `payroll_items.attendance_summary.suspension` + `result.pendapatan.tolak_gantung(_butiran)`; bila kes ada `wages_restored`, run draft cadang bayar balik (`adjustments.gantung_dipulang`, `result.pendapatan.pulangan_gantung(_butiran)`). (2) **Surat HR**: table `payroll_hr_letters`, function `payroll_hr_letters_guard`, kolum `payroll_company.signatory_name/signatory_title` — migration `20261218100000_payroll_hr_letters.sql` (sudah di live 17 Dis melalui MCP `apply_migration` selepas Paan setuju, versi live `20261217170705`, bukan nama fail; jangan `db push`). Workshop cuma baca `payroll_company.work_end`: kolum baru nullable, **tiada kesan workshop**. (3) **Surat kontrak**: `payroll_hr_letters.case_id` jadi nullable + kolum `contract_id` (FK `payroll_hr_contracts`, restrict), 5 jenis surat baru, check `payroll_hr_letters_source_check`, guard diganti — migration `20261218120000_payroll_hr_contract_letters.sql` (sudah di live 17 Dis melalui MCP `apply_migration` selepas Paan setuju, versi live `20261217174122`, bukan nama fail; jangan `db push`). **Tiada kesan workshop.**
> 17 Dis 2026 (payroll): **potongan cuti umum s60D(2)** (ABSENT sah tepat sebelum/selepas cuti umum, Paan tanda per cuti umum dalam `payroll_items.inputs.adjustments.cuti_umum_hilang`, tolak ORP × hari) dan **ORP/HRP/had RM4,000/prorata s18A guna gaji pokok + elaun tetap** (`fixed_allowance`). Payroll kini baca `attendance`, `leave_requests`, `attendance_absences` dan `payroll_public_holidays` untuk bulan variabel **±14 hari**. Tiada migration, tiada perubahan table workshop.
> 17 Dis 2026 (payroll): **HR Fasa 2** — table `payroll_hr_cases`, `payroll_hr_case_events`, `payroll_hr_documents`, function `payroll_hr_cases_guard`, `payroll_hr_case_events_guard`, `payroll_hr_documents_guard`, bucket private `payroll-hr-documents` + 3 polisi `storage.objects` (admin sahaja). Audit guna semula `payroll_hr_audit_row`. Migration `20261217180000_payroll_hr_discipline_documents.sql` (sudah di live 17 Dis melalui MCP `apply_migration` selepas Paan setuju, versi live `20261217163150`, bukan nama fail; jangan `db push`). Page HR dapat tab Discipline / Documents / Audit log; run gaji amaran gantung kerja (baca sahaja). Baca `attendance_absences` sebagai bukti kes AWOL. **Tiada kesan workshop.**
> 17 Dis 2026 (payroll): **HR Fasa 1** — table `payroll_hr_contracts`, `payroll_hr_filings`, `payroll_hr_audit`, function `payroll_hr_contracts_guard`, `payroll_hr_audit_row`, RPC `payroll_hr_renew_contract` (migration `20261217140000_payroll_hr_contracts.sql`, sudah di live 17 Dis melalui MCP `apply_migration`, tiada dalam sejarah migration ikut nama fail). Page HR (admin). Baca `profiles` + `payroll_employees.date_joined/date_left` sahaja; **tidak tulis** `payroll_employees` atau table workshop. Tiada kesan workshop.
> 17 Dis 2026 (payroll): payroll **potong ABSENT** (s18A, gaji tidak diperoleh, bukan s24): baca `attendance_absences` `status = 'absent'` bulan variabel (`previousMonth`), formula sama dengan UPL, baris slip berasingan "Unpaid absence". Tiada migration, tiada perubahan table workshop.

## 1. Gambaran keseluruhan

| Lapisan | Workshop | Payroll |
|---|---|---|
| Vercel project | `zordaq-jb` (Vite) | `zordaq-payroll` (Vite) |
| Domain | workshop.zordaqjb.my, zordaqjb.my, www.zordaqjb.my | payroll.zordaqjb.my |
| Database | Supabase project **Workshop** (`uazvibzsttcazxdbzlwr`, ap-southeast-1) — **SATU database dikongsi** | (sama) |
| Login | Supabase Auth — satu akaun untuk kedua-dua app | (sama) |

Prinsip: **frontend berasingan, database berkongsi.** Pemisahan module dibuat melalui pemilikan table (lihat bawah), bukan melalui database berasingan.

## 2. Pemilikan table (schema `public`)

### 🔵 SHARED — dikongsi kedua-dua module (ubah dengan sangat berhati-hati)
| Table | Fungsi |
|---|---|
| `profiles` | Senarai staff (id = auth.users.id), nama, nickname, role `staff`/`admin`, is_active. Hampir semua table lain FK ke sini. |

Function shared: `is_admin()`, `handle_new_user()`, `complete_own_profile()`
Edge function shared: `invite-staff`, `admin-update-password`

### 🟢 WORKSHOP — milik repo `zordaq-jb`
**Attendance**
| Table | Fungsi |
|---|---|
| `attendance` | Rekod clock in/out (type `in`/`out`), GPS lat/lng, distance_m, edited_by_admin, `source` (`app` = GPS wajib; `ai` = melalui MCP, lat/lng/distance_m NULL, check `attendance_gps_by_source`). Staff insert terus hanya `source='app'`; rekod `ai` hanya melalui RPC `attendance_clock_via_ai` (token OAuth ada `client_id`). Payroll baca `id/staff_id/type/timestamp` sahaja (id untuk susunan halaman) — rekod `ai` dikira sama |
| `attendance_audit_log` | Log setiap edit attendance oleh admin (wajib ada reason) |
| `settings` | Satu baris (id=1): lokasi GPS bengkel (`workshop_lat`, `workshop_lng`) & `radius_m` untuk clock-in |

**Leave**
| Table | Fungsi |
|---|---|
| `leave_balances` | Had cuti setahun per staff per jenis (`MC`/`AL`/`UPL`), `limit_days`, `opening_used` |
| `leave_requests` | Permohonan cuti, status `Pending`/`Approved`/`Rejected`, lampiran |
| `leave_request_audit` | Log edit cuti Approved oleh admin (old_row/new_row jsonb, changed_by, reason wajib). Ditulis oleh RPC `admin_update_leave` sahaja; admin baca. Migration `20261218120000_leave_admin_edit.sql` (belum di live) |

RPC `admin_update_leave(id, expected type/start/end, type, start, end, admin_remark, attachment_path, reason)` (security definer + semak `is_admin()`): edit cuti Approved, tulis `leave_request_audit`, ABSENT yang dipaut tapi kini luar julat kembali `absent`, hari lepas yang dibuang dari cuti tanpa rekod (ikut `attendance_absence_candidates`) jadi ABSENT baru + notifikasi, ABSENT dalam julat baru jadi `leave` (`link_leave_to_absences`).
Function/trigger: `prevent_duplicate_attendance`, `attendance_clock_via_ai(p_type)` (security definer, MCP sahaja), `prevent_overlapping_leave_requests`, `ensure_leave_balances`, `leave_entitlements`, `leave_minimums`, `statutory_leave_min`, `enforce_statutory_leave_min`, `my_employment_dates`, `touch_settings_updated_at`
(`leave_entitlements`/`statutory_leave_min` baca `payroll_employees.date_joined/date_left` untuk had minimum & prorata. `my_employment_dates()` = security definer, pulangkan `date_joined/date_left` staf yang login sahaja — untuk tab Calendar di My Leave.)
Cron: `leave-balances-new-year` (31 Dis, 16:05 UTC = 1 Jan 00:05 MYT)
Storage bucket: `leave-attachments` (private)

**Notifikasi staff** (admin → staff; `source = 'system'` + `created_by` NULL dikhaskan untuk notifikasi automatik, contoh ABSENT)
| Table | Fungsi |
|---|---|
| `staff_notifications` | Satu notifikasi: header (≤120), content (≤2000), mode `alert` (merah) / `announcement` (hijau) / `instructions` (kuning), source `admin`/`system`, created_by (NULL = sistem), created_at |
| `staff_notification_recipients` | PK (notification_id, staff_id → profiles). `acknowledged_at` = "Faham", `dismissed_at` = "X" (pindah ke Inbox, bukan Faham), `deleted_at`/`deleted_by` = dipadam admin (soft delete). Staff baca baris sendiri yang belum dipadam sahaja; tiada insert/update/delete untuk staff |

RLS: admin penuh (`is_admin()`); staff SELECT baris penerima sendiri (`deleted_at is null`) dan notifikasi berkaitan. Anon di-revoke.
RPC: `send_staff_notification(header, content, mode, staff_ids[], all_staff)` (security invoker, admin sahaja; notifikasi + penerima dalam satu transaksi; `all_staff` = profile aktif role `staff`, penerima mesti aktif), `acknowledge_staff_notification(id)` & `dismiss_staff_notification(id)` (security definer, baris `auth.uid()` sahaja, set sekali, tiada undo).

**ABSENT — tidak hadir tanpa kebenaran** (Akta Kerja s18A/s60F/s15(2); payroll baca untuk potongan s18A)
| Table | Fungsi |
|---|---|
| `attendance_absences` | Satu baris per staff per tarikh, `unique (staff_id, absence_date)`. Kolum: `id`, `staff_id` → profiles, `absence_date` (date, waktu Malaysia), `status` (`absent` = ABSENT aktif, tak dibayar / `leave` = ditukar ke MC/AL/UPL, lihat `leave_request_id` / `present` = ditukar ke hadir), `leave_request_id` → leave_requests (on delete set null), `source` (`admin`/`system` = siapa tanda ABSENT asal), `set_by` (NULL = sistem), `reason` (sebab perubahan terakhir, 1–500 aksara), `created_at`, `updated_by` (NULL = sistem), `updated_at`. Tiada delete (sejarah kekal). **Payroll baca `status = 'absent'` sahaja** (kolum `staff_id`, `absence_date`, `status`), dan abaikan (masuk `problems`) tarikh yang ada clock-in, cuti Approved (UPL dikira sekali sebagai UPL; MC/AL bergaji), Ahad/cuti umum, atau di luar `date_joined..date_left` |
| `attendance_absence_audit` | Log setiap insert/update `attendance_absences` (old/new status, leave_request_id, changed_by NULL = sistem, reason). Ditulis oleh trigger sahaja; admin baca |

RLS: admin select/insert/update (tiada delete); staff SELECT baris sendiri. Anon di-revoke.
Function/trigger: `attendance_absences_guard` (BEFORE UPDATE: kolum kunci tak boleh ubah, stamp `updated_*`), `attendance_absences_audit` (AFTER, tulis audit), `attendance_absence_candidates(date)` (siapa layak "Tiada rekod": staff aktif, dalam `date_joined..date_left`, bukan Ahad/cuti umum verified, tiada clock-in, tiada cuti Approved, belum ada baris ABSENT; `pending_leave` = ada cuti Pending; sama dengan `src/lib/absence.js`; tiada akses `authenticated`), `attendance_absence_notify` (helper, admin atau cron sahaja).
RPC admin (security invoker): `mark_attendance_absent(staff, date, reason)` (semak kelayakan, notifikasi Alert), `resolve_attendance_absence(id, 'MC'|'AL'|'UPL'|'present', reason)` (MC/AL/UPL = cipta `leave_requests` Approved 1 hari, reason "Ditetapkan oleh admin: tiada rekod hadir", admin_remark = sebab; notifikasi Announcement; baki AL/MC disemak frontend `checkLeaveFits`), `link_leave_to_absences(leave_request_id)` (cuti Approved meliputi tarikh ABSENT → `leave`; dipanggil frontend selepas lulus/tambah cuti).
Cron (fail `supabase/manual/attendance_auto_absent_cron.sql`, di luar migrations supaya `db push` tak aktifkannya): `attendance-auto-absent` (`0 12 * * 1-6` = 20:00 MYT Isnin–Sabtu) → `mark_unrecorded_absences(date default hari ini MYT)` (security definer, tiada akses app; langkau staff ada cuti Pending dan SEMUA tarikh dalam `payroll_public_holidays` termasuk belum verified; notifikasi Alert source `system`, created_by NULL).

**Job card**
| Table | Fungsi |
|---|---|
| `vehicles` | PK `plate_no` (dinormalkan), `car_model` (teks customer, ditimpa setiap booking/job card), `car_model_id` → `car_models` (model disahkan, diset staff dari job card sahaja), `car_model_set_by`, `car_model_set_at` |
| `car_models` | Rujukan model kereta disahkan: brand, model, variant, notes, is_active, sort_order. Unique ikut `lower(trim(...))`. Staff boleh baca & tambah; ubah/padam admin sahaja. Seed variant Proton (ProCare) |
| `vehicle_model_audit` | Log tukar `vehicles.car_model_id` (old/new, changed_by). Ditulis oleh trigger sahaja |
| `job_cards` | Job utama: plate_no, aduan, status (`Baru` → `Diagnos` → `Tunggu Parts` → `Sedang Repair` → `Siap` → `Collected`), customer, assigned_staff, `mileage_km` (odometer masa masuk, pilihan) |
| `service_schedule_items` | Jadual servis ikut mileage per `car_models`: mileage_km, months, item, sort_order, source. Tiada harga. Unique (car_model_id, mileage_km, lower(item)). Semua pengguna log masuk boleh baca/tambah/ubah/padam (tab Edit); import CSV di frontend admin sahaja |
| `service_schedule_audit` | Log tambah/ubah/padam `service_schedule_items` (old/new jsonb, changed_by). Ditulis oleh trigger sahaja; admin baca |
| `job_items` | Senarai kerja per job (is_done) |
| `job_parts` | Parts per job (name, qty) |
| `job_photos` | Gambar job (bucket `job-photos`) |
| `job_status_history` | Sejarah tukar status |
| `job_card_audit_log` | Audit semua perubahan job card |

Function/trigger: `normalize_plate_no`, `normalise_vehicle_plate`, `normalise_job_card_plate`, `record_job_card_audit`, `record_job_status_change`, `prevent_staff_job_card_edit`, `vehicles_car_model_stamp` (BEFORE, set `car_model_set_by/at`), `vehicles_car_model_audit` (AFTER, tulis `vehicle_model_audit`), `service_schedule_items_audit` (AFTER, tulis `service_schedule_audit`), RPC `find_or_create_car_model(brand, model, variant)`
Storage bucket: `job-photos` (private)

**Appointment & integrasi**
| Table | Fungsi |
|---|---|
| `appointments` | Temujanji customer; source `manual`/`telegram`; sync Google Calendar |
| `telegram_appointment_staging` | Staging mesej Telegram sebelum jadi appointment |
| `google_calendar_connections` | Sambungan Google Calendar (refresh token encrypted) |
| `google_calendar_oauth_states` | State OAuth sementara |

Function: `move_appointment_to_job_card`, `touch_appointment_updated_at`, `touch_google_calendar_connection_updated_at`
Edge functions: `telegram-appointment-webhook` (bot ZordaqJB Notification), `telegram-screenshot-agent` (bot zordaq scan — kod ditarik dari live versi 10 pada 16 Dis 2026, indent dinormalkan termasuk ruang depan dalam SYSTEM_PROMPT, jadi deploy dari repo akan ganti versi 10 ke `supabase/functions/telegram-screenshot-agent/`; screenshot appointment → template `/appointment` guna Claude Haiku, hanya chat `SCAN_CHAT_ID`; secrets `SCAN_BOT_TOKEN`, `SCAN_WEBHOOK_SECRET`, `SCAN_CHAT_ID`, `ANTHROPIC_API_KEY`, pilihan `ANTHROPIC_MODEL`, `AUTO_SUBMIT`, `MAIN_WEBHOOK_URL`), `notify-telegram-ready`, `google-calendar-appointments`, `diag-agent` (bot zordaq diag, Fasa 1), `workshop-mcp` (MCP server untuk Claude/ChatGPT; Streamable HTTP stateless; auth Supabase OAuth 2.1 Server + dynamic client registration; semua query guna token staff, tiada service role; 12 tool: baca job card/kenderaan/appointment/attendance/cuti, tulis status job, appointment baru + sync Google Calendar, mohon cuti MC/AL, clock in/out `source='ai'`; guna salinan `supabase/functions/_shared/leave.js` & `date.js`; tiada secret baru, pilihan `MCP_PUBLIC_URL`; panduan `docs/MCP_SETUP.md`), `pitstop-sync-bot` (bot Zordaq_pitstop_bot, `verify_jwt = false`, sahkan header `X-Telegram-Bot-Api-Secret-Token`; hanya chat `PITSTOP_CHAT_ID`; `/sync [tarikh] [- tarikh]` → GitHub `workflow_dispatch` `sync.yml` di `qaixer/pitstop-sync`, `/help`; tiada akses database; secrets `PITSTOP_BOT_TOKEN`, `PITSTOP_WEBHOOK_SECRET`, `PITSTOP_CHAT_ID`, `PITSTOP_GITHUB_TOKEN` (fine-grained, Actions read/write, ada tarikh luput), pilihan `PITSTOP_GITHUB_REPO`)
`verify_jwt = false` untuk `google-calendar-appointments`, `telegram-appointment-webhook`, `telegram-screenshot-agent`, `diag-agent` & `workshop-mcp` (`supabase/config.toml`).

**Diagnostik AI** (prefix `diag_`, modul baru; hanya baca `job_cards`, `vehicles`, `car_models`, `profiles`, `job_items`, `job_parts`)
| Table | Fungsi |
|---|---|
| `diag_cases` | Satu kes diagnostik: `job_card_id` (wajib, FK job_cards), plate_no (salinan dari job card; carian sejarah join melalui job_card_id), car_model_id/car_desc, engine_variant, mileage_km, dtcs text[], symptoms, conditions, status `buka`/`menunggu_ujian`/`menunggu_semakan`/`selesai`/`batal`, channel `telegram`/`app`, message_count |
| `diag_steps` | Langkah ujian yang agent cadang (test, purpose, expected, reference_id), status `dicadang`/`dibuat`/`dilangkau` |
| `diag_test_results` | Keputusan ujian staff (value, unit, flag `normal`/`tak_normal`/`tak_pasti`) |
| `diag_hypotheses` | Senarai punca, level `disahkan`/`mungkin`/`boleh_jadi`, evidence, step_ids |
| `diag_confirmed_causes` | Punca sebenar satu kes (unique case_id), closed_by, verified_by (Paan), comeback |
| `diag_reference_data` | Spec dari manual (category `pinout`/`voltan`/`rintangan`/`torque`/`dtc`/`tsb`/`prosedur`, source wajib). Aktif kepada agent hanya bila verified_by ada |
| `diag_telegram_users` | telegram_user_id → profiles (unique) |
| `diag_messages` | Log mesej + model, tokens_in/out, cost_usd |
| `diag_telegram_updates` | update_id Telegram yang sudah diproses (elak proses berulang) |
| `diag_telegram_sessions` | Kes aktif setiap akaun Telegram (`active_case_id`) + kunci `busy_until` (satu mesej diproses pada satu masa) |
| `diag_feedback` | Butang "cadangan salah": case_id, message_id (diag_messages), reported_by, note, status `baru`/`disemak` |

View: `diag_reference_verified` (security_invoker; verified_by not null & is_active). Function/trigger: `diag_cases_sync_job_card` (plate sentiasa disalin dari job card, tolak job card `Collected`), `diag_cases_status_guard` (`closed_at` automatik, `selesai` wajib punca disahkan), `diag_reference_unverify_on_edit` (edit isi baris = belum disahkan semula), `diag_test_results_check_step` (langkah mesti dari kes sama), `diag_cases_normalise_dtcs` (huruf besar, buang pendua), `diag_messages_bump_case_count` (naikkan `diag_cases.message_count` setiap mesej role `user`). RPC (migration `20261211150000_diag_reference_rpc.sql`, sudah di live 11 Dis, versi live `20261211143801`): `diag_reference_save(id, expected, new)` & `diag_reference_verify(id, expected)` = compare-and-set atomik (update hanya jika isi masih sama dengan yang admin nampak, jika tidak ralat `DIAG_REFERENCE_CHANGED`), helper `diag_reference_content_matches`; security invoker + semak `is_admin()`; verify set `verified_by = auth.uid()`. Extension: `pg_trgm` (schema `extensions`). RLS: admin penuh sahaja; edge function `diag-agent` (fasa 1) guna service role.

Fasa 1 (migration `20261211170000_diag_agent_phase1.sql`): trigger `diag_confirmed_causes_guard` (kes `selesai`: punca tak boleh diubah/dinyahsah/dipadam, hanya `comeback`; ubah isi punca = pengesahan dikosongkan), `diag_feedback_check_message`. RPC **service_role sahaja** (anon/authenticated tiada akses): `diag_search_reference(car_model_id, engine_variant, query, category, limit)` (view verified sahaja; padan car_model sama ATAU keluarga model sama — buang tahun di depan — dengan saiz enjin sama, contoh X70 AWD dapat data X70 2WD; kod DTC mesti tepat), `diag_search_past_cases(car_model_id, plate, dtcs, symptoms, exclude, limit)` (kes `selesai` dengan punca disahkan; plat ikut job card, DTC bertindih, FTS + trigram), `diag_case_close` (punca + `menunggu_semakan`), `diag_case_verify` & `diag_case_reopen` (admin sahaja, atomik), `diag_month_cost_usd()` (waktu Malaysia), `diag_session_claim`, helper `diag_model_family`, `diag_engine_cc`. `closed_at` = masa manusia tutup kes (termasuk `menunggu_semakan`); masa Paan sahkan = `diag_confirmed_causes.verified_at`.

Edge function `diag-agent` (`supabase/functions/diag-agent/`, `verify_jwt = false`, sahkan header `X-Telegram-Bot-Api-Secret-Token`): bot "zordaq diag". Arahan `/kes PLAT`, `/tutup`, `/batal`, `/salah`, `/senarai`, admin `/sahkan`, `/bukasemula`, `/kos`. Claude Sonnet 5.5 + tools (`get_vehicle`, `update_case_info`, `search_reference`, `search_past_cases`, `save_steps`, `record_results`, `save_hypotheses`), Haiku 5.5 untuk ringkasan tutup kes. Konteks kes turut baca (read-only) `job_cards.notes` (Mechanic notes), `job_items` dan `job_parts` (PR 18, deploy 12 Dis). Secrets: `DIAG_TELEGRAM_BOT_TOKEN`, `DIAG_TELEGRAM_WEBHOOK_SECRET`, `DIAG_ANTHROPIC_API_KEY` (pilihan: `DIAG_MONTHLY_BUDGET_USD`=12, `DIAG_MAX_USER_MESSAGES`=20, `DIAG_MODEL`, `DIAG_SUMMARY_MODEL`).

**Web UI diagnostik, fasa A1** (migration `20261223090000_diag_web_requests.sql` versi live `20261223012643`, dan edge function `diag-web` versi 1, **di live sejak 23 Dis 2026**): table `diag_web_requests` = satu baris bagi setiap permintaan web yang mengunci kes (`kind` `analisis`/`terang`/`tutup`/`batal`, serta rekod tanpa kunci `enjin` = enjin disahkan orang dan `bacaan` = bacaan diisi atau dibetulkan tanpa AI, `lapuk` = masa rujukan ditarik balik atau model/enjin ditukar, `status` `diproses`/`siap`/`gagal`, `profile_id` penghantar, id dijana browser untuk elak proses berganda; index unik satu permintaan aktif setiap kes). RLS: admin baca sahaja, tulis melalui service_role. RPC **service_role sahaja**: `diag_web_request_claim`, `diag_web_request_finish`, `diag_web_save_result`, `diag_web_edit_result` (keputusan ujian dari borang tanpa AI, atomik), `diag_web_case_update` (maklumat kes; tukar model atau saiz enjin membuang rujukan lama pada langkah), `diag_web_case_busy`, `diag_web_stale_steps`, `diag_web_mark_outdated`, `diag_web_drop_stale_steps` (buang nilai jangkaan langkah bila rujukan ditarik balik, disahkan semula, atau bukan untuk model/enjin kes; dipanggil setiap kali kunci diambil). Edge function `diag-web` (`verify_jwt = true`, fasa A admin sahaja, tolak token OAuth yang ada `client_id`): POST `{ action, ... }`, tindakan `list_cases`, `get_case`, `get_request`, `usage`, `open_case`, `update_case`, `save_result`, `edit_result`, `skip_step`, `feedback`, `verify_case`, `reopen_case`, `cancel_case`, `analyse` (Sonnet), `explain_step` (Haiku), `close_case`. Import `../diag-agent/agent.ts` (pilihan tambahan sahaja; penerangan langkah disimpan dalam `diag_messages` dengan `case_id` NULL dan dipaut melalui `diag_web_requests.reply_message_id`), jadi ubah `agent.ts` memberi kesan pada kedua-dua function. Secret dan bajet sama dengan `diag-agent`. `profiles` dibaca sahaja; tiada kesan payroll.

### 🟠 PAYROLL — milik repo `zordaq-payroll` (semua bermula `payroll_`)
| Table | Fungsi |
|---|---|
| `payroll_company` | Satu baris: info syarikat + waktu kerja (`work_start`, `work_end`, `break_minutes`) + penandatangan lalai surat HR (`signatory_name`, `signatory_title`, nullable; HR Fasa 3) |
| `payroll_employees` | Data gaji per staff (PK `staff_id` → profiles): gaji pokok, elaun, EPF/SOCSO/EIS, cukai, bank, `layak_ot` |
| `payroll_employee_audit` | Audit perubahan data pekerja |
| `payroll_public_holidays` | Senarai cuti umum |
| `payroll_runs` | Satu run sebulan (`period` = hari 1 bulan), `draft`/`finalised`, `meal_cost` |
| `payroll_items` | Slip gaji per staff per run: inputs, `attendance_summary`, result, gross/net, caruman majikan, `meal_benefit` |
| `payroll_meal_ledger` | Rekod duit makan akaun GXBank (masuk/keluar). `source` `gmail` (unik ikut `source_ref` = Gmail message id) atau `manual`; `excluded` = tidak dikira dalam jumlah. Info sahaja: jumlah keluar bulan OT dicadang sebagai `payroll_runs.meal_cost` |
| `payroll_hr_contracts` | Kontrak pekerja (HR): `contract_type` `permanent`/`fixed_term`/`intern`, start/end_date (wajib untuk fixed_term & intern), `fixed_term_reason` (wajib fixed_term), `probation_end`/`probation_confirmed_on` (permanent sahaja), `monthly_pay` & `notice_days` (rekod sahaja, payroll tetap guna `payroll_employees`), `previous_contract_id` (rantaian sambungan, satu sambungan per kontrak), status `active`/`renewed`/`ended`/`terminated` + `ended_on`, keputusan sambung `renew`/`not_renew`/`convert_permanent` + sebab (dikunci selepas direkod, `decided_by/at` diset trigger). Trigger tolak dua kontrak staff sama yang bertindih tarikh |
| `payroll_hr_filings` | Rekod hantar LHDN: `form` `CP22` (pekerja baru) / `CP22A` (pekerja berhenti), `filed_on`, `reference` MyTax |
| `payroll_hr_cases` | Kes tatatertib (HR Fasa 2): `case_type` `minor`/`gross`/`performance`/`awol`, `title`, `allegation`, `incident_date`, status `open`/`closed`, `outcome` (no_action, dropped, counselling, verbal_warning, warning_1/2, final_warning, demotion, suspension_unpaid, dismissal, terminated_with_notice, terminated_s15_2) + `outcome_date`/`outcome_reason`, `monitoring_until` (amaran sahaja). Kes `closed` dikunci. Tutup dengan dismissal/demotion/suspension_unpaid perlu show cause + dapatan DI proven; `terminated_s15_2` (awol) perlu contact_attempt + show cause; `terminated_with_notice` (performance) perlu pip_review; `dropped` selepas gantung siasatan < 100% perlu `wages_restored` (s14(2)) |
| `payroll_hr_case_events` | Garis masa kes, **append-only** (tiada edit/padam; silap = `voided_at` + `void_reason`, sekali sahaja). `event_type` note/investigation/counselling/verbal_warning/warning_letter (`warning_level`)/show_cause_issued (`due_date` = tarikh jawapan)/show_cause_reply/suspension (`suspension_kind` inquiry ≥ 50% / punishment 0%, `suspension_start/end`, `pay_percent`; ≤ 14 hari sejenis per kes)/di_notice (`due_date` = tarikh DI)/di_hearing (`di_panel`)/di_finding (`di_result`)/contact_attempt/pip_start/pip_review/wages_restored. `staff_id` disalin dari kes. Tak boleh tambah ke kes `closed` |
| `payroll_hr_documents` | Dokumen staff dalam bucket `payroll-hr-documents`: `category`, `title`, `document_date`, `storage_path` = `<staff_id>/<uuid>-<nama>` (unik), `file_name`, `mime_type` (PDF/JPG/PNG/WEBP), `size_bytes` ≤ 10 MB, `case_id` pilihan (sekali dilampir, kekal). **Tiada padam dari app**: `archived_at/by` (arkib/pulih); dokumen kes tak boleh diarkib. Padam kekal hanya dari Supabase (tiada `auth.uid()`) |
| `payroll_hr_letters` | Surat HR (Fasa 3): sumber tepat satu — `case_id` (+ `event_id` langkah sumber) untuk surat tatatertib, atau `contract_id` untuk surat kontrak, `letter_type` show_cause/warning/di_notice/decision/termination (kes) atau offer/renewal/contract_end/confirmation/intern_agreement (kontrak), `language` ms/en, `ref_no` `HR/<tahun>/<nnn>` (diberi trigger, ganti `{{REF}}` dalam body), `letter_date`, `subject`, `body` (teks penuh seperti dicetak), `fields` jsonb, `signatory_name/title`. **Append-only** (void sekali dengan sebab, tiada padam). Trigger tolak surat yang tak disokong rekod: show cause/notis DI mesti dari langkah itu; amaran dari langkah `warning_letter` atau kes ditutup dengan amaran; keputusan hanya kes ditutup (bukan penamatan) yang ada dapatan DI; penamatan hanya kes ditutup sebagai dismissal/terminated_with_notice/terminated_s15_2; offer hanya kontrak tetap/tempoh tetap pertama rantaian atau selepas intern/tukar ke tetap; renewal hanya tempoh tetap disambung dari tempoh tetap; contract_end hanya keputusan not_renew; confirmation hanya bila `probation_confirmed_on` ada; intern_agreement hanya kontrak intern |
| `payroll_hr_job_templates` | Templat jawatan untuk offer letter (HR Fasa 3): `title_ms` (unik) / `title_en`, `duties_ms` / `duties_en` (satu tugas sebaris, ≤ 3000), `active`, `sort_order`, `created_*`/`updated_*`. Admin sahaja (`is_admin()`), anon revoked. Tiada staff_id. Migration `20261218140000_payroll_hr_job_templates.sql` (live versi `20261217180844`) |
| `payroll_hr_audit` | Audit setiap insert/update/delete `payroll_hr_contracts`, `payroll_hr_filings`, `payroll_hr_cases`, `payroll_hr_case_events`, `payroll_hr_documents`, `payroll_hr_letters`, `payroll_hr_job_templates` (staff_id kosong) (table_name, row_id, staff_id, old/new jsonb, changed_by). Ditulis trigger sahaja; admin baca (tab HR → Audit log) |

Function/trigger: `payroll_employees_touch`, `payroll_lock_finalised_run` (run `finalised` dikunci)
HR: `payroll_hr_job_templates_touch` (BEFORE: stamp `created_*`/`updated_*`), `payroll_hr_audit_row_global` (AFTER, audit table tanpa staff_id), `payroll_hr_contracts_guard` (BEFORE: stamp `updated_*`, kunci staff/rantaian & keputusan, tolak tarikh bertindih), `payroll_hr_audit_row` (AFTER, tulis `payroll_hr_audit`), RPC `payroll_hr_renew_contract(...)` (security invoker + `is_admin()`; kontrak lama → `renewed` + keputusan, kontrak baru mula sehari selepas tamat = tiada sela, `date_joined` tak disentuh), `payroll_hr_cases_guard` (BEFORE: stamp, kunci kes closed, semak langkah proses wajar semasa tutup), `payroll_hr_case_events_guard` (BEFORE: append-only, void sekali, salin staff_id, had 14 hari gantung), `payroll_hr_documents_guard` (BEFORE: path ikut folder staff, kunci fail, arkib, tiada padam), `payroll_hr_letters_guard` (BEFORE: salin staff_id dari kes/kontrak, surat mesti disokong rekod kes atau kontrak, no. rujukan per tahun dengan advisory lock, append-only/void sekali; Fasa 3)
Storage bucket payroll: `payroll-hr-documents` (private, 10 MB, PDF/JPG/PNG/WEBP). Polisi `storage.objects`: baca & upload `is_admin()` sahaja; tiada update (fail tak boleh ditimpa); padam hanya fail yang tiada rekod `payroll_hr_documents` (cuci selepas simpan gagal). Fail dibuka dengan signed URL 60 saat

Edge function payroll: `payroll-gxbank-ingest` (`supabase/functions/payroll-gxbank-ingest/`, deploy `--no-verify-jwt`; sahkan header `x-ingest-secret` = secret `GXBANK_INGEST_SECRET`; guna service role untuk insert `payroll_meal_ledger`, abaikan pendua). Dipanggil oleh Google Apps Script dalam Gmail (`docs/gxbank-apps-script.gs`, sekali sehari sekitar 10 malam waktu Malaysia; email yang berjaya disimpan dipindah ke Trash Gmail). Tiada kesan workshop.

## 3. Aliran data antara module

```
WORKSHOP                              PAYROLL
attendance      ──(payroll baca)──►  payroll_items.attendance_summary
attendance_absences ─(payroll baca, status='absent')─► potongan s18A (`summarizeAbsences`, `payroll_items.attendance_summary.absence`)
                    └─(bulan variabel ±14 hari)──► flag s60D(2) (`detectHolidayPayForfeits`, `payroll_items.attendance_summary.holiday_forfeit`)
payroll_hr_case_events (suspension, wages_restored) ──► potongan gantung s14 (`summarizeSuspensions`) + bayar balik s14(2) (`pendingWageRestorations`)  [dalam repo payroll sahaja]
leave_requests  ──(payroll baca)──►  potongan / UPL (semua jenis Approved dibaca untuk semak ABSENT bertindih)
leave_balances  ──(payroll baca)──►  baki cuti
profiles  ◄──────────── kedua-dua ────────────►  payroll_employees.staff_id

payroll_employees.date_joined/date_left ◄──(workshop baca & TULIS, page Staff)
payroll_public_holidays (verified)      ──(workshop baca)──► kira hari AL/MC
payroll_company.work_end                ──(workshop baca)──► senarai "Tiada rekod" (Attendance)
```

**Peraturan:**
- Payroll hanya **membaca** table workshop; tidak menulis ke table workshop.
- Workshop **tidak** ubah struktur table `payroll_*`. Pengecualian yang wujud sekarang:
  - Frontend (`src/App.jsx`, admin) upsert `payroll_employees` (`staff_id`, `date_joined`, `date_left`).
  - Frontend & fungsi cuti baca `payroll_employees` dan `payroll_public_holidays` (`holiday_date`, `verified`, `name` — nama cuti umum dipapar dalam kalendar cuti Staff detail).
  - Fungsi ABSENT (`attendance_absence_candidates`, `mark_attendance_absent`, `mark_unrecorded_absences`) baca `payroll_employees.date_joined/date_left` dan `payroll_public_holidays` (`holiday_date`, `verified`).
  - Page Attendance (admin, `AbsencePanel.jsx`) baca `payroll_company.work_end` (waktu senarai "Tiada rekod" dibuka; fallback 18:00).
  - Migration `20261201080000_public_holidays_staff_read.sql` (repo workshop) tambah policy SELECT authenticated pada `payroll_public_holidays`.
- Maknanya kebergantungan **dua hala**: rename/padam kolum di atas dalam repo payroll akan rosakkan kiraan cuti workshop.

## 4. Peraturan perubahan

1. Ubah table milik module sendiri → OK dalam repo module tu.
2. Ubah table **SHARED** (`profiles`, function `is_admin`, dll) → semak kesan pada kedua-dua app dulu, beritahu Paan.
3. Ubah kolum table workshop yang **dibaca oleh payroll** (attendance, leave_*, attendance_absences) → semak kod payroll juga sebelum ubah/rename/padam kolum.
3a. Ubah kolum `payroll_employees.date_joined/date_left`, `payroll_public_holidays` atau `payroll_company.work_end` dalam repo payroll → semak kod workshop (`src/App.jsx`, `src/lib/leave.js`, `src/components/AbsencePanel.jsx`, fungsi cuti & ABSENT) dulu.
4. Table baru: ikut prefix — payroll guna `payroll_`; workshop ikut nama domain (`job_`, `leave_`, `attendance_`, `appointment`).
5. Semua table wajib RLS enabled.
6. Jangan sesekali tukar sistem kepada 2 database berasingan tanpa perbincangan.

## 5. Peta frontend workshop (repo `zordaq-jb`)

| Fail | Isi |
|---|---|
| `src/App.jsx` (~1,200 baris) | Hampir semua skrin: `AuthScreen`, `InviteSetupScreen`, `Sidebar`/`Header`, `StaffDashboard` + `ClockCard` (clock-in GPS), `LeavePage` (staff), `AdminOverview`, `PeoplePage` (staff, baki cuti, date_joined/left), `AttendancePage` (override + audit), `LeaveAdminPage` (+ `AdminLeaveForm`, `AdminUplHistory`, `ApprovedLeaveCalendar`), `AccountPage`, `SettingsPage` (+ `GoogleCalendarCard`) |
| `src/components/JobCardsPage.jsx` | Job card |
| `src/components/AppointmentsPage.jsx` | Appointment |
| `src/lib/leave.js` | Logik baki cuti (AL/MC/UPL, cuti umum, Ahad) — ada test |
| `src/components/StaffDetailPanel.jsx` | Panel "Staff detail" (klik nama di page Staff, admin): maklumat staf, baki AL/MC/UPL ikut tahun, senarai cuti Approved, kalendar bulanan (MC merah, AL hijau, UPL oren, Pending garis putus-putus, Ahad/cuti umum dilorek, ✓ hari clock-in) + summary bulan (hari bekerja, cuti ikut jenis, hari kerja tolak cuti, hadir, tiada clock-in tanpa cuti). Baca `attendance` (clock-in) terus ikut bulan. Export `StaffLeaveCalendar` = kalendar + summary yang sama untuk tab **Calendar** di page My Leave (staf lihat diri sendiri; tarikh masuk/keluar dari RPC `my_employment_dates()`). Baca sahaja |
| `src/components/LeaveEditDialog.jsx` | Dialog admin "Edit approved leave" (jenis, tarikh, remark, sijil MC, sebab wajib) → RPC `admin_update_leave`. Butang Edit di panel Staff detail, Decision history dan UPL records |
| `src/lib/leaveCalendar.js` | Grid kalendar bulan (Isnin–Ahad), peta cuti ikut tarikh, senarai/jumlah cuti Approved setahun, tempoh berkhidmat, summary bulan (`monthSummary`) — ada test |
| `src/lib/jobCards.js` | Helper job card — ada test |
| `src/lib/carModels.js` | Label model disahkan, kumpulan dropdown, amaran model customer berbeza — ada test |
| `src/components/CarModelsPage.jsx` | Menu "Car Model" (admin sahaja): tambah, edit, nyahaktif, padam `car_models` |
| `src/lib/serviceSchedule.js` | Parse CSV jadual servis, padan model, checkpoint terdekat ikut mileage (lebih 200k = kitaran diulang, ditanda anggaran) — ada test |
| `src/components/ServiceSuggestions.jsx` | Kad "Suggested service" dalam job card (editor + detail), butang tambah ke work items |
| `src/components/ServiceSchedulePage.jsx` | Menu "Service Schedule": admin = tab Edit + Import CSV, staff = Edit sahaja |
| `src/components/ServiceScheduleEditor.jsx` | Tab Edit gaya ProCare: Brand → Model → Variant → Mileage, tambah/edit/susun/padam item, tambah/padam mileage |
| `src/components/DiagReferencePage.jsx` | Menu "Diagnostic Reference" (admin sahaja): senarai + tapis (model, kategori, status), tambah, edit (RPC `diag_reference_save`), import CSV (masuk belum disahkan), Verify (RPC `diag_reference_verify`, berasingan dari edit), Deactivate/Reactivate (reactivate kosongkan pengesahan) `diag_reference_data` |
| `src/lib/diagReference.js` | Payload, status, tapisan, parse CSV data rujukan (padan car_models, kesan pendua) — ada test |
| `src/components/diag/*` | Skrin Web UI diagnostik (fasa A2, admin sahaja): butang "AI diagnosis" dalam detail job card → senarai kes, chat, maklumat kes, langkah ujian + borang bacaan, punca, tutup/batal/sahkan/buka semula. Semua baca/tulis melalui edge function `diag-web`, tiada akses table terus. Draf disimpan dalam localStorage |
| `src/lib/diagApi.js`, `src/lib/diagWeb.js` | Panggilan `diag-web` dan fungsi tulen skrin diagnostik (patch maklumat kes, id permintaan) — `diagWeb.js` ada test |
| `src/components/OAuthConsentPage.jsx` + `src/lib/oauthConsent.js` | Halaman consent `/oauth/consent` (Allow/Deny connector Claude/ChatGPT, guna `supabase.auth.oauth.*`). Staff login dulu, URL kekal — ada test |
| `src/components/CarModelPicker.jsx`, `ConfirmDialog.jsx` | Dropdown "Model kereta (disahkan)" + tambah model baru; dialog pengesahan dalam app |
| `src/lib/geo.js`, `date.js`, `csv.js` | Jarak GPS, tarikh MYT, eksport CSV |
| `src/components/Notifications.jsx` | Kad "Notifications" (Today staff; Overview admin bila ada), ikon 🔔 di header (kiraan belum Faham), page Inbox (legend warna, content sahaja, butang Faham) |
| `src/components/NotificationsAdmin.jsx` | Settings > tab Notifications (admin): cipta notifikasi, senarai dihantar + status setiap penerima, padam untuk seorang / semua (ConfirmDialog) |
| `src/components/AbsencePanel.jsx` | Page Attendance (Weekly, admin): "Tiada rekod hari ini" (selepas `work_end`; butang MC/AL/UPL/ABSENT; cuti Pending = "Cuti menunggu kelulusan"), senarai ABSENT aktif (tukar ke MC/AL/UPL/Present dengan sebab), amaran "Rujuk aliran AWOL (s15(2))" |
| `src/lib/absence.js` | Siapa layak masuk senarai tiada rekod, rentetan ABSENT hari kerja (AWOL), waktu tamat kerja — ada test |
| `src/lib/notifications.js` | Mode & warna, status penerima, pecah aktif/Inbox, validasi draf, pilih penerima — ada test |
| `src/lib/supabase.js` | Client Supabase (mod demo jika env kosong) |
| `src/lib/googleCalendar.js` | Panggil edge function `google-calendar-appointments` |
| `supabase/migrations/` | Sejarah schema (001–015, kemudian format timestamp) |
| `supabase/functions/` | `invite-staff`, `admin-update-password`, `notify-telegram-ready`, `telegram-appointment-webhook`, `telegram-screenshot-agent`, `google-calendar-appointments`, `diag-agent` (test: `deno test supabase/functions/diag-agent/`), `workshop-mcp` (test: `node --test supabase/functions/workshop-mcp/`), `_shared/` (salinan `src/lib/leave.js` & `date.js`, disemak oleh `src/lib/sharedCopies.test.js`) |
| `public/` | PWA: `manifest.webmanifest`, `sw.js`, logo |

Build `pnpm build` · Test `node --test src/lib/*.test.js` · Nota sejarah keputusan: `SOFTWARE.md` · Setup & secret: `README.md`.
