// Reads unread mail from Gmail's Atom feed using the browser's Gmail session.
// No OAuth needed, but read-only and limited to the newest 20 messages.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019',
  ldquo: '\u201c', rdquo: '\u201d', laquo: '\u00ab', raquo: '\u00bb', euro: '\u20ac', copy: '\u00a9',
};

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function text(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? decodeEntities(m[1].trim()) : '';
}

function attr(xml, tag, name) {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`));
  return m ? decodeEntities(m[1]) : '';
}

export function parseFeed(xml) {
  const head = xml.split('<entry')[0];
  const email = (text(head, 'title').match(/[^\s'"]+@[^\s'"]+/) || [''])[0];
  const count = parseInt(text(head, 'fullcount'), 10) || 0;
  const mails = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, e]) => {
    const link = attr(e, 'link', 'href');
    let id = '';
    try { id = new URL(link).searchParams.get('message_id') || ''; } catch { /* keep fallback */ }
    const author = (e.match(/<author>([\s\S]*?)<\/author>/) || ['', ''])[1];
    return {
      id: id || text(e, 'id'),
      subject: text(e, 'title'),
      snippet: text(e, 'summary'),
      date: Date.parse(text(e, 'issued') || text(e, 'modified')) || 0,
      from: { name: text(author, 'name'), email: text(author, 'email') },
    };
  });
  return { email, count, mails };
}

function feedUrl(index, label) {
  return `https://mail.google.com/mail/u/${index}/feed/atom/${label ? encodeURIComponent(label) : ''}`;
}

/** Returns the parsed feed, or null when that account slot is not signed in. */
export async function fetchFeed(index, label) {
  const res = await fetch(feedUrl(index, label), { credentials: 'include', cache: 'no-store' });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new Error(`Gmail feed returned HTTP ${res.status}`);
  const body = await res.text();
  if (!body.includes('<feed')) return null; // redirected to a sign-in page
  return parseFeed(body);
}

/** Diagnostic: what each /mail/u/N slot returns, without throwing. */
export async function probeSlots({ maxAccounts, label }) {
  return Promise.all(Array.from({ length: maxAccounts }, async (_, index) => {
    try {
      const res = await fetch(feedUrl(index, label), { credentials: 'include', cache: 'no-store' });
      const body = res.ok ? await res.text() : '';
      const feed = body.includes('<feed') ? parseFeed(body) : null;
      return {
        index,
        result: feed ? `${feed.email} (${feed.count} unread)` : `no feed: HTTP ${res.status}${res.redirected ? `, redirected to ${new URL(res.url).host}${new URL(res.url).pathname}` : ''}`,
      };
    } catch (e) {
      return { index, result: `error: ${e.message}` };
    }
  }));
}

/**
 * Checks /mail/u/0 … /u/(maxAccounts-1) in parallel. Slots can have gaps (a
 * signed-out account keeps its number) and out-of-range slots fall back to
 * another account, so skip empty slots and duplicates instead of stopping.
 */
export async function discoverAccounts({ maxAccounts, label }) {
  const results = await Promise.allSettled(
    Array.from({ length: maxAccounts }, (_, index) => fetchFeed(index, label)),
  );
  if (results[0].status === 'rejected') throw results[0].reason;
  const accounts = [];
  const seen = new Set();
  results.forEach((r, index) => {
    const feed = r.status === 'fulfilled' ? r.value : null;
    const key = feed?.email?.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    accounts.push({ index, ...feed });
  });
  return accounts;
}
