import { useMemo, useState } from 'react'
import { CarFront, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import ConfirmDialog from './ConfirmDialog'
import { brandSuggestions, carModelFullName, carModelName, groupCarModels } from '../lib/carModels'

const inputClass = 'min-h-11 w-full min-w-0 max-w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20'

function Button({ children, variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-electric text-ink hover:bg-white',
    secondary: 'border border-white/10 bg-white/5 text-white hover:bg-white/10',
    danger: 'border border-red-400/25 bg-red-500/10 text-red-200 hover:bg-red-500/20',
  }
  return <button className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-4 text-sm font-semibold transition focus:outline-none focus:ring-2 focus:ring-electric/70 disabled:cursor-not-allowed disabled:opacity-50 ${styles[variant]} ${className}`} {...props}>{children}</button>
}

function Card({ children, className = '' }) {
  return <section className={`w-full min-w-0 max-w-full overflow-hidden rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow backdrop-blur sm:p-5 ${className}`}>{children}</section>
}

function Field({ label, hint, children }) {
  return <label className="grid gap-2 text-sm font-medium text-slate-200"><span>{label}</span>{children}{hint && <span className="text-xs font-normal text-slate-500">{hint}</span>}</label>
}

const blankModel = { brand: '', model: '', variant: '', notes: '', is_active: true, sort_order: 0 }

function CarModelForm({ initial, brands, onClose, onSave }) {
  const [form, setForm] = useState({ ...blankModel, ...initial, notes: initial?.notes || '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const isNew = !initial?.id
  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }))

  async function submit(event) {
    event.preventDefault()
    setError('')
    if (!form.brand.trim() || !form.model.trim()) { setError('Brand and model are required.'); return }
    setBusy(true)
    const result = await onSave({ ...form, sort_order: Number(form.sort_order) || 0 })
    setBusy(false)
    if (result?.error) setError(result.error)
    else onClose()
  }

  return <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/75 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="my-4 w-full max-w-lg rounded-[1.75rem] border border-white/10 bg-panel p-5 shadow-2xl sm:p-6">
      <div className="flex items-start justify-between gap-4"><div><div className="text-xs font-bold uppercase tracking-[.2em] text-electric">Car model</div><h2 className="mt-2 text-2xl font-black text-white">{isNew ? 'Add car model' : carModelFullName(initial)}</h2></div><button type="button" onClick={onClose} className="rounded-xl p-2 text-slate-500 hover:bg-white/5 hover:text-white"><X size={18} /></button></div>
      <form onSubmit={submit} className="mt-6 grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Brand"><input required list="car-models-page-brands" value={form.brand} onChange={set('brand')} placeholder="Example: Perodua" className={inputClass} /><datalist id="car-models-page-brands">{brands.map((brand) => <option key={brand} value={brand} />)}</datalist></Field>
          <Field label="Model"><input required value={form.model} onChange={set('model')} placeholder="Example: Myvi" className={inputClass} /></Field>
        </div>
        <Field label="Variant / engine" hint="Optional. Don't repeat the model name, e.g. write CVT, not EXORA CVT."><input value={form.variant} onChange={set('variant')} placeholder="Example: 1.5 AV" className={inputClass} /></Field>
        <Field label="Notes for staff" hint="Shown in small text in the job card dropdown."><textarea rows="3" value={form.notes} onChange={set('notes')} placeholder="Example: 3 cylinder, timing belt, 7DCT" className="w-full resize-none rounded-2xl border border-white/10 bg-ink/60 p-3.5 text-sm text-white outline-none focus:border-electric/70" /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Sort order" hint="Lower numbers appear first within the same model."><input type="number" value={form.sort_order} onChange={set('sort_order')} className={inputClass} /></Field>
          <label className="flex items-center gap-3 self-center rounded-2xl border border-white/10 bg-white/[.03] p-3 text-sm text-slate-200"><input type="checkbox" checked={form.is_active} onChange={set('is_active')} className="h-5 w-5 accent-lime-400" /><span><span className="block font-semibold">Active</span><span className="block text-xs text-slate-500">Inactive models are hidden from the job card dropdown.</span></span></label>
        </div>
        {error && <div className="rounded-2xl border border-red-300/20 bg-red-400/10 p-3 text-sm text-red-100">{error}</div>}
        <div className="grid grid-cols-2 gap-2 pt-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : isNew ? 'Add model' : 'Save changes'}</Button></div>
      </form>
    </section>
  </div>
}

// Page admin sahaja: urus table car_models (tambah, edit, padam).
export default function CarModelsPage({ carModels = [], vehicles = [], onSave, onDelete }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('All')
  const [editing, setEditing] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const brands = useMemo(() => brandSuggestions(carModels), [carModels])
  const usage = useMemo(() => vehicles.reduce((all, vehicle) => vehicle.car_model_id ? { ...all, [vehicle.car_model_id]: (all[vehicle.car_model_id] || 0) + 1 } : all, {}), [vehicles])
  const filtered = useMemo(() => carModels.filter((item) => status === 'All' || (status === 'Active' ? item.is_active !== false : item.is_active === false)).map((item) => ({ ...item, is_active: true, _active: item.is_active !== false })), [carModels, status])
  const groups = useMemo(() => groupCarModels(filtered, query), [filtered, query])
  const total = groups.reduce((sum, brand) => sum + brand.models.reduce((count, model) => count + model.items.length, 0), 0)
  const deletingCount = deleting ? usage[deleting.id] || 0 : 0

  async function confirmDelete() {
    setBusy(true)
    setError('')
    const result = await onDelete(deleting)
    setBusy(false)
    if (result?.error) setError(result.error)
    setDeleting(null)
  }

  return <div className="grid min-w-0 gap-5">
    <Card>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-4"><div className="min-w-0"><span className="inline-flex items-center rounded-full bg-electric/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-electric">Admin</span><h2 className="mt-3 text-2xl font-black text-white">Car Models</h2><p className="mt-1 max-w-2xl text-sm text-slate-500">Verified car models used in the job card dropdown. Staff can add new models from a job card, but only admins can edit or delete them.</p></div><Button onClick={() => setEditing({ ...blankModel })}><Plus size={16} /> Add model</Button></div>
      <div className="mt-5 grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]"><div className="relative min-w-0"><Search className="absolute left-3 top-3.5 text-slate-500" size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search brand, model, variant or notes" className={`${inputClass} pl-10`} /></div><select value={status} onChange={(event) => setStatus(event.target.value)} className={inputClass}><option>All</option><option>Active</option><option>Inactive</option></select></div>
      {error && <div className="mt-4 rounded-2xl border border-red-300/20 bg-red-400/10 p-3 text-sm text-red-100">{error}</div>}
    </Card>
    <Card>
      <div className="mb-4 flex items-center justify-between gap-3"><div><h3 className="font-bold text-white">Model list</h3><p className="mt-1 text-xs text-slate-500">{total} models</p></div><CarFront className="text-electric" size={20} /></div>
      <div className="grid min-w-0 gap-5">
        {groups.map((brand) => <div key={brand.brand} className="min-w-0">
          <div className="mb-2 text-xs font-black uppercase tracking-[.18em] text-electric">{brand.brand}</div>
          <div className="grid min-w-0 gap-2">
            {brand.models.flatMap((model) => model.items).map((item) => {
              const original = carModels.find((row) => row.id === item.id)
              const count = usage[item.id] || 0
              return <div key={item.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-white/10 bg-white/[.03] p-3">
                <div className="min-w-0"><div className="flex min-w-0 flex-wrap items-center gap-2"><span className="break-words font-semibold text-white">{carModelName(item)}</span>{!item._active && <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-300">Inactive</span>}</div>{item.notes && <div className="mt-1 break-words text-xs text-slate-400">{item.notes}</div>}<div className="mt-1 text-xs text-slate-500">{count} {count === 1 ? 'vehicle' : 'vehicles'}</div></div>
                <div className="flex shrink-0 gap-1"><button type="button" aria-label="Edit model" onClick={() => setEditing(original)} className="grid h-10 w-10 place-items-center rounded-xl text-slate-300 hover:bg-white/5 hover:text-white"><Pencil size={16} /></button><button type="button" aria-label="Delete model" onClick={() => setDeleting(original)} className="grid h-10 w-10 place-items-center rounded-xl text-slate-500 hover:bg-red-500/10 hover:text-red-200"><Trash2 size={16} /></button></div>
              </div>
            })}
          </div>
        </div>)}
        {!groups.length && <div className="rounded-2xl border border-dashed border-white/10 py-10 text-center text-sm text-slate-500">No car models match.</div>}
      </div>
    </Card>
    {editing && <CarModelForm initial={editing} brands={brands} onClose={() => setEditing(null)} onSave={onSave} />}
    <ConfirmDialog
      open={Boolean(deleting)}
      busy={busy}
      title="Delete car model?"
      message={<>Delete <b className="text-white">{carModelFullName(deleting)}</b>?{deletingCount > 0 ? <> {deletingCount} {deletingCount === 1 ? 'vehicle uses' : 'vehicles use'} this model and will go back to <b className="text-white">not set</b>. To keep them, untick Active instead.</> : ' No vehicles use this model.'}</>}
      confirmLabel="Delete"
      cancelLabel="Cancel"
      onCancel={() => setDeleting(null)}
      onConfirm={confirmDelete}
    />
  </div>
}
