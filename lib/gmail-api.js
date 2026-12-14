// Optional Gmail API access (per account) for actions and full previews.
//
// Two ways to sign in, both through chrome.identity.launchWebAuthFlow:
// - With a client secret (recommended): authorization-code flow with PKCE and a
//   refresh token. Renewal is a plain POST to Google and keeps working until the
//   grant is revoked, independent of the browser's Google cookies.
// - Client ID only: implicit flow. Tokens last an hour and are renewed by
//   silently replaying the sign-in, which fails whenever Google wants any
//   interaction, so accounts need reconnecting now and then.
import { getSettings, unreadQuery } from './settings.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const RETRY_EXPIRED_MS = 30 * 60_000;

export class NotConnectedError extends Error {}
class TransientError extends Error {}
class RevokedError extends Error {}

async function loadTokens() {
  return (await chrome.storage.local.get('tokens')).tokens || {};
}

async function saveToken(email, tok) {
  const tokens = await loadTokens();
  if (tok) tokens[email] = tok; else delete tokens[email];
  await chrome.storage.local.set({ tokens });
}

export async function connectedEmails() {
  return Object.keys(await loadTokens());
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

async function tokenRequest(fields) {
  let res;
  try {
    res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams(fields) });
  } catch (e) {
    throw new TransientError(`Could not reach Google: ${e.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  // invalid_grant = the refresh token was revoked or has expired: a real sign-out.
  if (data.error === 'invalid_grant') throw new RevokedError(data.error_description || 'invalid_grant');
  if (res.status >= 500) throw new TransientError(`Google returned HTTP ${res.status}`);
  throw new Error(`Google token error: ${data.error_description || data.error || res.status}`);
}

async function profileEmail(token) {
  const res = await fetch(`${API}/profile`, { headers: { Authorization: `Bearer ${token}` } });
  const actual = res.ok ? (await res.json()).emailAddress : '';
  if (!actual) throw new Error('Could not read the Gmail profile for that token.');
  return actual;
}

const expiresAt = (seconds) => Date.now() + (Number(seconds) || 3600) * 1000 - 60_000;

/** Interactive sign-in (or, without a client secret, a silent implicit renewal). */
export async function authorize(email, interactive = true) {
  const { clientId, clientSecret } = await getSettings();
  if (!clientId) throw new Error('Set an OAuth client ID in the options page first.');
  const useCode = Boolean(clientSecret) && interactive;
  const redirectUri = chrome.identity.getRedirectURL();
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: SCOPE, include_granted_scopes: 'true' });
  if (email) params.set('login_hint', email);

  let challenge;
  if (useCode) {
    challenge = await pkce();
    params.set('response_type', 'code');
    params.set('access_type', 'offline');
    params.set('prompt', email ? 'consent' : 'consent select_account'); // consent → Google always returns a refresh token
    params.set('code_challenge', challenge.challenge);
    params.set('code_challenge_method', 'S256');
  } else {
    params.set('response_type', 'token');
    if (!interactive) params.set('prompt', 'none');
    else if (!email) params.set('prompt', 'select_account');
  }

  let redirect;
  try {
    redirect = await chrome.identity.launchWebAuthFlow({
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params}`,
      interactive,
      ...(interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 15_000 }),
    });
  } catch (e) {
    // "could not be loaded" = offline or Google unreachable; anything else in a silent run means Google wants interaction.
    if (!interactive && (!navigator.onLine || /could not be loaded/i.test(e.message))) throw new TransientError(e.message);
    throw e;
  }
  const url = new URL(redirect);
  const result = useCode ? url.searchParams : new URLSearchParams(url.hash.slice(1));
  if (result.get('error')) throw new Error(`Google sign-in failed: ${result.get('error')}`);

  let tok;
  if (useCode) {
    const data = await tokenRequest({
      grant_type: 'authorization_code',
      code: result.get('code'),
      code_verifier: challenge.verifier,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
    });
    tok = { token: data.access_token, exp: expiresAt(data.expires_in), refresh: data.refresh_token };
  } else {
    tok = { token: result.get('access_token'), exp: expiresAt(result.get('expires_in')) };
  }

  const actual = await profileEmail(tok.token);
  if (email && actual.toLowerCase() !== email.toLowerCase()) {
    throw new Error(`You signed in as ${actual}, expected ${email}.`);
  }
  const old = (await loadTokens())[actual];
  if (!tok.refresh && old?.refresh) tok.refresh = old.refresh; // keep a refresh token across silent renewals
  await saveToken(actual, tok);
  return actual;
}

export async function disconnect(email) {
  const tok = (await loadTokens())[email];
  await saveToken(email, null);
  const revoke = tok?.refresh || tok?.token;
  if (revoke) fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(revoke)}`, { method: 'POST' }).catch(() => {});
}

async function markExpired(email, tok) {
  await saveToken(email, { ...tok, expired: true, expiredAt: Date.now() });
  if (tok.expired) return; // already told the user
  chrome.notifications?.create(`reconnect|${email}`, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: 'Mail Peek needs you to reconnect',
    message: `Google ended access for ${email}. Click to reconnect it.`,
    requireInteraction: true,
  });
}

async function renew(email, tok) {
  if (tok.refresh) {
    const { clientId, clientSecret } = await getSettings();
    const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh, client_id: clientId, client_secret: clientSecret });
    await saveToken(email, { token: data.access_token, exp: expiresAt(data.expires_in), refresh: data.refresh_token || tok.refresh });
  } else {
    await authorize(email, false);
  }
}

const renewing = new Map(); // email → in-flight renewal, so parallel calls share one

async function getToken(email, forceRefresh) {
  const tok = (await loadTokens())[email];
  if (!tok) throw new NotConnectedError(`${email} is not connected to the Gmail API.`);
  if (!forceRefresh && !tok.expired && tok.exp > Date.now()) return tok.token;
  const expiredMsg = `Access for ${email} expired. Click Reconnect next to it in the popup or the options page.`;
  // After a real failure, only retry every 30 minutes instead of on every check.
  if (tok.expired && Date.now() - (tok.expiredAt || 0) < RETRY_EXPIRED_MS) throw new Error(expiredMsg);

  if (!renewing.has(email)) {
    renewing.set(email, renew(email, tok).finally(() => renewing.delete(email)));
  }
  try {
    await renewing.get(email);
  } catch (e) {
    if (e instanceof TransientError) throw new Error(`Could not renew access for ${email} right now (${e.message}). Will retry.`);
    await markExpired(email, tok);
    throw new Error(expiredMsg);
  }
  return (await loadTokens())[email].token;
}

async function call(email, path, { method = 'GET', body } = {}) {
  for (let attempt = 0; ; attempt++) {
    const token = await getToken(email, attempt > 0);
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (res.status === 401 && attempt === 0) continue;
    if (!res.ok) throw new Error(`Gmail API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.status === 204 ? null : res.json().catch(() => null);
  }
}

export const modify = (email, id, addLabelIds = [], removeLabelIds = []) =>
  call(email, `/messages/${id}/modify`, { method: 'POST', body: { addLabelIds, removeLabelIds } });

export const trash = (email, id) => call(email, `/messages/${id}/trash`, { method: 'POST' });

export async function markAllRead(email, label) {
  const q = encodeURIComponent(unreadQuery(label));
  let pageToken = '';
  do {
    const page = await call(email, `/messages?q=${q}&maxResults=500${pageToken ? `&pageToken=${pageToken}` : ''}`);
    const ids = (page.messages || []).map((m) => m.id);
    if (ids.length) {
      await call(email, '/messages/batchModify', { method: 'POST', body: { ids, removeLabelIds: ['UNREAD'] } });
    }
    pageToken = page.nextPageToken || '';
  } while (pageToken);
}

function parseFrom(value = '') {
  const m = value.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim(), email: m[2].trim() } : { name: '', email: value.trim() };
}

/**
 * Unread list for accounts whose Atom feed is unavailable (it answers 401 for
 * some accounts). Same shape as a parsed feed. `cache` maps id → mail from the
 * previous check so only new messages are fetched.
 */
export async function listUnread(email, label, cache = new Map()) {
  const q = encodeURIComponent(unreadQuery(label));
  const [page, inbox] = await Promise.all([
    call(email, `/messages?q=${q}&maxResults=20`),
    label === '' ? call(email, '/labels/INBOX') : null,
  ]);
  const ids = (page.messages || []).map((m) => m.id);
  const mails = await Promise.all(ids.map(async (id) => {
    if (cache.has(id)) return cache.get(id);
    const m = await call(email, `/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`);
    const hdr = headerMap(m.payload?.headers);
    return {
      id,
      subject: hdr.subject || '',
      snippet: decodeHtmlEntities(m.snippet || ''),
      date: Number(m.internalDate) || 0,
      from: parseFrom(hdr.from),
    };
  }));
  const count = inbox ? inbox.threadsUnread ?? inbox.messagesUnread ?? ids.length : page.resultSizeEstimate ?? ids.length;
  return { email, count, mails };
}

function decodeHtmlEntities(s) {
  return s.replace(/&(#\d+|amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]
    ?? (e[0] === '#' ? String.fromCodePoint(Number(e.slice(1))) : m));
}

function decodeBody(data, charset) {
  if (!data) return '';
  const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

function headerMap(headers = []) {
  return Object.fromEntries(headers.map((h) => [h.name.toLowerCase(), h.value]));
}

export async function getMessage(email, id) {
  const m = await call(email, `/messages/${id}?format=full`);
  let html = '';
  let text = '';
  const attachments = [];
  (function walk(part) {
    if (part.parts) { part.parts.forEach(walk); return; }
    const charset = (headerMap(part.headers)['content-type'] || '').match(/charset="?([^";\s]+)/i)?.[1];
    if (part.filename) attachments.push({ name: part.filename, size: part.body?.size || 0 });
    else if (part.mimeType === 'text/html' && !html) html = decodeBody(part.body?.data, charset);
    else if (part.mimeType === 'text/plain' && !text) text = decodeBody(part.body?.data, charset);
  })(m.payload);
  const h = headerMap(m.payload.headers);
  return {
    id: m.id,
    threadId: m.threadId,
    labelIds: m.labelIds || [],
    subject: h.subject || '',
    from: h.from || '',
    to: h.to || '',
    cc: h.cc || '',
    date: Number(m.internalDate) || Date.parse(h.date) || 0,
    html,
    text,
    attachments,
  };
}
