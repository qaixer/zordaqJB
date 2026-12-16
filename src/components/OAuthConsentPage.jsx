import { useEffect, useState } from 'react'
import { AlertCircle, Check, ShieldCheck, X } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { describeScopes, readAuthorizationId, redirectHost, safeRedirectUrl } from '../lib/oauthConsent'

// Skrin "Allow access" bila staff sambung Claude / ChatGPT (connector MCP workshop-mcp).
// Supabase Auth hantar staff ke sini dengan ?authorization_id=... selepas login.
export default function OAuthConsentPage({ user, onDone }) {
  const [authorizationId] = useState(() => readAuthorizationId(window.location.search))
  const [details, setDetails] = useState(null)
  const [state, setState] = useState('loading') // loading | ready | busy | done | error
  const [error, setError] = useState('')

  useEffect(() => {
    if (!authorizationId) { setError('This link is missing its authorization code. Start the connection again from Claude or ChatGPT.'); setState('error'); return }
    let cancelled = false
    supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error: detailsError }) => {
      if (cancelled) return
      if (detailsError) { setError(detailsError.message || 'This request has expired. Start the connection again.'); setState('error'); return }
      if (data && !('authorization_id' in data)) { // sudah diluluskan sebelum ini
        const target = safeRedirectUrl(data.redirect_url)
        if (target) { setState('done'); window.location.assign(target); return }
      }
      setDetails(data)
      setState('ready')
    })
    return () => { cancelled = true }
  }, [authorizationId])

  async function decide(approve) {
    setState('busy'); setError('')
    const call = approve ? supabase.auth.oauth.approveAuthorization : supabase.auth.oauth.denyAuthorization
    const { data, error: decideError } = await call.call(supabase.auth.oauth, authorizationId, { skipBrowserRedirect: true })
    if (decideError) { setError(decideError.message || 'Could not save your answer. Try again.'); setState('ready'); return }
    const target = safeRedirectUrl(data?.redirect_url)
    setState('done')
    if (target) window.location.assign(target)
  }

  const clientName = details?.client?.name || details?.client?.client_name || 'An AI app'
  const host = redirectHost(details?.redirect_uri || details?.client?.redirect_uri || '')
  const scopes = describeScopes(details?.scope)

  return <main className="grid min-h-screen place-items-center bg-ink px-4 py-8 text-white">
    <div className="w-full max-w-lg rounded-[2rem] border border-white/10 bg-panel/90 p-6 shadow-2xl sm:p-10">
      <div className="flex items-center gap-3"><div className="grid h-11 w-11 place-items-center rounded-2xl bg-electric/15 text-electric"><ShieldCheck size={20} /></div><div className="text-xs font-bold uppercase tracking-[.3em] text-lime">Connect AI assistant</div></div>
      {state === 'loading' && <p className="mt-6 text-sm text-slate-400">Checking the request…</p>}
      {state === 'error' && <div className="mt-6 rounded-2xl border border-red-300/20 bg-red-400/10 px-3 py-3 text-sm text-red-100"><AlertCircle className="mr-2 inline" size={15} />{error}</div>}
      {state === 'done' && <p className="mt-6 text-sm text-slate-300">Done. Returning you to the app… You can close this tab if nothing happens.</p>}
      {(state === 'ready' || state === 'busy') && <>
        <h1 className="mt-5 text-2xl font-black">{clientName} wants to use your Zordaq workshop account</h1>
        <p className="mt-2 text-sm text-slate-400">Signed in as <span className="font-semibold text-white">{user.nickname || user.full_name}</span>{host ? <> · returns to <span className="font-semibold text-white">{host}</span></> : null}</p>
        <div className="mt-5 rounded-2xl border border-white/10 p-4 text-sm text-slate-300">
          <div className="font-bold text-white">It will be able to, as you:</div>
          <ul className="mt-2 grid gap-1.5">
            <li>• Read job cards, vehicle history and appointments</li>
            <li>• Read your attendance and leave{user.role === 'admin' ? ' (all staff, as admin)' : ''}</li>
            <li>• Change job card status, add appointments, apply for leave and clock in/out (marked "Via AI")</li>
          </ul>
          {scopes.length > 0 && <div className="mt-3 text-xs text-slate-500">Account details shared: {scopes.map((s) => s.label).join(', ')}</div>}
        </div>
        <p className="mt-3 text-xs text-slate-500">Every change is saved under your name in the audit log. Only allow apps you started connecting yourself.</p>
        {error && <div className="mt-4 rounded-2xl border border-red-300/20 bg-red-400/10 px-3 py-3 text-sm text-red-100">{error}</div>}
        <div className="mt-6 flex gap-2">
          <button type="button" disabled={state === 'busy'} onClick={() => decide(false)} className="flex flex-1 items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-sm font-bold text-slate-200 hover:bg-white/10 disabled:opacity-50"><X size={16} /> Deny</button>
          <button type="button" disabled={state === 'busy'} onClick={() => decide(true)} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-electric px-4 py-3 text-sm font-black text-ink hover:brightness-110 disabled:opacity-50"><Check size={16} /> {state === 'busy' ? 'Saving…' : 'Allow'}</button>
        </div>
      </>}
      {(state === 'error' || state === 'done') && <button type="button" onClick={onDone} className="mt-6 text-sm font-bold text-electric hover:text-white">Open the workshop app</button>}
    </div>
  </main>
}
