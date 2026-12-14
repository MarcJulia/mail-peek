import { DEFAULTS, getSettings } from './lib/settings.js';
import { h, send } from './lib/ui.js';
import { sortAccounts } from './lib/state.js';
const form = document.body;
const field = (name) => form.querySelector(`[name="${name}"]`);
const $saved = document.getElementById('saved');
const PRESETS = ['', '^iim', 'important'];

function flash(text) {
  $saved.textContent = text;
  setTimeout(() => { if ($saved.textContent === text) $saved.textContent = ''; }, 2500);
}

async function save(patch) {
  await chrome.storage.sync.set(patch);
  flash('Saved');
}

// ---- load ------------------------------------------------------------------

const s = await getSettings();
for (const key of Object.keys(DEFAULTS)) {
  const el = field(key);
  if (!el) continue;
  if (el.type === 'checkbox') el.checked = s[key];
  else el.value = String(s[key]);
}
const isPreset = PRESETS.includes(s.label);
field('labelPreset').value = isPreset ? s.label : 'custom';
field('customLabel').hidden = isPreset;
field('customLabel').value = isPreset ? '' : s.label;

// ---- save on change -----------------------------------------------------------

form.addEventListener('change', (e) => {
  const el = e.target;
  switch (el.name) {
    case 'pollMinutes': return save({ pollMinutes: Number(el.value) });
    case 'maxAccounts': return save({ maxAccounts: Math.min(10, Math.max(1, Number(el.value) || 1)) });
    case 'labelPreset': {
      const custom = el.value === 'custom';
      field('customLabel').hidden = !custom;
      if (custom) { field('customLabel').focus(); return undefined; }
      return save({ label: el.value });
    }
    case 'customLabel': return save({ label: el.value.trim() });
    case 'clientId': return save({ clientId: el.value.trim() });
    case 'clientSecret': return save({ clientSecret: el.value.trim() }).then(renderAccounts);
    case 'badgeColor': return save({ badgeColor: el.value });
    default:
      if (el.type === 'checkbox' && el.name in DEFAULTS) return save({ [el.name]: el.checked });
  }
  return undefined;
});

// ---- OAuth helpers ---------------------------------------------------------------

const redirect = chrome.identity.getRedirectURL();
document.getElementById('redirect').textContent = redirect;
document.getElementById('copy').onclick = async () => {
  await navigator.clipboard.writeText(redirect);
  flash('Redirect URI copied');
};

document.getElementById('connect-other').onclick = async (e) => {
  e.target.disabled = true;
  try {
    const { email } = await send({ type: 'connect' });
    flash(`Connected ${email}`);
  } catch (err) {
    flash(err.message);
  }
  e.target.disabled = false;
  renderAccounts();
};

document.getElementById('probe').onclick = async () => {
  const out = document.getElementById('probe-out');
  out.textContent = 'Checking…';
  // Run in the service worker: fetching from a tab makes Chrome show a
  // username/password dialog for slots that answer 401.
  const { rows } = await send({ type: 'probe' }).catch((e) => ({ rows: [{ index: '?', result: e.message }] }));
  out.textContent = rows.map((r) => `/mail/u/${r.index}  →  ${r.result}`).join('\n');
};

document.getElementById('test').onclick = () => send({ type: 'testNotification' }).catch((e) => flash(e.message));

async function moveAccount(emails, from, to) {
  if (to < 0 || to >= emails.length || from === to) return;
  const next = [...emails];
  next.splice(to, 0, ...next.splice(from, 1));
  await save({ accountOrder: next });
  renderAccounts();
}

let dragFrom = null;

async function renderAccounts() {
  const { state } = await chrome.storage.local.get('state');
  const { tokens = {} } = await chrome.storage.local.get('tokens');
  const { accountOrder, clientSecret } = await getSettings();
  const found = [...new Set([...(state?.accounts || []).map((a) => a.email), ...Object.keys(tokens)])];
  const emails = sortAccounts(found.map((email) => ({ email })), accountOrder).map((a) => a.email);
  const $acc = document.getElementById('accounts');
  if (!emails.length) {
    $acc.replaceChildren(h('p', { class: 'hint' }, 'No Gmail accounts found yet. Sign in to Gmail in this browser.'));
    return;
  }
  $acc.replaceChildren(...emails.map((email, i) => {
    const on = email in tokens;
    const isExpired = on && tokens[email].expired;
    const actionButton = (type, label, done) => {
      const b = h('button', {
        type: 'button',
        class: 'secondary',
        onclick: async () => {
          b.disabled = true;
          try {
            await send({ type, email });
            flash(`${done} ${email}`);
          } catch (e) {
            flash(e.message);
          }
          b.disabled = false;
          renderAccounts();
        },
      }, label);
      return b;
    };
    // Connected before a client secret was set: works, but still on hourly browser renewals.
    const shortLived = on && !isExpired && !tokens[email].refresh && clientSecret;
    const status = !on ? null
      : isExpired ? h('span', { class: 'badge-warn' }, 'access expired')
        : shortLived ? h('span', { class: 'badge-warn', title: 'Reconnect once to switch this account to long-lived access' }, 'reconnect once to stay connected')
          : h('span', { class: 'badge-ok' }, 'actions enabled');
    const buttons = !on ? [actionButton('connect', 'Connect', 'Connected')]
      : isExpired || shortLived ? [actionButton('connect', 'Reconnect', 'Reconnected'), actionButton('disconnect', 'Disconnect', 'Disconnected')]
        : [actionButton('disconnect', 'Disconnect', 'Disconnected')];
    const row = h('div', {
      class: 'account-row',
      draggable: 'true',
      ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; row.classList.add('dragging'); },
      ondragend: () => { row.classList.remove('dragging'); },
      ondragover: (e) => { e.preventDefault(); row.classList.add('drop-target'); },
      ondragleave: () => row.classList.remove('drop-target'),
      ondrop: (e) => { e.preventDefault(); row.classList.remove('drop-target'); if (dragFrom != null) moveAccount(emails, dragFrom, i); dragFrom = null; },
    },
    h('span', { class: 'grip', title: 'Drag to reorder', 'aria-hidden': 'true' }, '⋮⋮'),
    h('span', { class: 'order-btns' },
      h('button', { type: 'button', class: 'mini', title: 'Move up', 'aria-label': `Move ${email} up`, disabled: i === 0, onclick: () => moveAccount(emails, i, i - 1) }, '↑'),
      h('button', { type: 'button', class: 'mini', title: 'Move down', 'aria-label': `Move ${email} down`, disabled: i === emails.length - 1, onclick: () => moveAccount(emails, i, i + 1) }, '↓')),
    h('span', { class: 'email' }, email),
    status,
    buttons);
    return row;
  }));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.state || changes.tokens)) renderAccounts();
});
renderAccounts();
