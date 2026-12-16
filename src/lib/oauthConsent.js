// Halaman consent OAuth (Supabase OAuth 2.1 Server) untuk connector MCP Claude / ChatGPT.
// Laluan mesti sama dengan "Authorization Path" di Supabase Dashboard > Authentication > OAuth Server.
export const OAUTH_CONSENT_PATH = '/oauth/consent'

export function isOAuthConsentPath(pathname = '') {
  return pathname.replace(/\/+$/, '') === OAUTH_CONSENT_PATH
}

/** authorization_id dari query string; '' jika tiada / bentuk pelik. */
export function readAuthorizationId(search = '') {
  const value = new URLSearchParams(search).get('authorization_id') || ''
  return /^[A-Za-z0-9._~-]{1,200}$/.test(value) ? value : ''
}

const SCOPE_LABELS = {
  openid: 'Confirm who you are',
  email: 'See your email address',
  profile: 'See your name',
  phone: 'See your phone number',
}

/** Senarai scope yang boleh dibaca manusia (scope = string dipisah ruang). */
export function describeScopes(scope = '') {
  return String(scope).split(/\s+/).filter(Boolean).map((key) => ({ key, label: SCOPE_LABELS[key] || key }))
}

/** Hanya redirect ke URL http(s) mutlak (elak javascript: dll). */
export function safeRedirectUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : ''
  } catch {
    return ''
  }
}

/** Hos redirect_uri untuk dipapar kepada staff ("akan kembali ke claude.ai"). */
export function redirectHost(value) {
  try { return new URL(value).host } catch { return '' }
}
