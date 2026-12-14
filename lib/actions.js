import * as gmail from './gmail-api.js';
import { getSettings } from './settings.js';
import { dropMails, getState } from './state.js';

export const ACTIONS = {
  read: (email, id) => gmail.modify(email, id, [], ['UNREAD']),
  unread: (email, id) => gmail.modify(email, id, ['UNREAD'], []),
  archive: (email, id) => gmail.modify(email, id, [], ['INBOX']),
  spam: (email, id) => gmail.modify(email, id, ['SPAM'], ['INBOX']),
  star: (email, id) => gmail.modify(email, id, ['STARRED'], []),
  trash: (email, id) => gmail.trash(email, id),
};

// Actions after which the message no longer belongs in the unread list.
const REMOVES = new Set(['read', 'archive', 'spam', 'trash']);

export async function performAction(email, id, action) {
  const fn = ACTIONS[action];
  if (!fn) throw new Error(`Unknown action: ${action}`);
  await fn(email, id);
  if (REMOVES.has(action)) await dropMails(email, [id]);
}

export async function markAllRead(email) {
  const { label } = await getSettings();
  await gmail.markAllRead(email, label);
  await dropMails(email, [], { all: true });
}

/** Opens Gmail for an account, reusing an existing tab of that account when there is one. */
export async function openGmail(index, hash = 'inbox') {
  const base = `https://mail.google.com/mail/u/${index}/`;
  const url = `${base}#${hash}`;
  const [tab] = await chrome.tabs.query({ url: `${base}*` });
  if (tab) {
    await chrome.tabs.update(tab.id, { url, active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

export async function accountIndex(email) {
  return (await getState()).accounts.find((a) => a.email === email)?.index ?? 0;
}
