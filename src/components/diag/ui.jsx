import { useEffect, useState } from 'react'
import { readDemo, writeDemo } from '../../lib/supabase'

export const inputClass = 'min-h-11 w-full min-w-0 max-w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20 disabled:opacity-60'
export const textareaClass = 'w-full min-w-0 max-w-full resize-y rounded-2xl border border-white/10 bg-ink/60 p-3.5 text-sm leading-6 text-white outline-none placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20 disabled:opacity-60'
export const wrapClass = 'whitespace-pre-wrap break-words [overflow-wrap:anywhere]'

export function Button({ children, variant = 'primary', className = '', type = 'button', ...props }) {
  const styles = {
    primary: 'bg-electric text-ink hover:bg-white',
    secondary: 'border border-white/10 bg-white/5 text-white hover:bg-white/10',
    danger: 'border border-red-400/25 bg-red-500/10 text-red-200 hover:bg-red-500/20',
  }
  return <button type={type} className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-3.5 text-sm font-semibold transition focus:outline-none focus:ring-2 focus:ring-electric/70 disabled:cursor-not-allowed disabled:opacity-50 ${styles[variant]} ${className}`} {...props}>{children}</button>
}

export function Badge({ children, tone = 'neutral' }) {
  const tones = { neutral: 'bg-white/10 text-slate-200', green: 'bg-lime/15 text-lime', amber: 'bg-ember/15 text-ember', red: 'bg-red-400/15 text-red-200', blue: 'bg-electric/15 text-electric' }
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ${tones[tone]}`}>{children}</span>
}

export function Panel({ title, action, children, className = '' }) {
  return <section className={`w-full min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 ${className}`}>
    {(title || action) && <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-white">{title}</h3>{action}</div>}
    {children}
  </section>
}

export function Field({ label, hint, children }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium text-slate-200"><span>{label}</span>{children}{hint && <span className="text-xs font-normal text-slate-500">{hint}</span>}</label>
}

export function Notice({ tone = 'amber', children }) {
  const tones = { amber: 'border-ember/25 bg-ember/10 text-ember', red: 'border-red-300/20 bg-red-400/10 text-red-100', blue: 'border-electric/20 bg-electric/10 text-electric' }
  return <div role="status" className={`rounded-xl border px-3 py-2 text-sm ${tones[tone]} ${wrapClass}`}>{children}</div>
}

// Draf disimpan dalam browser: app reload sendiri bila ada versi baru.
export function useDraft(caseId) {
  const key = `diag-draft:${caseId}`
  const [draft, setDraft] = useState(() => readDemo(key, {}))
  useEffect(() => {
    try { writeDemo(key, draft) } catch { /* storan penuh: draf kekal dalam memori */ }
  }, [key, draft])
  // undefined = buang entri
  const set = (name, value) => setDraft((current) => {
    const next = { ...current, [name]: value }
    if (value === undefined) delete next[name]
    return next
  })
  return [draft, set]
}
