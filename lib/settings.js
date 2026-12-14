export const DEFAULTS = {
  pollMinutes: 1,
  // '' = inbox, 'important', '^iim' = priority inbox, or any label name
  label: '',
  maxAccounts: 10,
  notify: true,
  sound: true,
  previewInPopup: true,
  markReadOnPreview: true,
  badgeColor: '#d93025',
  clientId: '',
  clientSecret: '', // enables refresh tokens (long-lived access); stays in this browser's sync storage
  accountOrder: [], // emails, top to bottom; unknown accounts go last
};

export async function getSettings() {
  return chrome.storage.sync.get(DEFAULTS);
}

/** Gmail search query that matches what the feed for `label` shows. */
export function unreadQuery(label) {
  switch (label) {
    case '': return 'in:inbox is:unread';
    case 'important': return 'is:important is:unread';
    case '^iim': return 'in:inbox is:important is:unread';
    default: return `label:"${label}" is:unread`;
  }
}
