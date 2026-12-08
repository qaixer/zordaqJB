import { useEffect, useMemo, useState } from 'react'
import { Gauge, Plus, Wrench } from 'lucide-react'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { buildCheckpoints, checkpointLabel, formatKm, serviceSuggestion } from '../lib/serviceSchedule'

// Cache jadual ikut car_model_id supaya buka/tutup job card tak query berulang.
const cache = new Map()

export async function loadServiceSchedule(carModelId) {
  if (!carModelId || !isSupabaseConfigured) return []
  if (cache.has(carModelId)) return cache.get(carModelId)
  const result = await supabase.from('service_schedule_items').select('mileage_km, months, item, sort_order').eq('car_model_id', carModelId).order('mileage_km').order('sort_order').limit(1000)
  if (result.error) throw result.error
  cache.set(carModelId, result.data || [])
  return result.data || []
}

export function clearServiceScheduleCache() { cache.clear() }

function useCheckpoints(carModelId) {
  const [state, setState] = useState({ id: null, checkpoints: [], loading: false, error: '' })
  useEffect(() => {
    let alive = true
    if (!carModelId) { setState({ id: null, checkpoints: [], loading: false, error: '' }); return undefined }
    setState((prev) => ({ ...prev, id: carModelId, loading: true, error: '' }))
    loadServiceSchedule(carModelId)
      .then((rows) => { if (alive) setState({ id: carModelId, checkpoints: buildCheckpoints(rows), loading: false, error: '' }) })
      .catch((error) => { if (alive) setState({ id: carModelId, checkpoints: [], loading: false, error: error.message || 'Could not load service schedule.' }) })
    return () => { alive = false }
  }, [carModelId])
  return state
}

// Cadangan item servis ikut model disahkan + mileage. onAdd(item) pilihan: tambah ke work items.
export default function ServiceSuggestions({ carModelId, mileageKm, existingItems = [], onAdd }) {
  const { checkpoints, loading, error } = useCheckpoints(carModelId)
  const suggestion = useMemo(() => serviceSuggestion(checkpoints, mileageKm), [checkpoints, mileageKm])
  const existing = useMemo(() => new Set(existingItems.map((text) => String(text || '').trim().toLowerCase())), [existingItems])

  if (!carModelId || !mileageKm) return null
  if (loading) return <div className="rounded-2xl border border-white/10 bg-white/[.03] p-3 text-xs text-slate-500">Loading service schedule…</div>
  if (error) return <div className="rounded-2xl border border-red-400/20 bg-red-500/10 p-3 text-xs text-red-200">{error}</div>
  if (!checkpoints.length) return <div className="rounded-2xl border border-white/10 bg-white/[.03] p-3 text-xs text-slate-500">No service schedule for this car model yet.</div>
  if (!suggestion) return null

  const { current, next, estimated } = suggestion
  const pending = current.items.filter((item) => !existing.has(item.toLowerCase()))
  return <div className="grid min-w-0 gap-3 rounded-2xl border border-electric/20 bg-electric/[.06] p-4">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-electric"><Wrench size={14} /> Suggested service</div>
        <div className="mt-1 break-words text-lg font-black text-white">{checkpointLabel(current)}</div>
        <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-400"><Gauge size={13} /> Current mileage {formatKm(mileageKm)}</div>
      </div>
      {onAdd && pending.length > 0 && <button type="button" onClick={() => pending.forEach((item) => onAdd(item))} className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-electric px-3 text-xs font-bold text-ink hover:bg-white"><Plus size={14} /> Add all to work items</button>}
    </div>
    {estimated && <div className="rounded-xl bg-ember/15 px-3 py-2 text-xs text-ember">Estimate only: mileage is past the manufacturer schedule, so the cycle is repeated from the start. Check the car condition before suggesting.</div>}
    <div className="grid min-w-0 gap-1.5">
      {current.items.map((item) => {
        const added = existing.has(item.toLowerCase())
        return <div key={item} className="flex min-w-0 items-center justify-between gap-3 rounded-xl bg-white/[.04] px-3 py-2 text-sm">
          <span className="min-w-0 break-words text-slate-100">{item}</span>
          {onAdd && (added ? <span className="shrink-0 text-xs text-lime">Added</span> : <button type="button" onClick={() => onAdd(item)} className="shrink-0 rounded-lg px-2 py-1 text-xs font-bold text-electric hover:bg-electric/10">+ Add</button>)}
        </div>
      })}
    </div>
    {next && <div className="break-words text-xs text-slate-400"><span className="font-semibold text-slate-300">Next: {checkpointLabel(next)}</span> · {next.items.join(', ')}</div>}
    <div className="text-[11px] text-slate-500">Based on the manufacturer service schedule (e.g. Proton ProCare). Items depend on car condition and driving style.</div>
  </div>
}
