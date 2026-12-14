import { discoverAccounts, probeSlots } from './lib/feed.js';
import { authorize, connectedEmails, disconnect, getMessage, listUnread } from './lib/gmail-api.js';
import { accountIndex, markAllRead, openGmail, performAction } from './lib/actions.js';
import { getSettings } from './lib/settings.js';
import { getState, setState, sortAccounts, updateBadge } from './lib/state.js';

const ALARM = 'check';
const MAX_SINGLE_NOTIFICATIONS = 3;

// ---- polling ---------------------------------------------------------------

async function schedule() {
  const { pollMinutes } = await getSettings();
  await chrome.alarms.create(ALARM, { periodInMinutes: Math.max(0.5, Number(pollMinutes) || 1) });
}

let running = null;
function check() {
  running ??= doCheck().finally(() => { running = null; });
  return running;
}

async function doCheck() {
  const settings = await getSettings();
  const prev = await getState();
  let accounts;
  let error = null;
  try {
    accounts = await discoverAccounts(settings);
    accounts.push(...await apiOnlyAccounts(accounts, prev, settings));
    if (!accounts.length) error = 'signed-out';
  } catch (e) {
    accounts = prev.accounts;
    error = e.message || String(e);
  }

  if (!error) {
    // `seen` is null right after install or a settings change: record without notifying.
    const { seen } = await chrome.storage.local.get('seen');
    const ids = accounts.flatMap((a) => a.mails.map((m) => m.id));
    if (seen && settings.notify) {
      const known = new Set(seen);
      const fresh = accounts.flatMap((a) => a.mails.filter((m) => !known.has(m.id)).map((mail) => ({ account: a, mail })));
      if (fresh.length) await notify(fresh, settings);
    }
    await chrome.storage.local.set({ seen: [...new Set([...ids, ...(seen || [])])].slice(0, 1000) });
  }

  const state = { accounts: sortAccounts(accounts, settings.accountOrder), checkedAt: Date.now(), error };
  await setState(state);
  return state;
}

// Connected accounts the Atom feed did not return (it answers 401 for some
// accounts) are read through the Gmail API instead. Gmail URLs accept the
// address in place of the /u/N number, so the email doubles as the index.
async function apiOnlyAccounts(feedAccounts, prev, settings) {
  const have = new Set(feedAccounts.map((a) => a.email.toLowerCase()));
  const missing = (await connectedEmails()).filter((e) => !have.has(e.toLowerCase()));
  const results = await Promise.all(missing.map(async (email) => {
    const cache = new Map((prev.accounts.find((a) => a.email === email)?.mails || []).map((m) => [m.id, m]));
    try {
      return { index: email, viaApi: true, ...await listUnread(email, settings.label, cache) };
    } catch (e) {
      console.warn(`Gmail API check failed for ${email}`, e);
      return prev.accounts.find((a) => a.email === email) || null;
    }
  }));
  return results.filter(Boolean);
}

// ---- notifications ---------------------------------------------------------

async function notify(fresh, settings) {
  const connected = new Set(await connectedEmails());
  for (const { account, mail } of fresh.slice(0, MAX_SINGLE_NOTIFICATIONS)) {
    chrome.notifications.create(`mail|${account.email}|${mail.id}`, {
      type: 'basic',
      iconUrl: 'icons/icon-128.png',
      title: mail.from.name || mail.from.email || 'New mail',
      message: mail.subject || '(no subject)',
      contextMessage: account.email,
      buttons: connected.has(account.email) ? [{ title: 'Mark as read' }, { title: 'Archive' }] : [{ title: 'Open' }],
      eventTime: mail.date || Date.now(),
      priority: 1,
    });
  }
  if (fresh.length > MAX_SINGLE_NOTIFICATIONS) {
    const rest = fresh.slice(MAX_SINGLE_NOTIFICATIONS);
    chrome.notifications.create(`summary|${rest[0].account.email}`, {
      type: 'list',
      iconUrl: 'icons/icon-128.png',
      title: `${rest.length} more new emails`,
      message: '',
      items: rest.slice(0, 5).map(({ mail }) => ({ title: mail.from.name || mail.from.email, message: mail.subject })),
      priority: 0,
    });
  }
  if (settings.sound) await playSound();
}

async function playSound() {
  try {
    const exists = (await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'] }))?.length;
    if (!exists) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['AUDIO_PLAYBACK'],
        justification: 'Play a chime when new mail arrives',
      });
    }
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'chime' });
  } catch (e) {
    console.warn('chime failed', e);
  }
}

chrome.notifications.onClicked.addListener(async (nid) => {
  const [kind, email, id] = nid.split('|');
  chrome.notifications.clear(nid);
  if (kind === 'reconnect') {
    try { await authorize(email, true); check(); } catch { chrome.runtime.openOptionsPage(); }
    return;
  }
  await openGmail(await accountIndex(email), kind === 'mail' ? `inbox/${id}` : 'inbox');
});

chrome.notifications.onButtonClicked.addListener(async (nid, button) => {
  const [, email, id] = nid.split('|');
  chrome.notifications.clear(nid);
  const connected = (await connectedEmails()).includes(email);
  try {
    if (!connected) await openGmail(await accountIndex(email), `inbox/${id}`);
    else await performAction(email, id, button === 0 ? 'read' : 'archive');
  } catch (e) {
    chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon-128.png', title: 'Mail Peek', message: e.message });
  }
});

// ---- messages from popup / options ----------------------------------------

async function handle(msg) {
  switch (msg.type) {
    case 'check': return { state: await check() };
    case 'connect': {
      const email = await authorize(msg.email, true);
      check();
      return { email };
    }
    case 'disconnect': await disconnect(msg.email); return {};
    case 'action': await performAction(msg.email, msg.id, msg.action); return {};
    case 'markAll': await markAllRead(msg.email); return {};
    case 'message': return { message: await getMessage(msg.email, msg.id) };
    case 'open': await openGmail(msg.index, msg.hash); return {};
    case 'probe': return { rows: await probeSlots(await getSettings()) };
    case 'testNotification': {
      const settings = await getSettings();
      await notify([{
        account: { email: 'test@example.com', index: 0 },
        mail: { id: `test${Date.now()}`, subject: 'This is what new mail looks like', from: { name: 'Mail Peek' }, date: Date.now() },
      }], settings);
      return {};
    }
    default: throw new Error(`Unknown message: ${msg.type}`);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target === 'offscreen') return false;
  handle(msg).then(
    (r) => reply({ ok: true, ...r }),
    (e) => reply({ ok: false, error: e.message || String(e) }),
  );
  return true;
});

// ---- lifecycle ---------------------------------------------------------------

chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) check(); });
chrome.runtime.onInstalled.addListener(() => { schedule(); check(); });
chrome.runtime.onStartup.addListener(() => { schedule(); check(); });

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync') return;
  if (changes.pollMinutes) await schedule();
  if (changes.label || changes.maxAccounts) {
    await chrome.storage.local.set({ seen: null });
    check();
  }
  if (changes.badgeColor) updateBadge(await getState());
  if (changes.accountOrder) {
    const state = await getState();
    await setState({ ...state, accounts: sortAccounts(state.accounts, changes.accountOrder.newValue) });
  }
});
