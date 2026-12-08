import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import ConfirmDialog from './ConfirmDialog'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { carModelName, stripModelFromVariant } from '../lib/carModels'
import { buildCheckpoints, checkpointLabel, cleanMileage, defaultMonths, modelOptions, moveItem, variantOptions } from '../lib/serviceSchedule'
import { clearServiceScheduleCache } from './ServiceSuggestions'

const fieldClass = 'min-h-11 w-full min-w-0 max-w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20'
const NEW_MILEAGE = '__new__'

function Label({ children }) {
  return <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{children}</span>
}

function friendlyError(error) {
  const text = error?.message || String(error || '')
  if (/duplicate key|unique/i.test(text)) return 'This item already exists for this mileage.'
  return text || 'Something went wrong.'
}

// Tab Edit: susun atur ikut ProCare (Model → Variant → Mileage → senarai item).
// Admin & staff. "Remove this mileage" admin sahaja (UI). (RLS: semua pengguna log masuk; perubahan direkod dalam service_schedule_audit).
export default function ServiceScheduleEditor({ carModels = [], isAdmin = false }) {
  const brands = useMemo(() => [...new Set(carModels.map((m) => m.brand).filter(Boolean))].sort(), [carModels])
  const [brand, setBrand] = useState(() => (brands.includes('Proton') ? 'Proton' : brands[0] || ''))
  const models = useMemo(() => modelOptions(carModels, brand), [carModels, brand])
  const [model, setModel] = useState('')
  const variants = useMemo(() => variantOptions(carModels, brand, model), [carModels, brand, model])
  const [carModelId, setCarModelId] = useState('')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [mileage, setMileage] = useState('')
  const [extraCheckpoints, setExtraCheckpoints] = useState([])
  const [newKm, setNewKm] = useState('')
  const [newMonths, setNewMonths] = useState('')
  const [newItem, setNewItem] = useState('')
  const [editing, setEditing] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)

  useEffect(() => { if (!brand && brands.length) setBrand(brands.includes('Proton') ? 'Proton' : brands[0]) }, [brands, brand])
  useEffect(() => { setModel((current) => (models.includes(current) ? current : models[0] || '')) }, [models])
  useEffect(() => { setCarModelId((current) => (variants.some((v) => v.id === current) ? current : variants[0]?.id || '')) }, [variants])

  async function reload(id = carModelId) {
    if (!id || !isSupabaseConfigured) { setRows([]); return }
    setLoading(true)
    const result = await supabase.from('service_schedule_items').select('id, mileage_km, months, item, sort_order').eq('car_model_id', id).order('mileage_km').order('sort_order').limit(1000)
    setLoading(false)
    if (result.error) { setMessage({ type: 'error', text: friendlyError(result.error) }); setRows([]); return }
    setRows(result.data || [])
  }
  useEffect(() => { setExtraCheckpoints([]); setEditing(null); setMessage(null); reload(carModelId) }, [carModelId])

  const checkpoints = useMemo(() => {
    const fromRows = buildCheckpoints(rows).map(({ mileage_km, months }) => ({ mileage_km, months }))
    const extra = extraCheckpoints.filter((cp) => !fromRows.some((r) => r.mileage_km === cp.mileage_km))
    return [...fromRows, ...extra].sort((a, b) => a.mileage_km - b.mileage_km)
  }, [rows, extraCheckpoints])

  useEffect(() => {
    setMileage((current) => {
      if (current === NEW_MILEAGE) return current
      if (checkpoints.some((cp) => String(cp.mileage_km) === String(current))) return current
      return checkpoints[0] ? String(checkpoints[0].mileage_km) : NEW_MILEAGE
    })
  }, [checkpoints])

  const selectedKm = mileage === NEW_MILEAGE ? null : Number(mileage)
  const selectedCheckpoint = checkpoints.find((cp) => cp.mileage_km === selectedKm) || null
  const items = rows.filter((row) => row.mileage_km === selectedKm).sort((a, b) => a.sort_order - b.sort_order)
  const selectedVariant = variants.find((v) => v.id === carModelId)

  async function run(task, success) {
    setBusy(true); setMessage(null)
    try {
      await task()
      clearServiceScheduleCache()
      await reload()
      if (success) setMessage({ type: 'success', text: success })
    } catch (error) {
      setMessage({ type: 'error', text: friendlyError(error) })
    }
    setBusy(false)
  }

  function addCheckpoint(event) {
    event.preventDefault()
    const km = cleanMileage(newKm)
    if (!km) { setMessage({ type: 'error', text: 'Enter the mileage in km.' }); return }
    if (checkpoints.some((cp) => cp.mileage_km === km)) { setMileage(String(km)); setNewKm(''); setNewMonths(''); return }
    const months = cleanMileage(newMonths) || defaultMonths(km)
    setExtraCheckpoints((prev) => [...prev, { mileage_km: km, months }])
    setMileage(String(km)); setNewKm(''); setNewMonths(''); setMessage(null)
  }

  function addItem(event) {
    event.preventDefault()
    const text = newItem.trim().replace(/\s+/g, ' ')
    if (!text || !selectedCheckpoint) return
    const sort = items.reduce((max, row) => Math.max(max, row.sort_order || 0), 0) + 1
    run(async () => {
      const result = await supabase.from('service_schedule_items').insert({ car_model_id: carModelId, mileage_km: selectedCheckpoint.mileage_km, months: selectedCheckpoint.months, item: text, sort_order: sort, source: 'Manual' })
      if (result.error) throw result.error
      setNewItem('')
    }, `Added "${text}".`)
  }

  function saveEdit(event) {
    event.preventDefault()
    const text = editing.text.trim().replace(/\s+/g, ' ')
    if (!text) return
    run(async () => {
      const result = await supabase.from('service_schedule_items').update({ item: text }).eq('id', editing.id)
      if (result.error) throw result.error
      setEditing(null)
    }, 'Item updated.')
  }

  function move(index, direction) {
    const changes = moveItem(items, index, direction)
    if (!changes.length) return
    run(async () => {
      for (const change of changes) {
        const result = await supabase.from('service_schedule_items').update({ sort_order: change.sort_order }).eq('id', change.id)
        if (result.error) throw result.error
      }
    })
  }

  function confirmRemove() {
    const target = confirm
    setConfirm(null)
    if (target.type === 'item') {
      run(async () => {
        const result = await supabase.from('service_schedule_items').delete().eq('id', target.row.id)
        if (result.error) throw result.error
      }, `Removed "${target.row.item}".`)
    } else {
      run(async () => {
        const result = await supabase.from('service_schedule_items').delete().eq('car_model_id', carModelId).eq('mileage_km', target.km)
        if (result.error) throw result.error
        setExtraCheckpoints((prev) => prev.filter((cp) => cp.mileage_km !== target.km))
      }, 'Mileage removed.')
    }
  }

  if (!carModels.length) return <p className="text-sm text-slate-500">No car models yet. Add them in Car Model first.</p>

  return <div className="grid min-w-0 gap-5">
    <div className="rounded-2xl border border-white/10 bg-white/[.03] p-4">
      <div className="text-sm font-black uppercase tracking-wide text-white">Vehicle details</div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="grid gap-1.5"><Label>Brand</Label><select className={fieldClass} value={brand} onChange={(e) => setBrand(e.target.value)}>{brands.map((b) => <option key={b}>{b}</option>)}</select></label>
        <label className="grid gap-1.5"><Label>Model</Label><select className={fieldClass} value={model} onChange={(e) => setModel(e.target.value)}>{models.map((m) => <option key={m}>{m}</option>)}</select></label>
        <label className="grid gap-1.5"><Label>Variant</Label><select className={fieldClass} value={carModelId} onChange={(e) => setCarModelId(e.target.value)}>{variants.map((v) => <option key={v.id} value={v.id}>{stripModelFromVariant(v.model, v.variant) || '(no variant)'}{v.is_active === false ? ' (inactive)' : ''}</option>)}</select></label>
        <label className="grid gap-1.5"><Label>Mileage</Label><select className={fieldClass} value={mileage} onChange={(e) => setMileage(e.target.value)} disabled={!carModelId}>{checkpoints.map((cp) => <option key={cp.mileage_km} value={cp.mileage_km}>{checkpointLabel(cp)}</option>)}<option value={NEW_MILEAGE}>+ Add new mileage…</option></select></label>
      </div>
      {mileage === NEW_MILEAGE && carModelId && <form onSubmit={addCheckpoint} className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_auto]">
        <input className={fieldClass} inputMode="numeric" value={newKm} onChange={(e) => { setNewKm(e.target.value); setNewMonths(String(defaultMonths(cleanMileage(e.target.value)) || '')) }} placeholder="Mileage (km), e.g. 210000" />
        <input className={fieldClass} inputMode="numeric" value={newMonths} onChange={(e) => setNewMonths(e.target.value)} placeholder="Months" />
        <button type="submit" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white"><Plus size={15} /> Add mileage</button>
      </form>}
    </div>

    {message && <div className={`rounded-2xl px-3 py-2 text-sm ${message.type === 'error' ? 'bg-red-500/10 text-red-200' : 'bg-lime/15 text-lime'}`}>{message.text}</div>}

    {selectedCheckpoint && <div className="overflow-hidden rounded-2xl border border-white/10">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white/[.05] px-4 py-3">
        <div className="min-w-0"><div className="break-words font-black text-white">{selectedVariant ? `${selectedVariant.brand} ${carModelName(selectedVariant)}` : ''}</div><div className="text-xs text-slate-400">{checkpointLabel(selectedCheckpoint)}</div></div>
        {isAdmin && items.length > 0 && <button type="button" disabled={busy} onClick={() => setConfirm({ type: 'mileage', km: selectedCheckpoint.mileage_km })} className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-red-400/25 bg-red-500/10 px-3 text-xs font-bold text-red-200 hover:bg-red-500/20 disabled:opacity-50"><Trash2 size={14} /> Remove this mileage</button>}
      </div>
      <div className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] gap-2 border-b border-white/10 bg-white/[.02] px-4 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-500"><span>No.</span><span>Parts description</span><span className="text-right">Actions</span></div>
      {loading && <div className="px-4 py-6 text-center text-sm text-slate-500">Loading…</div>}
      {!loading && items.map((row, index) => <div key={row.id} className="grid grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-2 border-b border-white/5 px-4 py-2 text-sm">
        <span className="text-slate-500">{index + 1}</span>
        {editing?.id === row.id
          ? <form onSubmit={saveEdit} className="col-span-2 flex min-w-0 items-center gap-2"><input autoFocus className={`${fieldClass} min-h-9`} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null) }} /><button type="submit" disabled={busy} aria-label="Save" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-lime/15 text-lime hover:bg-lime/25"><Check size={16} /></button><button type="button" aria-label="Cancel" onClick={() => setEditing(null)} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/5 text-slate-400 hover:bg-white/10"><X size={16} /></button></form>
          : <><span className="min-w-0 break-words text-slate-100">{row.item}</span><span className="flex shrink-0 items-center justify-end gap-0.5">
            <button type="button" aria-label="Move up" disabled={busy || index === 0} onClick={() => move(index, -1)} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-white/5 hover:text-white disabled:opacity-30"><ArrowUp size={14} /></button>
            <button type="button" aria-label="Move down" disabled={busy || index === items.length - 1} onClick={() => move(index, 1)} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-white/5 hover:text-white disabled:opacity-30"><ArrowDown size={14} /></button>
            <button type="button" aria-label="Edit" disabled={busy} onClick={() => setEditing({ id: row.id, text: row.item })} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-electric"><Pencil size={14} /></button>
            <button type="button" aria-label="Remove" disabled={busy} onClick={() => setConfirm({ type: 'item', row })} className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-white/5 hover:text-red-200"><Trash2 size={14} /></button>
          </span></>}
      </div>)}
      {!loading && !items.length && <div className="px-4 py-6 text-center text-sm text-slate-500">No items for this mileage yet. Add the first one below.</div>}
      <form onSubmit={addItem} className="flex min-w-0 gap-2 bg-white/[.02] px-4 py-3"><input className={fieldClass} value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="New item, e.g. Engine Oil Filter" /><button type="submit" disabled={busy || !newItem.trim()} className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white disabled:opacity-50"><Plus size={15} /> Add</button></form>
    </div>}

    {carModelId && !loading && !checkpoints.length && mileage !== NEW_MILEAGE && <p className="text-sm text-slate-500">No schedule for this variant yet. Choose "+ Add new mileage…" to start.</p>}
    <p className="text-[11px] text-slate-500">The recommended items are subject to model, variant and style of driving. Changes apply to job card suggestions straight away.</p>

    <ConfirmDialog
      open={Boolean(confirm)}
      title={confirm?.type === 'mileage' ? 'Remove this mileage?' : 'Remove item?'}
      message={confirm?.type === 'mileage' ? `All ${items.length} items at ${selectedCheckpoint ? checkpointLabel(selectedCheckpoint) : ''} will be removed for this variant.` : `"${confirm?.row?.item}" will be removed from ${selectedCheckpoint ? checkpointLabel(selectedCheckpoint) : ''}.`}
      confirmLabel="Remove"
      busy={busy}
      onConfirm={confirmRemove}
      onCancel={() => setConfirm(null)}
    />
  </div>
}
