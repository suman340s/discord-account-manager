# Chrome Web Store submission kit — Account Manager for Discord

**Upload file:** `store/discord-account-manager-v0.1.zip`

**Register** first: https://chrome.google.com/webstore/devconsole (one-time
$5 fee), then **New item** → upload the zip.

## Before you submit

1. **Privacy policy URL** (required):
   https://raw.githubusercontent.com/suman340s/discord-account-manager/main/PRIVACY.md
   (the repo is public, so this link already works)
2. **Name**: set — manifest name is "Account Manager for Discord". The
   "...for Discord" suffix is the accepted nominative-use pattern.
3. **key field**: the store REJECTS it — always build the package with
   node store/build-zip.mjs, which strips it. The source manifest keeps
   the key so the local unpacked copy keeps a stable ID and its saved
   accounts.
4. **Screenshots**: at least one 1280x800 PNG of the popup.
5. **Store icon**: the 128 icon ships in the package.

---

## Dashboard fields (copy-paste)

**Title**

```
Account Manager for Discord
```

**Short description** (132 char limit)

```
Save and switch between your Discord accounts with encrypted local account storage. For your own accounts only.
```

**Detailed description**

```
Save your Discord accounts once, then switch between them in one click — no password re-entry, no copying tokens around.

• Save the current session as an account (username + avatar)
• Log in with a token directly
• Switch accounts instantly; sessions survive refresh and restart
• Tokens are encrypted at rest (AES-256-GCM envelope encryption, keys stored separately from the records)
• Masked token preview, no logging, no analytics, no telemetry
• Works on discord.com and all web builds (ptb / canary)

How switching works: the extension hands the token to Discord's own token store inside the Discord page — the same place the Discord website puts it during a normal login — and reloads. Sessions are written in Discord's own format, so they persist like native logins.

Privacy: everything is stored locally in your browser. The only network traffic is token validation with discord.com and avatar images from cdn.discordapp.com. Full privacy policy linked below.

Notes: Discord's built-in account switcher holds five accounts; this extension manages all of yours and keeps Discord's switcher list healthy automatically. For your own accounts only — using tokens on accounts you don't own violates Discord's Terms of Service. Not affiliated with Discord.
```

**Category:** Productivity
**Language:** English (US)

## Privacy tab

**Privacy policy URL** (the repo is public, this link works as-is):

```
https://raw.githubusercontent.com/suman340s/discord-account-manager/main/PRIVACY.md
```

**"Do you collect or use user personal data?"** → **No** — everything is
stored locally in the user's browser; the only network traffic is with
discord.com itself, the service the user is logging into. This is the
honest answer and also the simplest path through the data-disclosure form
(no additional disclosure fields are required when the answer is No).

## Permissions tab (justifications, paste per item)

**`storage`:**

```
Saves the user's accounts locally in the browser, encrypted. There is no
server; nothing is synced, collected, or shared.
```

**`scripting` + host permissions `https://discord.com/*`,
`https://*.discord.com/*`:**

```
Used only on Discord web pages: reading the current session token,
validating it against Discord's API, switching the account through
Discord's own token store, and repairing Discord's pre-boot session state
at page load so sessions persist.
```

**Single purpose statement:**

```
Manage saved Discord account sessions: save, copy, log in, and switch
between accounts on Discord's website.
```

## Store listing assets

- **Icon:** 128×128 — already in the package; the store picks it up
  automatically.
- **Screenshots:** at least one 1280×800 PNG. Open the popup over a Discord
  tab with the account list visible, take a full-window screenshot, crop.

## Review tips

- Everything a reviewer checks is satisfied: single purpose, minimal
  permissions used exactly as declared, no remote code, no obfuscation,
  privacy policy linked, honest description.
- Link the GitHub repo as the developer homepage / source
  (https://github.com/suman340s/discord-account-manager) — inspectable
  source is the strongest trust signal for this category.
- Removal risk is complaint/trademark driven, not review driven. The name
  already avoids leading with Discord's trademark ("…for Discord" suffix).
- After any code change: bump `version` in manifest.json, re-zip, upload as
  an update.
