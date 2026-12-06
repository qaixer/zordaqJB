# SYSTEM MAP — Sistem Zordaq Motorsports JB

> Peta induk sistem. Letak fail yang SAMA dalam kedua-dua repo (workshop & payroll).
> Bila ada table / function / edge function baru, kemas kini fail ini dalam KEDUA-DUA repo.
> Disemak terus dari Supabase & Vercel pada 6 Dis 2026.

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
| `attendance` | Rekod clock in/out (type `in`/`out`), GPS lat/lng, distance_m, edited_by_admin |
| `attendance_audit_log` | Log setiap edit attendance oleh admin (wajib ada reason) |
| `settings` | Satu baris (id=1): lokasi GPS bengkel (`workshop_lat`, `workshop_lng`) & `radius_m` untuk clock-in |

**Leave**
| Table | Fungsi |
|---|---|
| `leave_balances` | Had cuti setahun per staff per jenis (`MC`/`AL`/`UPL`), `limit_days`, `opening_used` |
| `leave_requests` | Permohonan cuti, status `Pending`/`Approved`/`Rejected`, lampiran |

Function/trigger: `prevent_duplicate_attendance`, `prevent_overlapping_leave_requests`, `ensure_leave_balances`, `leave_entitlements`, `leave_minimums`, `statutory_leave_min`, `enforce_statutory_leave_min`, `touch_settings_updated_at`
Cron: `leave-balances-new-year` (31 Dis, 16:05 UTC = 1 Jan 00:05 MYT)
Storage bucket: `leave-attachments` (private)

**Job card**
| Table | Fungsi |
|---|---|
| `vehicles` | PK `plate_no` (dinormalkan), car_model |
| `job_cards` | Job utama: plate_no, aduan, status (`Baru` → `Diagnos` → `Tunggu Parts` → `Sedang Repair` → `Siap` → `Collected`), customer, assigned_staff |
| `job_items` | Senarai kerja per job (is_done) |
| `job_parts` | Parts per job (name, qty) |
| `job_photos` | Gambar job (bucket `job-photos`) |
| `job_status_history` | Sejarah tukar status |
| `job_card_audit_log` | Audit semua perubahan job card |

Function/trigger: `normalize_plate_no`, `normalise_vehicle_plate`, `normalise_job_card_plate`, `record_job_card_audit`, `record_job_status_change`, `prevent_staff_job_card_edit`
Storage bucket: `job-photos` (private)

**Appointment & integrasi**
| Table | Fungsi |
|---|---|
| `appointments` | Temujanji customer; source `manual`/`telegram`; sync Google Calendar |
| `telegram_appointment_staging` | Staging mesej Telegram sebelum jadi appointment |
| `google_calendar_connections` | Sambungan Google Calendar (refresh token encrypted) |
| `google_calendar_oauth_states` | State OAuth sementara |

Function: `move_appointment_to_job_card`, `touch_appointment_updated_at`, `touch_google_calendar_connection_updated_at`
Edge functions: `telegram-appointment-webhook` (bot ZordaqJB Notification), `telegram-screenshot-agent` (bot zordaq scan), `notify-telegram-ready`, `google-calendar-appointments`

### 🟠 PAYROLL — milik repo `zordaq-payroll` (semua bermula `payroll_`)
| Table | Fungsi |
|---|---|
| `payroll_company` | Satu baris: info syarikat + waktu kerja (`work_start`, `work_end`, `break_minutes`) |
| `payroll_employees` | Data gaji per staff (PK `staff_id` → profiles): gaji pokok, elaun, EPF/SOCSO/EIS, cukai, bank, `layak_ot` |
| `payroll_employee_audit` | Audit perubahan data pekerja |
| `payroll_public_holidays` | Senarai cuti umum |
| `payroll_runs` | Satu run sebulan (`period` = hari 1 bulan), `draft`/`finalised`, `meal_cost` |
| `payroll_items` | Slip gaji per staff per run: inputs, `attendance_summary`, result, gross/net, caruman majikan, `meal_benefit` |

Function/trigger: `payroll_employees_touch`, `payroll_lock_finalised_run` (run `finalised` dikunci)

## 3. Aliran data antara module

```
WORKSHOP                         PAYROLL
attendance      ──(baca)──►  payroll_items.attendance_summary
leave_requests  ──(baca)──►  potongan / UPL
leave_balances  ──(baca)──►  baki cuti
profiles  ◄──────── kedua-dua ────────►  payroll_employees.staff_id
```

**Peraturan:** Payroll hanya **MEMBACA** data workshop. Payroll tidak menulis ke table workshop, dan workshop tidak menyentuh table `payroll_*`.

## 4. Peraturan perubahan

1. Ubah table milik module sendiri → OK dalam repo module tu.
2. Ubah table **SHARED** (`profiles`, function `is_admin`, dll) → semak kesan pada kedua-dua app dulu, beritahu Paan.
3. Ubah kolum table workshop yang **dibaca oleh payroll** (attendance, leave_*) → semak kod payroll juga sebelum ubah/rename/padam kolum.
4. Table baru: ikut prefix — payroll guna `payroll_`; workshop ikut nama domain (`job_`, `leave_`, `attendance_`, `appointment`).
5. Semua table wajib RLS enabled.
6. Jangan sesekali tukar sistem kepada 2 database berasingan tanpa perbincangan.
