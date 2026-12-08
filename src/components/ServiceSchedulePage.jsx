import { useEffect, useMemo, useState } from 'react'
import { FileUp, ListChecks, RefreshCw } from 'lucide-react'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { carModelFullName } from '../lib/carModels'
import { groupForImport, parseScheduleCsv } from '../lib/serviceSchedule'
import { clearServiceScheduleCache } from './ServiceSuggestions'
import ServiceScheduleEditor from './ServiceScheduleEditor'

function Card({ children, className = '' }) {
  return <section className={`w-full min-w-0 max-w-full overflow-hidden rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow backdrop-blur sm:p-5 ${className}`}>{children}</section>
}

const inputClass = 'min-h-11 w-full min-w-0 max-w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none focus:border-electric/70'

// Kira bilangan baris jadual ikut car_model_id (baca berperingkat, had 1000 baris setiap request).
async function loadCounts() {
  const counts = {}
  for (let from = 0; ; from += 1000) {
    const result = await supabase.from('service_schedule_items').select('car_model_id').range(from, from + 999)
    if (result.error) throw result.error
    for (const row of result.data) counts[row.car_model_id] = (counts[row.car_model_id] || 0) + 1
    if (result.data.length < 1000) break
  }
  return counts
}

// Admin: tab Edit + Import CSV. Staff: tab Edit sahaja.
// Admin: import jadual servis dari CSV (tab "ProCare Data" dalam Google Sheet, File > Download > CSV).
// Setiap model yang dipadankan: baris lama dipadam dan diganti dengan data CSV.
export default function ServiceSchedulePage({ carModels = [], isAdmin = false }) {
  const [brand, setBrand] = useState('Proton')
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState(null)
  const [counts, setCounts] = useState({})
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const [tab, setTab] = useState('edit')

  const brands = useMemo(() => [...new Set(carModels.map((m) => m.brand).filter(Boolean))].sort(), [carModels])
  const groups = useMemo(() => parsed?.entries ? groupForImport(parsed.entries, carModels, brand) : [], [parsed, carModels, brand])
  const matched = groups.filter((g) => g.carModel)
  const unmatched = groups.filter((g) => !g.carModel)
  const withSchedule = carModels.filter((m) => counts[m.id])

  async function refreshCounts() {
    if (!isSupabaseConfigured) return
    try { setCounts(await loadCounts()) } catch (error) { setMessage({ type: 'error', text: error.message }) }
  }
  useEffect(() => { if (isAdmin) refreshCounts() }, [isAdmin])

  async function chooseFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setMessage(null)
    setFileName(file.name)
    setParsed(parseScheduleCsv(await file.text()))
  }

  async function runImport() {
    if (!matched.length || !isSupabaseConfigured) return
    setBusy(true); setMessage(null)
    let models = 0
    let items = 0
    try {
      for (const group of matched) {
        const removed = await supabase.from('service_schedule_items').delete().eq('car_model_id', group.carModel.id)
        if (removed.error) throw removed.error
        const rows = group.rows.map((row) => ({ car_model_id: group.carModel.id, mileage_km: row.mileage_km, months: row.months, item: row.item, sort_order: row.sort_order, source: 'ProCare' }))
        for (let i = 0; i < rows.length; i += 500) {
          const inserted = await supabase.from('service_schedule_items').insert(rows.slice(i, i + 500))
          if (inserted.error) throw inserted.error
        }
        models += 1; items += rows.length
      }
      clearServiceScheduleCache()
      setMessage({ type: 'success', text: `Imported ${items} items for ${models} car models.` })
      setParsed(null); setFileName('')
      await refreshCounts()
    } catch (error) {
      setMessage({ type: 'error', text: `Import stopped after ${models} models: ${error.message}` })
    }
    setBusy(false)
  }

  const tabs = [{ id: 'edit', label: 'Edit' }, { id: 'import', label: 'Import CSV' }]
  return <div className="grid min-w-0 gap-5">
    <Card>
      <h2 className="text-2xl font-black text-white">Service Schedule</h2>
      <p className="mt-1 max-w-2xl text-sm text-slate-500">Service items by mileage for each car model. Staff see these as suggestions in the job card.</p>
      {isAdmin && <div className="mt-4 inline-flex rounded-2xl border border-white/10 bg-ink/60 p-1">{tabs.map((t) => <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`min-h-9 rounded-xl px-4 text-sm font-semibold transition ${tab === t.id ? 'bg-electric text-ink' : 'text-slate-300 hover:text-white'}`}>{t.label}</button>)}</div>}
      {(tab === 'edit' || !isAdmin) && <div className="mt-5"><ServiceScheduleEditor carModels={carModels} isAdmin={isAdmin} /></div>}
    </Card>
    {isAdmin && tab === 'import' && <><Card>
      <h3 className="text-lg font-black text-white">Import CSV</h3>
      <p className="mt-1 max-w-2xl text-sm text-slate-500">Import service items by mileage from a CSV file (columns Model, Variant, Mileage (km), Tempoh (bulan), Item). Price, Service Labour, Service Tax and Grand Total rows are ignored. Importing a model replaces its existing schedule.</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <label className="grid gap-2 text-sm font-medium text-slate-200"><span>Brand</span><select className={inputClass} value={brand} onChange={(e) => setBrand(e.target.value)}>{(brands.length ? brands : ['Proton']).map((b) => <option key={b}>{b}</option>)}</select></label>
        <div className="grid gap-2 text-sm font-medium text-slate-200"><span>CSV file</span><label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white hover:bg-white/10"><FileUp size={16} /> {fileName || 'Choose CSV'}<input hidden type="file" accept=".csv,text/csv" onChange={chooseFile} /></label></div>
      </div>
      {message && <div className={`mt-4 rounded-2xl px-3 py-2 text-sm ${message.type === 'error' ? 'bg-red-500/10 text-red-200' : 'bg-lime/15 text-lime'}`}>{message.text}</div>}
      {parsed?.error && <div className="mt-4 rounded-2xl bg-red-500/10 px-3 py-2 text-sm text-red-200">{parsed.error}</div>}
      {parsed?.entries && !parsed.error && <div className="mt-5 grid gap-3">
        <div className="text-sm text-slate-300">{parsed.entries.length} items read · {parsed.skipped} rows skipped (labour, tax, total, duplicates) · {matched.length} models matched{unmatched.length ? ` · ${unmatched.length} not matched` : ''}</div>
        {unmatched.length > 0 && <div className="rounded-2xl border border-ember/30 bg-ember/10 p-3 text-xs text-ember">Not in Car Model list for {brand} (skipped): {unmatched.map((g) => [g.model, g.variant].filter(Boolean).join(' ')).join(', ')}. Add them in Car Model first, then import again.</div>}
        <div className="grid gap-1.5">{matched.map((g) => <div key={g.carModel.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/[.03] px-3 py-2 text-sm"><span className="min-w-0 break-words text-slate-200">{carModelFullName(g.carModel)}</span><span className="shrink-0 text-xs text-slate-500">{new Set(g.rows.map((r) => r.mileage_km)).size} services · {g.rows.length} items{counts[g.carModel.id] ? ' · replaces existing' : ''}</span></div>)}</div>
        <button type="button" disabled={busy || !matched.length || !isSupabaseConfigured} onClick={runImport} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white disabled:opacity-50">{busy ? 'Importing…' : `Import ${matched.length} models`}</button>
      </div>}
    </Card>
    <Card>
      <div className="flex items-center justify-between gap-3"><div><h3 className="font-bold text-white">Models with a schedule</h3><p className="mt-1 text-xs text-slate-500">{withSchedule.length} of {carModels.length} car models.</p></div><button type="button" onClick={refreshCounts} className="rounded-xl p-2 text-slate-400 hover:bg-white/5" aria-label="Refresh"><RefreshCw size={16} /></button></div>
      <div className="mt-3 grid gap-1.5">{withSchedule.map((m) => <div key={m.id} className="flex items-center justify-between gap-3 rounded-xl bg-white/[.03] px-3 py-2 text-sm"><span className="min-w-0 break-words text-slate-200">{carModelFullName(m)}</span><span className="flex shrink-0 items-center gap-1 text-xs text-slate-500"><ListChecks size={13} /> {counts[m.id]} items</span></div>)}{!withSchedule.length && <p className="text-sm text-slate-500">No schedule imported yet.</p>}</div>
    </Card></>}
  </div>
}
