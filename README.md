# Mail Peek

A Chrome (Manifest V3) extension for keeping an eye on Gmail without keeping Gmail open.

- Unread count on the toolbar badge, summed across every Gmail account signed in to the browser
- Desktop notifications for new mail (with *Mark as read* / *Archive* buttons) and an optional chime
- Popup listing unread mail per account: sender, subject, snippet, time
- Read mail inside the popup, and mark as read / archive / delete / report spam / star without opening Gmail
- Mark all as read, compose, jump to the account's inbox (reusing an open Gmail tab)
- Watch the inbox, priority inbox, *Important* or any label; configurable polling interval and badge colour
- Light and dark mode, `Alt+Shift+M` opens the popup

## Install

1. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → pick this folder.
2. Be signed in to Gmail in that Chrome profile. The badge appears within a minute.

That's all you need for counts, the mail list and notifications. They come from Gmail's Atom feed
(`mail.google.com/mail/u/N/feed/atom`) and use your existing Gmail session.

## Enabling actions and in-popup reading (optional)

The Atom feed is read-only, so actions and full message previews use the Gmail API with your own
OAuth client:

1. In [Google Cloud Console](https://console.cloud.google.com/) create a project and enable the **Gmail API**.
2. **OAuth consent screen**: user type *External*. Add the scope `https://www.googleapis.com/auth/gmail.modify`,
   then **Publish app** (status *In production*). No verification is needed for personal use; you'll click
   through a "Google hasn't verified this app" screen when connecting. While the app stays in *Testing*,
   Google revokes every account's access after 7 days (in Testing, each address must also be a **test user**).
3. **Credentials → Create credentials → OAuth client ID → Web application**. Under *Authorized redirect
   URIs* paste the URI shown in the extension's options page (`https://<extension-id>.chromiumapp.org/`).
4. Paste the **client ID** and **client secret** into the options page, then click **Connect** next to each
   account (or *Enable actions* in the popup).

With the client secret, Mail Peek signs in with the authorization-code flow (PKCE) and keeps a refresh
token per account, so access is renewed with a plain request to Google and stays connected until you
disconnect or revoke it. Without the secret it falls back to short-lived tokens renewed through the
browser's Google session, which Google interrupts every few days. The secret is stored in Chrome's sync
storage for this extension; it only identifies your own OAuth client.

A temporary failure (offline, Google unreachable) is retried on the next check. An account is only marked
*access expired*, with a notification and a **Reconnect** button, when Google actually refuses it.
The unpacked extension ID depends on the folder path, so if you move the folder, register the new redirect URI.

## Layout

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest |
| `background.js` | Service worker: polling (`chrome.alarms`), new-mail detection, notifications, message router |
| `lib/feed.js` | Atom feed fetch/parse and multi-account discovery (`/mail/u/0`, `/u/1`, …) |
| `lib/gmail-api.js` | OAuth (code flow + refresh tokens, or implicit), Gmail API calls, MIME body decoding |
| `lib/actions.js` | Mail actions and opening/reusing Gmail tabs |
| `lib/state.js` | Cached state in `chrome.storage.local` and the toolbar badge/icon |
| `lib/settings.js` | Defaults (`chrome.storage.sync`) |
| `lib/ui.js` | DOM helpers and SVG icons shared by the popup and options page |
| `popup.*` | Toolbar popup (list and reader views) |
| `options.*` | Options page |
| `offscreen.*` | Offscreen document that plays the chime (service workers can't play audio) |
| `scripts/make_icons.py` | Regenerates `icons/*.png` (stdlib only) |

## Limitations

- The Atom feed returns at most the 20 newest unread messages per account. The badge still shows the full count.
- Inline (`cid:`) images in previews aren't loaded, and remote images load as in any browser page.
- The extension relies on the Atom feed, an old and undocumented-but-stable Gmail endpoint. If Google retires it,
  counting would have to move to the Gmail API too.
