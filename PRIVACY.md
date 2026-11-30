# Privacy Policy — Discord Account Manager

_Last updated: December 1, 2026_

Discord Account Manager is a browser extension that stores Discord account
tokens locally and switches between accounts on Discord's website.

## What is stored

All data is stored **locally in your browser** (`chrome.storage.local`) and
never leaves your machine except as described below:

- **Account tokens**, encrypted at rest with AES-256-GCM (envelope
  encryption: a per-account random data key, wrapped with a PBKDF2-derived
  key; wrapped keys and the seed are stored in separate storage slots).
- **Account metadata**: username, tag, Discord user id, avatar URL, and the
  time the account was added.
- Discord's website itself keeps its own session state in the page's
  localStorage — that is Discord's data, not ours.

## What is sent over the network

- The **session token** is sent to `discord.com` (its `/users/@me` API) to
  validate the token and fetch the account's username and id, exactly like
  the Discord website does.
- When switching accounts, the token is handed to **Discord's own token
  store inside the Discord page** — the same place Discord puts it during a
  normal login.
- **Avatar images** load from `cdn.discordapp.com`.

Nothing is sent anywhere else. The extension has **no analytics, no
telemetry, no tracking, and no remote code**.

## What is never collected

- Browsing history or data from other websites
- Personal information beyond what you choose to save
- Any data used for advertising or profiling

## Who has access

You. There is no backend server, no account system, and no sync. The
extension cannot read your data from anywhere but this browser profile.

## Deleting your data

- **Clear all** in the popup deletes every saved account and its keys.
- Removing the extension deletes all of its `chrome.storage.local` data.
- Discord's own session state (in the Discord page) is removed by Discord's
  logout or by clearing the site's data in your browser settings.

## Permissions

- `storage` — required to save your accounts locally.
- `scripting` + host access to `discord.com` / `*.discord.com` — required to
  read the current session, validate tokens, switch accounts, and repair
  Discord's pre-boot session state on the Discord website only.
