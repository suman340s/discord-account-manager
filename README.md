# Discord Account Manager

Get, copy, save and switch Discord tokens — with saved accounts showing
username and profile picture.

## Structure

```
discord-account-manager/
├── manifest.json          MV3 config (permissions, popup, content script)
├── popup/
│   ├── popup.html         status card, login form, saved accounts, dialogs
│   ├── popup.css          layout, theme variables, visual states
│   └── popup.js           all popup logic + encrypted account storage
├── content/
│   └── boot-fix.js        document_start repair of Discord's pre-boot state
├── icons/                 toolbar icons (16/32/48/128)
├── store/                 listing copy, build script, upload zip
├── LICENSE                PolyForm Noncommercial 1.0.0
├── PRIVACY.md             privacy policy
└── README.md
```

## Install

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** → select this folder

Use **Reload** on the extension card after editing files. Reloading closes
open extension pages and re-injects the content script on each tab's next
page load.

## Use

- Click the extension icon **while on any Discord web build** —
  `discord.com`, `ptb.discord.com`, `canary.discord.com` (any `*.discord.com`
  subdomain). API calls and switching follow the build you're on.
- **Current token**: see the masked token, copy it, or save the account
- **Log in with a token**: paste → **Use token** → page reloads logged in
  (account info is auto-fetched and saved)
- **Saved accounts**: avatar + username list; click to switch, × to delete.
  Switching stages the token through **Discord's own token store** in the
  page, so the session is written in Discord's own format and survives
  refreshes and restarts; the tab then reloads to boot the new account.
- The active account is highlighted in green
- **One entry per account.** Accounts are keyed by Discord account id
  (decoded from the token itself), so saving or logging in with a new token
  for the same account updates the existing entry instead of duplicating it
- **Discord's account pool never blocks a switch.** The token is handed to
  Discord's token store directly, which records it under the account's id in
  the app's own pool — a switch never hands off to the sign-in page.

## How switching works

1. The popup validates the token against `/users/@me` (from the extension
   origin).
2. After a short jittered wait, `dcmSwitchAccount` runs in the page's MAIN
   world: it finds Discord's authentication store (the webpack module with
   `getToken`/`setToken`/`removeToken`) and calls
   `setToken(token, accountId)`, which persists the active token and the
   account pool in Discord's own format.
3. The tab reloads immediately — the write and the reload are back-to-back,
   leaving no window in which the live page could overwrite the staged
   session. On boot, `content/boot-fix.js` repairs the token pool and the
   switcher users list before the app reads them.

If Discord's token store cannot be found (the bundle changed), the popup
falls back to writing the storage directly (same shape) and reloading.

## Security model

- **No `window.postMessage` anywhere.** Page scripts on discord.com can
  never observe tokens. Page interaction goes through
  `chrome.scripting.executeScript`; injected functions and their arguments
  travel the extension's internal channel, invisible to page scripts.
- **No page-context API calls.** `/users/@me` is fetched from the popup
  (extension origin). Switching hands the token to Discord's own token store
  inside the page — the app persists its own session state in its own
  format.
- **No console logging.** Tokens are never printed to the console.
- **Masked preview.** The current-token preview stays masked. The token
  input returns to password mode when the popup loses focus. Copy puts the
  raw token on the system clipboard.
- **Encryption at rest (envelope encryption, no passphrase).** Each token is
  encrypted with AES-256-GCM using its own random 256-bit data key, generated
  the moment the account is added. The data key is wrapped (encrypted) with a
  key derived from the account's **add time** plus a random seed — PBKDF2-SHA-256,
  600,000 iterations, random per-record salt — and the wrapped keys live in a
  separate `keystore` collection in `chrome.storage.local`, apart from the
  account records. The seed lives in its own storage slot, further apart
  again. So records, wrapped keys and the seed sit in three different places:
  reading any one of them alone yields nothing. Only ciphertext touches disk;
  there is no passphrase to remember and nothing to forget.
- **Gentler switching.** Every switch waits a couple of seconds with a little
  jitter before staging the token — so the switch cadence doesn't read as
  machine-generated. The storage write and the tab reload then run
  back-to-back, leaving no window in which the live page could overwrite the
  staged session.
- **Network requests.** The popup sends the session token to `discord.com`
  to fetch account details and loads avatar images from `cdn.discordapp.com`.
  Nothing else, no analytics, no telemetry.
- **Least-privilege permissions.** `storage` + `scripting` only; no `"tabs"`
  permission. One small document_start content script
  (`content/boot-fix.js`) repairs Discord's pre-boot state — no messaging
  channel, no network, no logging.

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — view, use, and modify freely for
personal and other noncommercial purposes. You may not sell it or use it
commercially, and any copy you share must keep this license and its notice.
It is intentionally **not** an open-source license like MIT or GPL — those
allow anyone to republish your work; this one does not.

## Notes

- The extension's storage is encrypted, but the Discord page itself keeps its
  session token in the page's `localStorage` — that copy is Discord's own.
  The seed that lets records be decrypted lives in the extension's own
  storage, so anyone with full access to this browser profile (and to this
  Chrome's login data) could recover saved tokens. That is the practical
  limit of any no-passphrase scheme: don't use it on a machine others can use.
- Token lookup needs the Discord app loaded; if it says "reload the discord
  tab", refresh the tab once after installing.
- **Known limits:** Discord's own account switcher holds **five accounts**.
  When more than five have collected there, Discord's own code evicts the
  overflow on the next connect — and deletes the evicted accounts' tokens,
  including, when the timing lines up, the one you're logged in with (which
  read as "refresh logs me out"). This extension keeps Discord's switcher
  list at five — always including the active account — and all your other
  saved accounts remain here and switchable. Separately, an account that has
  been switched many times in a short window can get risk-flagged: the token
  still passes API checks but every boot drops to the login page. Signing in
  to that account in Discord normally once (and re-saving it here) clears it.
- The manifest `key` field pins the unpacked extension ID so the same
  storage survives reloads during development. The Chrome Web Store rejects
  the field — `node store/build-zip.mjs` builds the upload package with it
  stripped (the source manifest keeps it for local development).
- For your own accounts only. Automating or sharing accounts violates
  Discord's Terms of Service, and logging in via raw token is treated as a
  suspicious sign-in by Discord — use the built-in account switcher when you
  can. See `PRIVACY.md` for the privacy policy.
