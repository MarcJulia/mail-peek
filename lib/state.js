import { getSettings } from './settings.js';

const ICON_ON = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' };
const ICON_OFF = { 16: 'icons/icon-off-16.png', 32: 'icons/icon-off-32.png' };

/** Orders accounts by the user's list; accounts not in it keep their order at the end. */
export function sortAccounts(accounts, order = []) {
  const rank = new Map(order.map((e, i) => [e.toLowerCase(), i]));
  const pos = (a) => rank.get(a.email.toLowerCase()) ?? order.length;
  return accounts.map((a, i) => [a, i]).sort(([a, i], [b, j]) => pos(a) - pos(b) || i - j).map(([a]) => a);
}

export async function getState() {
  return (await chrome.storage.local.get('state')).state || { accounts: [], checkedAt: 0, error: null };
}

export async function setState(state) {
  await chrome.storage.local.set({ state });
  await updateBadge(state);
}

export async function updateBadge(state) {
  const { badgeColor } = await getSettings();
  if (state.error === 'signed-out') {
    await chrome.action.setIcon({ path: ICON_OFF });
    await chrome.action.setBadgeText({ text: '' });
    await chrome.action.setTitle({ title: 'Mail Peek: not signed in to Gmail' });
    return;
  }
  await chrome.action.setIcon({ path: ICON_ON });
  if (state.error) {
    await chrome.action.setBadgeBackgroundColor({ color: '#80868b' });
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setTitle({ title: `Mail Peek: ${state.error}` });
    return;
  }
  const total = state.accounts.reduce((n, a) => n + a.count, 0);
  await chrome.action.setBadgeBackgroundColor({ color: badgeColor });
  await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
  await chrome.action.setBadgeText({ text: total ? (total > 999 ? '999+' : String(total)) : '' });
  const lines = state.accounts.map((a) => `${a.email}: ${a.count} unread`);
  await chrome.action.setTitle({ title: ['Mail Peek', ...lines].join('\n') });
}

/** Removes mails from the cached state after an action, so the UI and badge update immediately. */
export async function dropMails(email, ids, { all = false } = {}) {
  const state = await getState();
  const acc = state.accounts.find((a) => a.email === email);
  if (!acc) return;
  const before = acc.mails.length;
  acc.mails = all ? [] : acc.mails.filter((m) => !ids.includes(m.id));
  acc.count = all ? 0 : Math.max(0, acc.count - (before - acc.mails.length));
  await setState(state);
}
