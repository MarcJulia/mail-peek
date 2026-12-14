import { getSettings } from './lib/settings.js';
import { avatarColor, h, iconButton, relativeTime, send } from './lib/ui.js';

const $list = document.getElementById('list');
const $reader = document.getElementById('reader');
const $status = document.getElementById('status');
const $toast = document.getElementById('toast');

let settings;
let connected = new Set();
let expired = new Set();
let reading = null; // { account, mail } while the reader is open

// ---- helpers -----------------------------------------------------------------

let toastTimer;
function toast(text) {
  $toast.textContent = text;
  $toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $toast.hidden = true; }, 4000);
}

async function run(fn) {
  try { return await fn(); } catch (e) { toast(e.message || String(e)); return undefined; }
}

async function loadConnected() {
  const { tokens = {} } = await chrome.storage.local.get('tokens');
  // Expired accounts count as not connected for actions until they are reconnected.
  connected = new Set(Object.keys(tokens).filter((e) => !tokens[e].expired));
  expired = new Set(Object.keys(tokens).filter((e) => tokens[e].expired));
}

function openInGmail(account, hash) {
  send({ type: 'open', index: account.index, hash }).then(() => window.close(), (e) => toast(e.message));
}

// ---- header --------------------------------------------------------------------

const $refresh = iconButton('refresh', 'Check now', () => refresh());
document.getElementById('header-actions').append(
  $refresh,
  iconButton('settings', 'Options', () => chrome.runtime.openOptionsPage()),
);

async function refresh() {
  $refresh.classList.add('spin');
  await run(() => send({ type: 'check' }));
  $refresh.classList.remove('spin');
}

// ---- list view -----------------------------------------------------------------

function renderStatus(state) {
  const when = state.checkedAt ? `Checked ${new Date(state.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Checking…';
  $status.replaceChildren(h('span', {},
    when,
    state.error && state.error !== 'signed-out' ? h('span', { class: 'error' }, ` · ${state.error}`) : null,
  ));
}

function renderList(state) {
  renderStatus(state);
  if (reading) return;

  if (state.error === 'signed-out') {
    $list.replaceChildren(h('div', { class: 'empty' },
      h('div', { class: 'big' }, 'You are not signed in to Gmail'),
      'Sign in to Gmail in this browser and Mail Peek will pick up your accounts.',
      h('br'),
      h('button', {
        class: 'primary',
        onclick: () => chrome.tabs.create({ url: 'https://accounts.google.com/ServiceLogin?service=mail&continue=https://mail.google.com/mail/' }),
      }, 'Sign in'),
    ));
    return;
  }
  if (!state.accounts.length) {
    $list.replaceChildren(h('div', { class: 'loading' }, 'Checking…'));
    return;
  }
  $list.replaceChildren(...state.accounts.flatMap((acc) => [accountHead(acc), ...accountBody(acc)]));
}

function accountHead(acc) {
  const isConnected = connected.has(acc.email);
  return h('div', { class: 'account-head' },
    h('span', { class: 'email', title: acc.email }, acc.email),
    acc.count ? h('span', { class: 'count' }, String(acc.count)) : null,
    h('span', { class: 'spacer' }),
    isConnected ? null : h('button', {
      class: `connect-link${expired.has(acc.email) ? ' warn' : ''}`,
      title: expired.has(acc.email)
        ? 'Google ended access for this account. Click to sign in again.'
        : 'Connect this account to the Gmail API to read, archive and delete from here',
      onclick: () => (!settings.clientId ? chrome.runtime.openOptionsPage() : run(() => send({ type: 'connect', email: acc.email }).then(async () => { await loadConnected(); renderList(await currentState()); }))),
    }, expired.has(acc.email) ? 'Reconnect' : 'Enable actions'),
    isConnected && acc.count ? iconButton('checkAll', 'Mark all as read', () => {
      if (confirm(`Mark all ${acc.count} unread emails in ${acc.email} as read?`)) run(() => send({ type: 'markAll', email: acc.email }));
    }) : null,
    iconButton('compose', 'Compose', () => openInGmail(acc, 'inbox?compose=new')),
    iconButton('inbox', 'Open Gmail', () => openInGmail(acc, 'inbox')),
  );
}

function accountBody(acc) {
  if (!acc.mails.length) return [h('div', { class: 'empty' }, 'No unread mail 🎉')];
  const rows = acc.mails.map((mail) => mailRow(acc, mail));
  if (acc.count > acc.mails.length) {
    rows.push(h('div', { class: 'empty' },
      h('button', { class: 'connect-link', onclick: () => openInGmail(acc, 'inbox') }, `${acc.count - acc.mails.length} more in Gmail`)));
  }
  return rows;
}

function mailRow(acc, mail) {
  const sender = mail.from.name || mail.from.email || '(unknown)';
  const isConnected = connected.has(acc.email);
  let row;
  const act = (action) => (e) => {
    e.stopPropagation();
    row.classList.add('leaving');
    run(() => send({ type: 'action', email: acc.email, id: mail.id, action }))
      .then((r) => { if (!r) row.classList.remove('leaving'); });
  };
  const tools = isConnected
    ? [
      iconButton('read', 'Mark as read', act('read')),
      iconButton('archive', 'Archive', act('archive')),
      iconButton('spam', 'Report spam', act('spam'), 'danger'),
      iconButton('trash', 'Delete', act('trash'), 'danger'),
    ]
    : [iconButton('open', 'Open in Gmail', (e) => { e.stopPropagation(); openInGmail(acc, `inbox/${mail.id}`); })];

  row = h('div', {
    class: 'mail',
    tabindex: '0',
    title: mail.from.email,
    onclick: () => (isConnected && settings.previewInPopup ? openReader(acc, mail) : openInGmail(acc, `inbox/${mail.id}`)),
    onkeydown: (e) => { if (e.key === 'Enter') row.click(); },
  },
  h('div', { class: 'avatar', style: `background:${avatarColor(mail.from.email || sender)}` }, sender.trim()[0]?.toUpperCase() || '?'),
  h('div', { class: 'body' },
    h('div', { class: 'top' }, h('span', { class: 'from' }, sender), h('span', { class: 'time' }, relativeTime(mail.date))),
    h('div', { class: 'subject' }, mail.subject || '(no subject)'),
    h('div', { class: 'snippet' }, mail.snippet),
  ),
  h('div', { class: 'tools' }, tools));
  return row;
}

// ---- reader view ---------------------------------------------------------------

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function emailDocument(msg) {
  const body = msg.html || `<pre>${escapeHtml(msg.text || '(empty message)')
    .replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)}</pre>`;
  return `<!doctype html><meta charset="utf-8"><base target="_blank">
<style>
  html,body{margin:0;background:#fff;color:#222}
  body{padding:12px 14px;font:14px/1.45 system-ui,sans-serif;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  pre{white-space:pre-wrap;font:inherit;margin:0}
  table{max-width:100%}
</style>${body}`;
}

async function openReader(acc, mail) {
  reading = { acc, mail };
  document.body.classList.add('reading');
  $list.hidden = true;
  $reader.hidden = false;
  $reader.replaceChildren(readerBar(acc, mail), h('div', { class: 'loading' }, 'Loading…'));

  const r = await run(() => send({ type: 'message', email: acc.email, id: mail.id }));
  if (!r || reading?.mail !== mail) return;
  const msg = r.message;
  const iframe = h('iframe', { sandbox: 'allow-popups allow-popups-to-escape-sandbox', referrerpolicy: 'no-referrer' });
  iframe.srcdoc = emailDocument(msg);
  $reader.replaceChildren(
    readerBar(acc, mail, msg),
    h('div', { class: 'reader-meta' },
      h('div', { class: 'subject' }, msg.subject || '(no subject)'),
      h('div', { class: 'line', title: msg.from }, `From: ${msg.from}`),
      h('div', { class: 'line', title: msg.to }, `To: ${msg.to}`),
      msg.cc ? h('div', { class: 'line', title: msg.cc }, `Cc: ${msg.cc}`) : null,
      h('div', { class: 'line' }, new Date(msg.date).toLocaleString()),
      msg.attachments.length
        ? h('div', { class: 'attachments' }, `📎 ${msg.attachments.map((a) => a.name).join(', ')}`)
        : null,
    ),
    iframe,
  );
  if (settings.markReadOnPreview && msg.labelIds.includes('UNREAD')) {
    run(() => send({ type: 'action', email: acc.email, id: mail.id, action: 'read' }));
  }
}

function readerBar(acc, mail, msg) {
  const act = (action) => () => run(() => send({ type: 'action', email: acc.email, id: mail.id, action }).then(closeReader));
  const threadHash = `inbox/${msg?.threadId || mail.id}`;
  return h('div', { class: 'bar' },
    iconButton('back', 'Back', closeReader),
    h('span', { class: 'spacer' }),
    iconButton('archive', 'Archive', act('archive')),
    iconButton('spam', 'Report spam', act('spam'), 'danger'),
    iconButton('trash', 'Delete', act('trash'), 'danger'),
    iconButton('read', 'Mark as unread', act('unread')),
    iconButton('star', 'Star', () => run(() => send({ type: 'action', email: acc.email, id: mail.id, action: 'star' }).then(() => toast('Starred')))),
    iconButton('open', 'Open in Gmail', () => openInGmail(acc, threadHash)),
  );
}

async function closeReader() {
  reading = null;
  document.body.classList.remove('reading');
  $reader.hidden = true;
  $reader.replaceChildren();
  $list.hidden = false;
  renderList(await currentState());
}

// ---- boot ------------------------------------------------------------------------

async function currentState() {
  return (await chrome.storage.local.get('state')).state || { accounts: [], checkedAt: 0, error: null };
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  if (changes.tokens) await loadConnected();
  if (changes.state || changes.tokens) renderList(await currentState());
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && reading) { e.preventDefault(); closeReader(); }
});

settings = await getSettings();
await loadConnected();
renderList(await currentState());
refresh();

// keep relative times fresh while the popup is open
setInterval(async () => { if (!reading) renderList(await currentState()); }, 60_000);
