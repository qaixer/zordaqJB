import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeScopes, isOAuthConsentPath, readAuthorizationId, redirectHost, safeRedirectUrl } from './oauthConsent.js'

test('isOAuthConsentPath', () => {
  assert.equal(isOAuthConsentPath('/oauth/consent'), true)
  assert.equal(isOAuthConsentPath('/oauth/consent/'), true)
  assert.equal(isOAuthConsentPath('/'), false)
})

test('readAuthorizationId', () => {
  assert.equal(readAuthorizationId('?authorization_id=abc-123'), 'abc-123')
  assert.equal(readAuthorizationId('?authorization_id=<script>'), '')
  assert.equal(readAuthorizationId(''), '')
})

test('describeScopes', () => {
  assert.deepEqual(describeScopes('openid email custom'), [
    { key: 'openid', label: 'Confirm who you are' },
    { key: 'email', label: 'See your email address' },
    { key: 'custom', label: 'custom' },
  ])
  assert.deepEqual(describeScopes(''), [])
})

test('safeRedirectUrl & redirectHost', () => {
  assert.equal(safeRedirectUrl('https://claude.ai/api/mcp/auth_callback?code=1'), 'https://claude.ai/api/mcp/auth_callback?code=1')
  assert.equal(safeRedirectUrl('javascript:alert(1)'), '')
  assert.equal(safeRedirectUrl('not a url'), '')
  assert.equal(redirectHost('https://chatgpt.com/connector_platform_oauth_redirect'), 'chatgpt.com')
})
