import { supabase } from './supabase'
import { isDefinitive } from './diagWeb'

export async function callDiag(action, params = {}) {
  const { data, error } = await supabase.functions.invoke('diag-web', { body: { action, ...params } })
  if (!error) return data
  const response = error.context
  const body = typeof response?.json === 'function' ? await response.json().catch(() => null) : null
  const failure = new Error(body?.error || 'Could not reach the server. Check your connection and try again.')
  failure.code = body?.code
  failure.definitive = isDefinitive(response?.status, body?.code)
  throw failure
}
