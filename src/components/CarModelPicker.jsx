import { useMemo, useState } from 'react'
import { CarFront, Check, Plus, Search, ShieldCheck, X } from 'lucide-react'
import ConfirmDialog from './ConfirmDialog'
import { brandSuggestions, carModelFullName, carModelName, findCarModel, groupCarModels } from '../lib/carModels'

const inputClass = 'min-h-11 w-full min-w-0 max-w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20'

// Picker berada dalam <form> job card: Enter dalam input picker tak boleh submit job card.
const stopEnter = (event) => { if (event.key === 'Enter') event.preventDefault() }

// Model kereta disahkan (vehicles.car_model_id).
// savedId = nilai yang sedang disimpan dalam vehicles; value = pilihan dalam borang.
export default function CarModelPicker({ carModels = [], value, savedId, onChange, onCreate }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(null)
  const [pendingId, setPendingId] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const current = findCarModel(carModels, value)
  const saved = findCarModel(carModels, savedId)
  const pending = findCarModel(carModels, pendingId)
  const groups = useMemo(() => groupCarModels(carModels, query, value), [carModels, query, value])
  const brands = useMemo(() => brandSuggestions(carModels), [carModels])

  function close() { setOpen(false); setQuery(''); setAdding(null); setError('') }

  function choose(id) {
    if (savedId && id !== savedId && id !== value) { setPendingId(id); return }
    onChange(id)
    close()
  }

  async function saveNew() {
    setError('')
    if (!adding.brand.trim() || !adding.model.trim()) { setError('Isi Jenama dan Model.'); return }
    setBusy(true)
    const result = await onCreate(adding)
    setBusy(false)
    if (result?.error) { setError(result.error); return }
    setAdding(null)
    choose(result.data.id)
  }

  const display = <div className="grid min-w-0 gap-1">
    <div className="flex min-w-0 items-center gap-2"><ShieldCheck size={16} className="shrink-0 text-lime" /><span className="min-w-0 break-words font-semibold text-white">{carModelFullName(current)}</span></div>
    {current?.notes && <span className="break-words text-xs text-slate-400">{current.notes}</span>}
    {saved && current && saved.id !== current.id && <span className="text-xs text-ember">Akan ditukar dari {carModelFullName(saved)} bila job card disimpan.</span>}
  </div>

  return <div className="grid min-w-0 gap-2">
    {!open && (current
      ? <div className="flex min-w-0 items-start justify-between gap-3 rounded-2xl border border-lime/25 bg-lime/5 p-3">{display}<button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-9 shrink-0 items-center rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-bold text-white hover:bg-white/10">Tukar</button></div>
      : <button type="button" onClick={() => setOpen(true)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl border border-dashed border-ember/40 bg-ember/5 px-3.5 text-left text-sm text-slate-300 hover:bg-ember/10"><span className="flex items-center gap-2"><CarFront size={16} className="text-ember" /> Pilih model kereta</span><span className="rounded-full bg-ember/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-ember">Belum ditetapkan</span></button>)}
    {open && <div className="grid min-w-0 gap-2 rounded-2xl border border-white/10 bg-ink/60 p-3">
      {!adding && <>
        <div className="flex min-w-0 items-center gap-2"><div className="relative min-w-0 flex-1"><Search className="absolute left-3 top-3.5 text-slate-500" size={16} /><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={stopEnter} placeholder="Cari model, cth: X70 1.5" className={`${inputClass} pl-9`} /></div><button type="button" aria-label="Tutup" onClick={close} className="rounded-xl p-2 text-slate-500 hover:bg-white/5"><X size={18} /></button></div>
        <div className="max-h-72 min-w-0 overflow-y-auto">
          {groups.map((brand) => <div key={brand.brand} className="mb-2"><div className="sticky top-0 bg-panel px-2 py-1 text-[11px] font-black uppercase tracking-[.15em] text-electric">{brand.brand}</div>
            {brand.models.map((model) => <div key={model.model} className="mb-1"><div className="px-2 pt-1 text-xs font-bold text-slate-500">{model.model}</div>
              {model.items.map((item) => <button type="button" key={item.id} onClick={() => choose(item.id)} className={`flex w-full min-w-0 items-start gap-2 rounded-xl px-3 py-2 text-left hover:bg-white/5 ${item.id === value ? 'bg-electric/10' : ''}`}><span className="min-w-0 flex-1"><span className="block break-words text-sm text-white">{carModelName(item)}</span>{item.notes && <span className="block break-words text-xs text-slate-500">{item.notes}</span>}</span>{item.id === value && <Check size={15} className="mt-0.5 shrink-0 text-electric" />}</button>)}
            </div>)}
          </div>)}
          {!groups.length && <p className="px-2 py-3 text-sm text-slate-500">Tiada model sepadan.</p>}
        </div>
        <button type="button" onClick={() => setAdding({ brand: '', model: query.trim(), variant: '' })} className="flex min-h-10 items-center gap-2 rounded-xl border border-white/10 px-3 text-sm font-semibold text-electric hover:bg-white/5"><Plus size={15} /> Tambah model baru</button>
      </>}
      {adding && <div className="grid min-w-0 gap-2">
        <div className="text-sm font-bold text-white">Tambah model baru</div>
        <input list="car-model-brands" value={adding.brand} onChange={(event) => setAdding((prev) => ({ ...prev, brand: event.target.value }))} onKeyDown={stopEnter} placeholder="Jenama, cth: Perodua" className={inputClass} />
        <datalist id="car-model-brands">{brands.map((brand) => <option key={brand} value={brand} />)}</datalist>
        <input value={adding.model} onChange={(event) => setAdding((prev) => ({ ...prev, model: event.target.value }))} onKeyDown={stopEnter} placeholder="Model, cth: Myvi" className={inputClass} />
        <input value={adding.variant} onChange={(event) => setAdding((prev) => ({ ...prev, variant: event.target.value }))} onKeyDown={stopEnter} placeholder="Variant / enjin (boleh kosong), cth: 1.5 AV" className={inputClass} />
        <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => { setAdding(null); setError('') }} className="inline-flex min-h-10 items-center justify-center rounded-xl border border-white/10 bg-white/5 px-3 text-sm font-semibold text-white hover:bg-white/10">Kembali</button><button type="button" disabled={busy} onClick={saveNew} className="inline-flex min-h-10 items-center justify-center rounded-xl bg-electric px-3 text-sm font-semibold text-ink hover:bg-white disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan model'}</button></div>
      </div>}
      {error && <div className="rounded-xl border border-red-300/20 bg-red-400/10 px-3 py-2 text-xs text-red-100">{error}</div>}
    </div>}
    <ConfirmDialog
      open={Boolean(pendingId)}
      title="Tukar model kereta?"
      message={<>Model sekarang: <b className="text-white">{carModelFullName(saved) || '—'}</b>. Tukar ke <b className="text-white">{carModelFullName(pending)}</b>?</>}
      confirmLabel="Tukar"
      cancelLabel="Batal"
      onCancel={() => setPendingId(null)}
      onConfirm={() => { onChange(pendingId); setPendingId(null); close() }}
    />
  </div>
}
