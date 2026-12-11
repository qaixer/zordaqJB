import { useEffect, useMemo, useState } from 'react'
import { BadgeCheck, BookOpen, Download, EyeOff, FileUp, Pencil, Plus, RefreshCw, RotateCcw, Search, X } from 'lucide-react'
import ConfirmDialog from './ConfirmDialog'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { carModelFullName, groupCarModels } from '../lib/carModels'
import { downloadCsv } from '../lib/csv'
import { formatDate, formatTime } from '../lib/date'
import {
  CONTENT_FIELDS, REFERENCE_CATEGORIES, STATUS_LABELS, buildReferencePayload, contentChanged, filterReferences, formChanged,
  parseReferenceCsv, referenceCsvTemplate, referenceStatus, validateReferencePayload,
} from '../lib/diagReference'

// Halaman admin sahaja: data rujukan diagnostik (table diag_reference_data).
// Agent diag-agent hanya baca baris yang disahkan (view diag_reference_verified).
// PENTING: "Sahkan" ialah update berasingan yang hanya set verified_by/verified_at.
// Jangan gabung dengan edit isi: trigger diag_reference_unverify_on_edit akan kosongkan
// pengesahan setiap kali isi baris berubah.

const TABLE = 'diag_reference_data'
const COLUMNS = 'id, car_model_id, engine_variant, category, item, value, unit, condition, source, created_by, verified_by, verified_at, is_active, created_at'

const inputClass = 'min-h-11 w-full min-w-0 max-w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20'
const textareaClass = 'w-full resize-y rounded-2xl border border-white/10 bg-ink/60 p-3.5 text-sm text-white outline-none placeholder:text-slate-500 focus:border-electric/70'

function Button({ children, variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-electric text-ink hover:bg-white',
    secondary: 'border border-white/10 bg-white/5 text-white hover:bg-white/10',
  }
  return <button className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold transition focus:outline-none focus:ring-2 focus:ring-electric/70 disabled:cursor-not-allowed disabled:opacity-50 ${styles[variant]} ${className}`} {...props}>{children}</button>
}

function Card({ children, className = '' }) {
  return <section className={`w-full min-w-0 max-w-full overflow-hidden rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow backdrop-blur sm:p-5 ${className}`}>{children}</section>
}

function Field({ label, hint, children }) {
  return <label className="grid gap-2 text-sm font-medium text-slate-200"><span>{label}</span>{children}{hint && <span className="text-xs font-normal text-slate-500">{hint}</span>}</label>
}

function StatusBadge({ row }) {
  const status = referenceStatus(row)
  const tone = { verified: 'bg-lime/15 text-lime', unverified: 'bg-ember/15 text-ember', inactive: 'bg-white/10 text-slate-300' }[status]
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${tone}`}>{STATUS_LABELS[status]}</span>
}

function ModelOptions({ carModels, keepId }) {
  return groupCarModels(carModels, '', keepId).map((brand) => <optgroup key={brand.brand} label={brand.brand}>
    {brand.models.flatMap((model) => model.items).map((item) => <option key={item.id} value={item.id}>{carModelFullName(item)}{item.is_active === false || item._inactive ? ' (tidak aktif)' : ''}</option>)}
  </optgroup>)
}

// Tapis update ikut isi yang admin nampak (optimistic check). Teks panjang tidak dimasukkan
// dalam URL (had panjang URL gateway); untuk baris begitu, baris dibaca semula dan dibanding
// penuh sejurus sebelum update (lihat checkUnchanged). Semakan atomik penuh perlukan RPC.
const URL_FILTER_MAX = 200
function matchContent(query, row) {
  for (const field of CONTENT_FIELDS) {
    if (row[field] == null) query = query.is(field, null)
    else if (String(row[field]).length <= URL_FILTER_MAX) query = query.eq(field, row[field])
  }
  return query
}

const hasLongField = (row) => CONTENT_FIELDS.some((field) => row[field] != null && String(row[field]).length > URL_FILTER_MAX)

// Pulangkan null jika baris di database masih sama dengan `row`, atau mesej ralat.
async function checkUnchanged(row) {
  if (!hasLongField(row)) return null
  const result = await supabase.from(TABLE).select(COLUMNS).eq('id', row.id).maybeSingle()
  if (result.error) return result.error.message
  if (!result.data || contentChanged(row, result.data)) return 'changed'
  return null
}

// Semua baris (berperingkat, had 1000 baris setiap request).
async function loadAll() {
  const rows = []
  for (let from = 0; ; from += 1000) {
    const result = await supabase.from(TABLE).select(COLUMNS).order('created_at', { ascending: false }).order('id').range(from, from + 999)
    if (result.error) throw result.error
    rows.push(...result.data)
    if (result.data.length < 1000) break
  }
  return rows
}

const blankForm = { car_model_id: '', engine_variant: '', category: 'voltan', item: '', value: '', unit: '', condition: '', source: '' }

function ReferenceForm({ initial, carModels, onClose, onSave }) {
  const [form, setForm] = useState(() => {
    const base = { ...blankForm }
    for (const key of Object.keys(blankForm)) if (initial?.[key] != null) base[key] = initial[key]
    return base
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const isNew = !initial?.id
  const wasVerified = !isNew && Boolean(initial.verified_by)
  const willUnverify = wasVerified && formChanged(initial, form)
  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))

  async function submit(event) {
    event.preventDefault()
    setError('')
    const payload = buildReferencePayload(form)
    const errors = validateReferencePayload(payload)
    if (errors.length) { setError(errors.join('. ')); return }
    setBusy(true)
    const result = await onSave(initial, payload)
    setBusy(false)
    if (result?.error) setError(result.error)
    else onClose()
  }

  return <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/75 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="my-4 w-full max-w-2xl rounded-[1.75rem] border border-white/10 bg-panel p-5 shadow-2xl sm:p-6">
      <div className="flex items-start justify-between gap-4"><div><div className="text-xs font-bold uppercase tracking-[.2em] text-electric">Data rujukan</div><h2 className="mt-2 text-2xl font-black text-white">{isNew ? 'Tambah data rujukan' : 'Edit data rujukan'}</h2></div><button type="button" onClick={onClose} className="rounded-xl p-2 text-slate-500 hover:bg-white/5 hover:text-white"><X size={18} /></button></div>
      <form onSubmit={submit} className="mt-6 grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Model" hint="Kosongkan untuk data umum (contoh kod DTC generik)."><select value={form.car_model_id} onChange={set('car_model_id')} className={inputClass}><option value="">Umum (tiada model)</option><ModelOptions carModels={carModels} keepId={form.car_model_id} /></select></Field>
          <Field label="Varian enjin" hint="Pilihan. Contoh: 1.8 TGDi, 1.5 TGDi."><input value={form.engine_variant} onChange={set('engine_variant')} placeholder="Contoh: 1.8 TGDi" className={inputClass} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Kategori"><select required value={form.category} onChange={set('category')} className={inputClass}>{REFERENCE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}</select></Field>
          <Field label="Unit" hint="Pilihan. Contoh: V, Ω, kΩ, Nm."><input value={form.unit} onChange={set('unit')} placeholder="Contoh: V" className={inputClass} /></Field>
        </div>
        <Field label="Item"><input required value={form.item} onChange={set('item')} placeholder="Contoh: Voltan bekalan sensor MAP" className={inputClass} /></Field>
        <Field label="Nilai" hint="Salin tepat dari manual. Untuk pinout atau prosedur boleh guna beberapa baris."><textarea required rows="3" value={form.value} onChange={set('value')} placeholder="Contoh: 4.8 – 5.2" className={textareaClass} /></Field>
        <Field label="Keadaan ujian" hint="Pilihan. Contoh: Ignition ON, enjin mati, suhu 20°C."><textarea rows="2" value={form.condition} onChange={set('condition')} className={textareaClass} /></Field>
        <Field label="Sumber (wajib)" hint="Nama manual dan muka surat."><input required value={form.source} onChange={set('source')} placeholder="Contoh: Proton X70 Workshop Manual, EMS, ms 45" className={inputClass} /></Field>
        {willUnverify && <div className="rounded-2xl border border-ember/30 bg-ember/10 p-3 text-sm text-ember">Baris ini sudah disahkan. Simpan perubahan akan batalkan pengesahan dan ia perlu disahkan semula sebelum agent boleh guna.</div>}
        {error && <div className="rounded-2xl border border-red-300/20 bg-red-400/10 p-3 text-sm text-red-100">{error}</div>}
        <div className="grid grid-cols-2 gap-2 pt-2"><Button type="button" variant="secondary" onClick={onClose}>Batal</Button><Button type="submit" disabled={busy}>{busy ? 'Menyimpan…' : isNew ? 'Tambah' : 'Simpan'}</Button></div>
      </form>
    </section>
  </div>
}

function ImportCard({ carModels, rows, loaded, onImported }) {
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)

  // Semak semula bila senarai sedia ada berubah (contoh lepas import) supaya pendua dikesan.
  useEffect(() => { if (text) setParsed(parseReferenceCsv(text, carModels, rows)) }, [text, carModels, rows])

  const ready = parsed?.rows?.filter((row) => !row.errors.length && !row.duplicate) || []
  const invalid = parsed?.rows?.filter((row) => row.errors.length) || []
  const duplicates = parsed?.rows?.filter((row) => row.duplicate) || []

  async function chooseFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setMessage(null)
    setFileName(file.name)
    setText(await file.text())
  }

  async function runImport() {
    if (!ready.length || !isSupabaseConfigured || !loaded) return
    setBusy(true); setMessage(null)
    const inserted = []
    try {
      // Semua baris import masuk sebagai belum disahkan (verified_by/verified_at tidak dihantar).
      const payloads = ready.map((row) => row.payload)
      for (let i = 0; i < payloads.length; i += 500) {
        const result = await supabase.from(TABLE).insert(payloads.slice(i, i + 500)).select(COLUMNS)
        if (result.error) throw result.error
        inserted.push(...result.data)
      }
      setMessage({ type: 'success', text: `${inserted.length} baris diimport sebagai belum disahkan.` })
      setText(''); setParsed(null); setFileName('')
    } catch (error) {
      setMessage({ type: 'error', text: `Import berhenti selepas ${inserted.length} baris: ${error.message}` })
    }
    if (inserted.length) onImported(inserted)
    setBusy(false)
  }

  return <Card>
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h3 className="text-lg font-black text-white">Import CSV</h3><p className="mt-1 max-w-2xl text-sm text-slate-500">Kolum: brand, model, variant, engine_variant, category, item, value, unit, condition, source. Brand/model/variant mesti sama dengan senarai Car Model (kosongkan untuk data umum). Semua baris masuk sebagai <b className="text-slate-300">belum disahkan</b>. Baris yang sama dengan data sedia ada dilangkau.</p></div><Button variant="secondary" onClick={() => downloadCsv('template-data-rujukan.csv', referenceCsvTemplate())}><Download size={16} /> Template</Button></div>
    <label className="mt-4 inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white hover:bg-white/10"><FileUp size={16} /> {fileName || 'Pilih fail CSV'}<input hidden type="file" accept=".csv,text/csv" onChange={chooseFile} /></label>
    {message && <div className={`mt-4 rounded-2xl px-3 py-2 text-sm ${message.type === 'error' ? 'bg-red-500/10 text-red-200' : 'bg-lime/15 text-lime'}`}>{message.text}</div>}
    {parsed?.error && <div className="mt-4 rounded-2xl bg-red-500/10 px-3 py-2 text-sm text-red-200">{parsed.error}</div>}
    {parsed?.rows && <div className="mt-4 grid gap-3">
      <div className="text-sm text-slate-300">{parsed.rows.length} baris dibaca · {ready.length} sedia diimport · {invalid.length} ada ralat · {duplicates.length} pendua</div>
      {invalid.length > 0 && <div className="grid gap-1 rounded-2xl border border-red-300/20 bg-red-400/10 p-3 text-xs text-red-100"><div className="font-semibold">Baris ini tidak akan diimport:</div>{invalid.slice(0, 30).map((row) => <div key={row.line} className="break-words">Baris {row.line}: {row.errors.join('; ')}</div>)}{invalid.length > 30 && <div>…dan {invalid.length - 30} lagi</div>}</div>}
      {duplicates.length > 0 && <div className="rounded-2xl border border-white/10 bg-white/[.03] p-3 text-xs text-slate-400">Pendua dilangkau: baris {duplicates.map((row) => row.line).join(', ')}</div>}
      {!loaded && <div className="rounded-2xl border border-ember/30 bg-ember/10 p-3 text-xs text-ember">Senarai data sedia ada belum dimuat, jadi pendua belum boleh disemak. Tunggu, atau tekan refresh dalam tab Senarai.</div>}
      <Button disabled={busy || !ready.length || !isSupabaseConfigured || !loaded} onClick={runImport}>{busy ? 'Mengimport…' : `Import ${ready.length} baris`}</Button>
    </div>}
  </Card>
}

export default function DiagReferencePage({ user, users = [], carModels = [] }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [filters, setFilters] = useState({ carModelId: 'all', category: 'all', status: 'all', query: '' })
  const [tab, setTab] = useState('list')
  const [editing, setEditing] = useState(null)
  const [verifying, setVerifying] = useState(null)
  const [busy, setBusy] = useState(false)

  const modelsById = useMemo(() => new Map(carModels.map((item) => [item.id, item])), [carModels])
  const usersById = useMemo(() => new Map(users.map((item) => [item.id, item])), [users])
  const filtered = useMemo(() => filterReferences(rows, filters), [rows, filters])
  // Dropdown tapis: model tidak aktif yang masih ada data rujukan tetap boleh dipilih.
  const filterModels = useMemo(() => {
    const used = new Set(rows.map((row) => row.car_model_id).filter(Boolean))
    return carModels.map((item) => item.is_active === false && used.has(item.id) ? { ...item, is_active: true, _inactive: true } : item)
  }, [carModels, rows])
  const counts = useMemo(() => rows.reduce((all, row) => ({ ...all, [referenceStatus(row)]: (all[referenceStatus(row)] || 0) + 1 }), {}), [rows])
  const setFilter = (key) => (event) => setFilters((prev) => ({ ...prev, [key]: event.target.value }))

  async function refresh() {
    if (!isSupabaseConfigured) return
    setLoading(true); setError('')
    try { setRows(await loadAll()); setLoaded(true) } catch (err) { setError(err.message); setLoaded(false) }
    setLoading(false)
  }
  useEffect(() => { refresh() }, [])

  const replaceRow = (row) => setRows((prev) => prev.map((item) => item.id === row.id ? row : item))

  // Tambah / edit isi sahaja. Tidak sentuh verified_by/verified_at; trigger yang kosongkan
  // pengesahan jika isi berubah, dan baris yang dipulangkan sudah mencerminkan itu.
  async function saveReference(original, payload) {
    if (!isSupabaseConfigured) return { error: 'Supabase belum disambung.' }
    if (original?.id) {
      if (!contentChanged(buildReferencePayload(original), payload)) return null
      // Hanya simpan jika baris di database masih sama seperti semasa borang dibuka.
      const stale = await checkUnchanged(original)
      if (stale) { refresh(); return { error: stale === 'changed' ? 'Baris ini telah diubah di tempat lain (atau tiada lagi). Senarai dimuat semula; tutup borang dan edit semula.' : stale } }
      const result = await matchContent(supabase.from(TABLE).update(payload).eq('id', original.id), original).select(COLUMNS)
      if (result.error) return { error: result.error.message }
      if (!result.data?.length) { refresh(); return { error: 'Baris ini telah diubah di tempat lain (atau tiada lagi). Senarai dimuat semula; tutup borang dan edit semula.' } }
      replaceRow(result.data[0])
      return null
    }
    const result = await supabase.from(TABLE).insert(payload).select(COLUMNS).single()
    if (result.error) return { error: result.error.message }
    setRows((prev) => [result.data, ...prev])
    return null
  }

  // "Sahkan": update berasingan yang HANYA set verified_by/verified_at. Tapis juga ikut isi
  // yang admin nampak supaya baris yang telah diubah di tempat lain tidak tersahkan tanpa dilihat.
  async function confirmVerify() {
    const row = verifying
    setBusy(true); setError('')
    const stale = await checkUnchanged(row)
    if (stale) {
      setBusy(false); setVerifying(null)
      setError(stale === 'changed' ? 'Baris ini telah berubah. Senarai dimuat semula, semak dan cuba lagi.' : stale)
      if (stale === 'changed') refresh()
      return
    }
    const query = supabase.from(TABLE).update({ verified_by: user.id, verified_at: new Date().toISOString() }).eq('id', row.id).eq('is_active', true).is('verified_by', null)
    const result = await matchContent(query, row).select(COLUMNS)
    if (!result.error && result.data?.length && contentChanged(row, result.data[0])) {
      // Isi di database berbeza dari yang admin nampak: batalkan pengesahan tadi.
      const undo = await supabase.from(TABLE).update({ verified_by: null, verified_at: null }).eq('id', row.id).eq('verified_by', user.id)
      // Baca semula untuk pastikan pengesahan betul-betul hilang (update 0 baris tidak pulangkan ralat).
      const after = await supabase.from(TABLE).select('verified_by').eq('id', row.id).maybeSingle()
      setBusy(false); setVerifying(null)
      if (undo.error || after.error || after.data?.verified_by === user.id) {
        setError(`AMARAN: baris "${row.item}" telah berubah sebelum disahkan, dan pengesahan gagal dibatalkan${undo.error ? ` (${undo.error.message})` : ''}. Tekan Edit pada baris itu dan simpan semula, atau Nyahaktif, supaya agent tidak guna data yang belum disemak.`)
      } else setError('Baris ini telah berubah sebelum disahkan. Pengesahan dibatalkan dan senarai dimuat semula, semak dan cuba lagi.')
      refresh()
      return
    }
    setBusy(false); setVerifying(null)
    if (result.error) { setError(result.error.message); return }
    if (!result.data?.length) { setError('Baris ini telah berubah atau sudah disahkan. Senarai dimuat semula, semak dan cuba lagi.'); refresh(); return }
    replaceRow(result.data[0])
  }

  // Nyahaktif kekalkan pengesahan (untuk rekod). Aktifkan semula kosongkan pengesahan supaya
  // baris yang pernah dinyahaktif mesti disemak dan disahkan semula sebelum agent guna.
  async function setActive(row, isActive) {
    setError('')
    const changes = isActive ? { is_active: true, verified_by: null, verified_at: null } : { is_active: false }
    const result = await supabase.from(TABLE).update(changes).eq('id', row.id).select(COLUMNS)
    if (result.error) { setError(result.error.message); return }
    if (!result.data?.length) { setError('Baris tidak dijumpai. Tekan refresh.'); return }
    replaceRow(result.data[0])
  }

  const tabs = [{ id: 'list', label: 'Senarai' }, { id: 'import', label: 'Import CSV' }]
  return <div className="grid min-w-0 gap-5">
    <Card>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-4"><div className="min-w-0"><span className="inline-flex items-center rounded-full bg-electric/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-electric">Admin</span><h2 className="mt-3 text-2xl font-black text-white">Data Rujukan Diagnostik</h2><p className="mt-1 max-w-2xl text-sm text-slate-500">Spec dari workshop manual untuk Pembantu Diagnostik AI. Agent hanya guna baris yang <b className="text-slate-300">disahkan</b> dan aktif. Edit isi baris yang disahkan, atau aktifkan semula baris tidak aktif, akan batalkan pengesahannya.</p></div><Button onClick={() => setEditing({ ...blankForm })} disabled={!isSupabaseConfigured}><Plus size={16} /> Tambah</Button></div>
      <div className="mt-4 inline-flex rounded-2xl border border-white/10 bg-ink/60 p-1">{tabs.map((t) => <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`min-h-9 rounded-xl px-4 text-sm font-semibold transition ${tab === t.id ? 'bg-electric text-ink' : 'text-slate-300 hover:text-white'}`}>{t.label}</button>)}</div>
      {!isSupabaseConfigured && <div className="mt-4 rounded-2xl border border-ember/30 bg-ember/10 p-3 text-sm text-ember">Halaman ini perlukan sambungan Supabase (tiada mod demo).</div>}
      {error && <div className="mt-4 rounded-2xl border border-red-300/20 bg-red-400/10 p-3 text-sm text-red-100">{error}</div>}
    </Card>

    {tab === 'import' && <ImportCard carModels={carModels} rows={rows} loaded={loaded} onImported={(inserted) => setRows((prev) => [...inserted, ...prev])} />}

    {tab === 'list' && <Card>
      <div className="grid min-w-0 gap-3 md:grid-cols-[minmax(0,1fr)_14rem_10rem_11rem]">
        <div className="relative min-w-0"><Search className="absolute left-3 top-3.5 text-slate-500" size={17} /><input value={filters.query} onChange={setFilter('query')} placeholder="Cari item, nilai, sumber" className={`${inputClass} pl-10`} /></div>
        <select value={filters.carModelId} onChange={setFilter('carModelId')} className={inputClass} aria-label="Tapis model"><option value="all">Semua model</option><option value="none">Umum (tiada model)</option><ModelOptions carModels={filterModels} keepId={filters.carModelId} /></select>
        <select value={filters.category} onChange={setFilter('category')} className={inputClass} aria-label="Tapis kategori"><option value="all">Semua kategori</option>{REFERENCE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}</select>
        <select value={filters.status} onChange={setFilter('status')} className={inputClass} aria-label="Tapis status"><option value="all">Semua status</option>{Object.entries(STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
      </div>
      <div className="mt-4 mb-3 flex items-center justify-between gap-3"><p className="text-xs text-slate-500">{filtered.length} dipaparkan · {counts.verified || 0} disahkan · {counts.unverified || 0} belum disahkan · {counts.inactive || 0} tidak aktif</p><button type="button" onClick={refresh} disabled={loading} className="rounded-xl p-2 text-slate-400 hover:bg-white/5 disabled:opacity-50" aria-label="Refresh"><RefreshCw size={16} className={loading ? 'animate-spin' : ''} /></button></div>
      <div className="grid min-w-0 gap-2">
        {filtered.map((row) => {
          const status = referenceStatus(row)
          const model = row.car_model_id ? modelsById.get(row.car_model_id) : null
          const verifier = row.verified_by ? usersById.get(row.verified_by) : null
          return <div key={row.id} className={`grid min-w-0 gap-3 rounded-2xl border border-white/10 p-3 sm:grid-cols-[minmax(0,1fr)_auto] ${status === 'inactive' ? 'bg-white/[.015] opacity-70' : 'bg-white/[.03]'}`}>
            <div className="min-w-0">
              <div className="flex min-w-0 flex-wrap items-center gap-2"><span className="rounded-full bg-electric/15 px-2 py-0.5 text-[10px] font-bold uppercase text-electric">{row.category}</span><StatusBadge row={row} /><span className="break-words text-xs text-slate-400">{model ? carModelFullName(model) : row.car_model_id ? 'Model dipadam' : 'Umum'}{row.engine_variant ? ` · ${row.engine_variant}` : ''}</span></div>
              <div className="mt-2 break-words font-semibold text-white">{row.item}</div>
              <div className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-200">{row.value}{row.unit ? ` ${row.unit}` : ''}</div>
              {row.condition && <div className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-400">Keadaan: {row.condition}</div>}
              <div className="mt-1 flex items-start gap-1 break-words text-xs text-slate-500"><BookOpen size={13} className="mt-0.5 shrink-0" /> {row.source}</div>
              {row.verified_by && <div className="mt-1 text-xs text-lime/80">Disahkan oleh {verifier?.nickname || verifier?.full_name || 'admin'} · {formatDate(row.verified_at)} {formatTime(row.verified_at)}</div>}
            </div>
            <div className="flex shrink-0 flex-wrap items-start gap-1 sm:justify-end">
              {status === 'unverified' && <button type="button" onClick={() => setVerifying(row)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-lime/15 px-3 text-sm font-semibold text-lime hover:bg-lime/25"><BadgeCheck size={16} /> Sahkan</button>}
              <button type="button" aria-label="Edit" onClick={() => setEditing(row)} className="grid h-10 w-10 place-items-center rounded-xl text-slate-300 hover:bg-white/5 hover:text-white"><Pencil size={16} /></button>
              {row.is_active !== false
                ? <button type="button" onClick={() => setActive(row, false)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><EyeOff size={15} /> Nyahaktif</button>
                : <button type="button" onClick={() => setActive(row, true)} className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 text-sm text-slate-400 hover:bg-white/5 hover:text-white"><RotateCcw size={15} /> Aktifkan</button>}
            </div>
          </div>
        })}
        {!filtered.length && <div className="rounded-2xl border border-dashed border-white/10 py-10 text-center text-sm text-slate-500">{loading ? 'Memuatkan…' : rows.length ? 'Tiada data sepadan dengan tapisan.' : 'Belum ada data rujukan. Tambah satu-satu atau import CSV.'}</div>}
      </div>
    </Card>}

    {editing && <ReferenceForm initial={editing} carModels={carModels} onClose={() => setEditing(null)} onSave={saveReference} />}
    <ConfirmDialog
      open={Boolean(verifying)}
      busy={busy}
      title="Sahkan data rujukan?"
      message={verifying && <>Pastikan nilai ini sama dengan manual. Selepas disahkan, agent boleh guna data ini.<span className="mt-3 block rounded-xl bg-white/5 p-3 text-xs text-slate-300"><b className="text-white">{verifying.item}</b><br /><span className="whitespace-pre-wrap">{verifying.value}{verifying.unit ? ` ${verifying.unit}` : ''}</span>{verifying.condition && <><br />Keadaan: {verifying.condition}</>}<br />Sumber: {verifying.source}</span></>}
      confirmLabel="Sahkan"
      cancelLabel="Batal"
      onCancel={() => setVerifying(null)}
      onConfirm={confirmVerify}
    />
  </div>
}
