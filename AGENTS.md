# Discord Account Manager

Discord Account Manager is a Chrome Manifest V3 extension with a toolbar popup for managing saved Discord accounts and viewing the current session state. The extension runs directly from this directory using plain HTML, CSS, and JavaScript. There is no package manager, build step, background worker, or automated test suite in this checkout.

## Project map

- `manifest.json` defines the toolbar action, icons, host access, content scripts, and extension permissions. Its `key` stabilizes the unpacked extension ID, which determines which Chrome storage the extension sees.
- `popup/popup.html` defines the status card, login form, saved account list, confirmation dialog, and toast. `popup/popup.css` owns layout, theme variables, and visual states. Keep element IDs and state classes in sync with `popup/popup.js`.
- `popup/popup.js` is the entry point for popup initialization, UI handlers, Discord tab integration, account metadata, and encrypted local storage. Initialization runs the legacy storage migration before loading the session and rendering saved accounts. Account switching stages the session through Discord's own token store in the page (`dcmSwitchAccount`, MAIN world) and reloads the tab; `dcmStageToken` writes the storage directly when that store cannot be found.
- `content/boot-fix.js` is a document_start content script that repairs Discord's pre-boot state on every `*.discord.com` load: the token pool (`tokens`, an object keyed by Discord user id) and the switcher users list (`MultiAccountStore`, capped at five with the active account inside). It runs before the app reads any state.
- `icons/` contains the toolbar assets. `README.md` documents installation and usage; `PRIVACY.md` is the privacy policy. The unpacked files are the source for release packages.

## Storage and credential handling

- Saved accounts are matched by Discord account ID when available. `added` records the original add time and is part of key derivation. Preserve it when updating an existing record.
- `chrome.storage.local` stores encrypted account records under `accounts`, wrapped data keys under `keystore`, and the seed under `sysSeed`. Changes to the record format need to preserve access to existing encrypted records and account for `migratePlaintext` on older profiles.
- Treat raw tokens as secrets. Keep tokens out of logs, diagnostics, screenshots, test fixtures, and saved-account row attributes. Keep the current-session preview masked.
- Keep extension permissions scoped to the features in use. Review `manifest.json` alongside changes that affect browser APIs or host access.

## Local verification

1. Run `node --check popup/popup.js` and `node --check content/boot-fix.js` for JavaScript changes. For manifest changes, parse the JSON and verify that the popup, content-script, and icon paths resolve.
2. In Chrome, open `chrome://extensions`, enable Developer mode, and choose **Load unpacked** with this directory. Use **Reload** on the extension card after edits; reloading closes open extension pages and re-injects content scripts on the tabs' next load.
3. Check the popup on a non-Discord tab for its unavailable-session state and verify the empty saved-account view. Use a disposable browser profile and mock data for UI, account storage, and migration checks.
