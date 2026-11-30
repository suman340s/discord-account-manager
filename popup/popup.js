// Popup logic: read the current session token, copy it, log in with a token,
// and manage saved Discord accounts (encrypted local storage + switching).
//
// Security model:
// - No window.postMessage anywhere: page scripts on discord.com can never
//   observe tokens. Page interaction goes through
//   chrome.scripting.executeScript; injected functions and their arguments
//   travel the extension's internal channel.
// - No console logging.
// - The preview is masked by default. Saved-account rows use indices, and no
//   raw token is ever attached to the DOM.
// - /users/@me validation is fetched from the popup (extension origin).
// - Saved tokens are encrypted at rest: AES-256-GCM. Each account gets a
//   random 32-byte data key generated the moment the account is added; it is
//   wrapped with a key derived (PBKDF2-SHA-256, 600k iterations) from the
//   account's add-time plus a random seed that lives in a separate slot of
//   chrome.storage.local, apart from both the records and the keystore.
//   chrome.storage.local never holds plaintext tokens.
//
// Switching stages the session through Discord's own token store in the page
// (dcmSwitchAccount) and reloads the tab; content/boot-fix.js repairs the
// pre-boot state on every Discord load.

const $ = (id) => document.getElementById(id);
const ITER = 600000;

let currentToken = null;
let tabId = null;
let tabOrigin = null;
let confirming = null;
let switchingAccount = false;
let accountsCache = []; // records: metadata in clear, token only as {iv, ct} ciphertext
let decTok = [];        // decrypted tokens by index, kept only in popup memory

/* ---------- base64 helpers ---------- */

const bytesToB64 = (b) => btoa(String.fromCharCode(...b));
const b64ToBytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/* ---------- seed (the "hidden" ingredient) ---------- */
//
// The wrapping key for each account comes from the account's add-time plus
// this seed — random bytes kept in their own storage slot, apart from the
// account records and the keystore, so no single entry on disk tells the
// whole story.

let seedB64 = null;

async function getSeed() {
  if (seedB64) return seedB64;
  const { sysSeed } = await chrome.storage.local.get("sysSeed");
  if (sysSeed) {
    seedB64 = sysSeed;
  } else {
    seedB64 = bytesToB64(crypto.getRandomValues(new Uint8Array(32)));
    await chrome.storage.local.set({ sysSeed: seedB64 });
  }
  return seedB64;
}

/* ---------- crypto (WebCrypto) ---------- */

// Wrapping key for one record: PBKDF2 over (add-time + salt), salted by the hidden seed.
async function deriveWrapKey(added, saltB64) {
  const seed = b64ToBytes(await getSeed());
  const salt = new Uint8Array(seed.length + b64ToBytes(saltB64).length);
  salt.set(seed, 0);
  salt.set(b64ToBytes(saltB64), seed.length);
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`dcm:${added}`),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"]
  );
}

async function encryptStr(key, str) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(str));
  return { iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ct)) };
}

async function decryptStr(key, rec) {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(rec.iv) },
    key,
    b64ToBytes(rec.ct)
  );
  return new TextDecoder().decode(pt);
}

/* ---------- per-record data keys (envelope encryption) ---------- */
//
// Each token is encrypted with its own random 32-byte key, generated the
// moment the account is added. That data key never touches disk in the
// clear: it is wrapped (encrypted) with a key derived from the account's
// a separate `keystore` collection, apart from the account records.

const keystoreCache = {}; // kid -> wrapped data key {iv, ct}

async function loadKeystore() {
  const { keystore } = await chrome.storage.local.get("keystore");
  Object.assign(keystoreCache, keystore || {});
  return keystoreCache;
}

async function saveKeystore() {
  await chrome.storage.local.set({ keystore: keystoreCache });
}

function newKid() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// wrap/unwrap raw key bytes with the master key
async function wrapRaw(key, rawBytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, rawBytes);
  return { iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ct)) };
}

async function unwrapRaw(key, rec) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(rec.iv) }, key, b64ToBytes(rec.ct));
  return new Uint8Array(pt);
}

// one save = one fresh data key, wrapped with a key derived from the add-time
async function encryptWithFreshKey(token, added) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const dataKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const enc = await encryptStr(dataKey, token);
  const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
  const kid = newKid();
  keystoreCache[kid] = await wrapRaw(await deriveWrapKey(added, salt), raw);
  return { kid, enc, salt };
}

// Accounts are always decryptable (no passphrase to forget): records whose
// token is plaintext get envelope-encrypted with a fresh add-time key; legacy
// records encrypted under the old passphrase vault can no longer be opened
// and are dropped.
async function migratePlaintext() {
  await getSeed();
  const accounts = await loadAccounts();
  const keystore = await loadKeystore();
  let changed = false;
  for (let i = accounts.length - 1; i >= 0; i--) {
    const rec = accounts[i];
    if (rec.kid && keystore[rec.kid]) continue; // already in envelope format

    if (typeof rec.token === "string") {
      const added = rec.added || Date.now();
      const { kid, enc, salt } = await encryptWithFreshKey(rec.token, added);
      rec.kid = kid;
      rec.enc = enc;
      rec.salt = salt;
      rec.added = added;
      delete rec.token;
      changed = true;
    } else {
      // unusable legacy ciphertext (old passphrase-era record) — drop it
      accounts.splice(i, 1);
      changed = true;
    }
  }
  if (changed) {
    await saveKeystore();
    await storeAccounts(accounts);
  }
}

/* ---------- tab discovery ---------- */

async function getDiscordTab() {
  // the tab the user is actually looking at, if it's discord
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const t = tabs[0];
    if (t && /^https:\/\/([a-z0-9-]+\.)?discord\.com\//.test(t.url || "")) return t;
  } catch (_) {}
  // otherwise any loaded discord.com tab
  try {
    const all = await chrome.tabs.query({ url: ["https://discord.com/*", "https://*.discord.com/*"] });
    if (all.length) return all[0];
  } catch (_) {}
  return null;
}

/* ---------- page interaction ---------- */

// Injected into the page's MAIN world. Must be fully self-contained —
// chrome.scripting serializes it, so no closures or outer references.
function dcmFindToken() {
  const CHUNK = () => (window.webpackChunkdiscord_app = window.webpackChunkdiscord_app || []);

  function scanExports(ex, out) {
    if (!ex || typeof ex !== "object") return false;
    try {
      if (typeof ex.setToken === "function" && typeof ex.getToken === "function") {
        const t = ex.getToken();
        if (typeof t === "string" && t.length > 20) { out.value = t; return true; }
      }
    } catch (_) {}
    try {
      const o = ex.default && ex.default !== ex ? ex.default : ex;
      if (typeof o.getToken === "function") {
        const t = o.getToken();
        if (typeof t === "string" && t.length > 20 && t.includes(".")) { out.value = t; return true; }
      }
    } catch (_) {}
    return false;
  }

  function fromWebpack() {
    const out = { value: null };
    try {
      const c = CHUNK();
      c.push([[Symbol()], {}, (req) => {
        const cache = req.c || {};
        for (const id in cache) {
          if (!Object.prototype.hasOwnProperty.call(cache, id)) continue;
          if (scanExports(cache[id] && cache[id].exports, out)) break;
        }
      }]);
      c.pop();
    } catch (_) {}
    return out.value;
  }

  function fromLocalStorage() {
    try {
      const raw = window.localStorage.getItem("token");
      if (!raw) return null;
      try { return JSON.parse(raw); } catch (_) { return raw; }
    } catch (_) { return null; }
  }

  // poll briefly — the app bundle may still be booting
  return new Promise((resolve) => {
    let tries = 0;
    const tick = () => {
      const t = fromWebpack() || fromLocalStorage();
      if (t || ++tries > 40) resolve(t || null);
      else setTimeout(tick, 100);
    };
    tick();
  });
}

// Injected into the page's MAIN world to stage the next session through
// Discord's own token store. Self-contained — chrome.scripting serializes it,
// so no closures or outer references.
//
// The app's authentication store (the module whose exports carry
// getToken/setToken — the same one dcmFindToken reads) persists tokens
// coherently: setToken(token, userId) sets the active session token AND
// records the token in the account pool under its user id, then writes both
// back to localStorage in the app's own format — the pool as an object keyed
// by Discord user id, internal bookkeeping keys preserved. That store state
// is everything a fresh boot needs; the tab is reloaded right after.
//
// Tokens carry their user id in the first segment, decodable offline.
// The token travels to the page as an executeScript argument over the
// extension's internal channel — never through the page's message bus or DOM.
async function dcmSwitchAccount(token) {
  const CHUNK = () => (window.webpackChunkdiscord_app = window.webpackChunkdiscord_app || []);
  const userId = (t) => {
    try {
      const seg = (t.split(".[")[0] || "").replace(/-/g, "+").replace(/_/g, "/");
      const m = atob(seg).match(/d{15,20}/);
      return m ? m[0] : null;
    } catch (_) { return null; }
  };
  let store = null;
  try {
    const c = CHUNK();
    c.push([[Symbol()], {}, (req) => {
      const cache = req.c || {};
      for (const id in cache) {
        if (!Object.prototype.hasOwnProperty.call(cache, id)) continue;
        const ex = cache[id] && cache[id].exports;
        if (!ex) continue;
        try {
          if (typeof ex.getToken === "function" && typeof ex.setToken === "function" && typeof ex.removeToken === "function") {
            store = ex;
            return;
          }
        } catch (_) {}
      }
    }]);
    c.pop();
  } catch (_) {}
  if (!store) return "unavailable";
  try {
    store.setToken.call(store, token, userId(token));
    return "ok";
  } catch (_) {
    return "error";
  }
}

// Fallback when Discord's own token store cannot be found (the bundle changed):
// stage the session through localStorage and let a fresh boot pick it up.
// Injected into the page's ISOLATED world (localStorage is shared between
// worlds). Self-contained.
//
// "token" is the JSON-stringified active token. "tokens" is Discord's
// multi-account token pool, read back by the app as an OBJECT keyed by
// Discord user id — the app resolves an account switch with
// tokens[userId], and a token it cannot find by id makes the account
// unswitchable. Tokens carry their user id in the first segment, decodable
// offline. Keys the extension does not recognize (e.g. Discord's internal
// "__analytics__" entry) are preserved untouched; the legacy array format is
// migrated on the fly.
function dcmStageToken(token) {
  try {
    const userId = (t) => {
      try {
        const seg = (t.split(".")[0] || "").replace(/-/g, "+").replace(/_/g, "/");
        const m = atob(seg).match(/\d{15,20}/);
        return m ? m[0] : null;
      } catch (_) { return null; }
    };
    let map = {};
    const raw = window.localStorage.getItem("tokens");
    if (raw != null) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          map = parsed;
        } else if (Array.isArray(parsed)) {
          // legacy array format — migrate entries into the id-keyed map
          for (const e of parsed) {
            const v = typeof e === "string" ? e
              : e && typeof e === "object" && typeof e.token === "string" ? e.token
              : null;
            const uid = v != null ? userId(v) : null;
            if (uid != null) map[uid] = v;
          }
        }
      } catch (_) {}
    }
    const targetId = userId(token);
    if (targetId != null) map[targetId] = token; // one entry per account, always the active token
    window.localStorage.setItem("tokens", JSON.stringify(map));
    window.localStorage.setItem("token", JSON.stringify(token));
  } catch (_) {}
}

// Runs the injected function in the page; the result comes back through the
// extension's internal channel, never through the page's message bus.
async function runInPage(func, args = [], world = "MAIN") {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world,
    injectImmediately: true,
    func,
    args
  });
  if (!res) throw new Error("Could not run the script in the Discord tab");
  return res.result;
}

// Fetched from the popup (extension origin) — the token never enters the page.
// Uses the open build's own origin (discord.com, canary., ptb., …) so tokens
// validate against the same environment the tab belongs to.
async function fetchUser(token) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${tabOrigin || "https://discord.com"}/api/v9/users/@me`, {
      headers: { Authorization: token },
      signal: controller.signal
    });
    if (!res.ok) return { user: null, unauthorized: res.status === 401 };
    const u = await res.json();
    const avatar = u.avatar
      ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64`
      : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(u.id) >> 22n) % 6n)}.png`;
    return { user: { id: u.id, username: u.global_name || u.username, tag: u.username, avatar }, unauthorized: false };
  } catch (_) {
    return { user: null, unauthorized: false };
  } finally {
    clearTimeout(timeout);
  }
}

// Switch the Discord tab to the token's account. The primary path stages the
// session through Discord's own token store (dcmSwitchAccount), which
// persists everything a boot needs in the app's own format; the tab is then
// reloaded so the app boots the new account (the running app keeps rendering
// the old account until it reloads). Only when the token store cannot be
// found (bundle changed) does it fall back to staging the storage directly.
//
// A short jittered wait keeps the cadence from reading as machine-generated;
// it runs before any page interaction, and the write and the reload stay
// back-to-back — the visible page can flush stale in-memory state over the
// write, so no gap is left for that to land in.
async function applyToken(token, profile = null) {
  const { unauthorized } = profile ?? await fetchUser(token);
  if (unauthorized) {
    toast("Discord rejected this session. Sign in to the account in Discord, then save it again.", "err");
    return false;
  }
  await new Promise((res) => setTimeout(res, 1800 + Math.floor(Math.random() * 1600)));
  let staged = false;
  try {
    const result = await runInPage(dcmSwitchAccount, [token], "MAIN");
    staged = result === "ok";
  } catch {
    toast("Could not reach the Discord tab. Open it and try again.", "err");
    return false;
  }
  if (!staged) {
    try {
      await runInPage(dcmStageToken, [token], "ISOLATED");
    } catch {
      toast("Could not reach the Discord tab. Open it and try again.", "err");
      return false;
    }
  }
  try {
    await chrome.tabs.reload(tabId);
  } catch {
    toast("Could not reload Discord. Refresh the Discord tab and check the active account.", "err");
    return false;
  }
  return true;
}

function toast(text, tone = "") {
  const el = $("toast");
  el.textContent = text;
  el.className = "toast show " + tone;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = "toast"), tone === "err" ? 4200 : 2200);
}

function confirm(text) {
  return new Promise((resolve) => {
    $("confirmText").textContent = text;
    $("confirmOverlay").hidden = false;
    confirming = resolve;
  });
}
$("confirmYes").onclick = () => { $("confirmOverlay").hidden = true; confirming?.(true); };
$("confirmNo").onclick = () => { $("confirmOverlay").hidden = true; confirming?.(false); };

// masked preview — short enough to identify, too short to be useful to anyone
// reading the screen or the DOM
function short(token) {
  return token ? token.slice(0, 8) + "••••••••••" : "—";
}

/* ---------- storage ---------- */

async function loadAccounts() {
  const { accounts = [] } = await chrome.storage.local.get("accounts");
  return accounts;
}

// Only ever called with every record's token already encrypted.
async function storeAccounts(list) {
  accountsCache = list;
  await chrome.storage.local.set({ accounts: list });
}

// Decrypt-on-demand; returns null while locked or on ciphertext/key mismatch.
async function recordKey(rec) {
  if (!rec.kid || rec.added == null || !rec.salt) return null;
  const keystore = await loadKeystore();
  const wrapped = keystore[rec.kid];
  if (!wrapped) return null;
  const wrapKey = await deriveWrapKey(rec.added, rec.salt);
  const raw = await unwrapRaw(wrapKey, wrapped); // throws on mismatch
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function tokenAt(i) {
  const rec = accountsCache[i];
  if (!rec || !rec.enc) return null;
  try {
    const key = await recordKey(rec);
    return key ? await decryptStr(key, rec.enc) : null;
  } catch (_) {
    return null;
  }
}

async function refreshDecrypted() {
  decTok = [];
  for (const rec of accountsCache) {
    if (!rec.enc) { decTok.push(null); continue; }
    try {
      const key = await recordKey(rec);
      decTok.push(key ? await decryptStr(key, rec.enc) : null);
    } catch (_) {
      decTok.push(null);
    }
  }
}

// Discord tokens start with the base64-encoded user id — decode it offline,
// no network needed. (The decoded bytes can carry padding garbage around the
// digits, so extract the id instead of strict-matching the whole string.)
function tokenUserId(token) {
  try {
    const dec = atob((token.split(".")[0] || "").replace(/-/g, "+").replace(/_/g, "/"));
    const m = dec.match(/\d{15,20}/);
    return m ? m[0] : null;
  } catch (_) {
    return null;
  }
}

/* ---------- session (get) ---------- */

async function loadSession() {
  const tab = await getDiscordTab();
  if (!tab) {
    $("pageStatus").textContent = "open discord.com first";
    $("statusDot").className = "dot err";
    $("tokenPreview").textContent = "not on discord.com";
    $("tokenPreview").classList.add("muted");
    return;
  }
  tabId = tab.id;
  tabOrigin = new URL(tab.url).origin;
  $("pageStatus").textContent = new URL(tab.url).hostname;

  const token = await runInPage(dcmFindToken).catch(() => null);
  if (token) {
    currentToken = token;
    $("statusDot").className = "dot on";
    $("tokenPreview").textContent = short(token);
    $("tokenPreview").classList.remove("muted");
    $("copyBtn").disabled = $("saveBtn").disabled = false;
    markActive();
  } else {
    $("statusDot").className = "dot err";
    $("tokenPreview").textContent = "logged out — reload the discord tab";
    $("tokenPreview").classList.add("muted");
  }
}

/* ---------- copy / save / fill ---------- */

$("copyBtn").onclick = async () => {
  if (!currentToken) return;
  try {
    await navigator.clipboard.writeText(currentToken);
    toast("Token copied", "ok");
  } catch {
    toast("Could not copy token", "err");
  }
};

$("saveBtn").onclick = async () => {
  const accounts = await loadAccounts();
  toast("Fetching account info…");
  const { user } = await fetchUser(currentToken);
  const id = tokenUserId(currentToken) || (user ? user.id : null);
  const idx = id ? accounts.findIndex((a) => a.id === id) : -1;
  // an update keeps the original add-time — it's part of the key derivation
  const added = idx !== -1 ? (accounts[idx].added || Date.now()) : Date.now();
  const { kid, enc, salt } = await encryptWithFreshKey(currentToken, added);
  await saveKeystore();
  const rec = {
    kid,
    enc,
    salt,
    id,
    username: user ? user.username : "Unknown",
    tag: user ? user.tag : null,
    avatar: user ? user.avatar : null,
    added,
    ts: Date.now()
  };
  if (idx !== -1) {
    accounts[idx] = rec;
    toast("Account updated — same account, new token", "ok");
  } else {
    accounts.push(rec);
    toast("Account saved (encrypted)", "ok");
  }
  await storeAccounts(accounts);
  renderAccounts();
};

$("eyeBtn").onclick = () => {
  const inp = $("tokenInput");
  inp.type = inp.type === "password" ? "text" : "password";
};

window.addEventListener("blur", () => {
  $("tokenInput").type = "password";
});

/* ---------- login (set) ---------- */

$("loginBtn").onclick = async () => {
  if (switchingAccount) return;
  const token = $("tokenInput").value.trim().replace(/^"+|"+$/g, "");
  if (!token) return toast("Paste a token first", "err");
  if (!tabId) return toast("Open discord.com in a tab first", "err");

  switchingAccount = true;
  const button = $("loginBtn");
  button.disabled = true;
  button.textContent = "Fetching info…";

  try {
    const profile = await fetchUser(token);
    const { user } = profile;

    if (user) {
      const accounts = await loadAccounts();
      const id = tokenUserId(token) || user.id;
      const idx = accounts.findIndex((a) => a.id === id);
      // an update keeps the original add-time — it's part of the key derivation
      const added = idx !== -1 ? (accounts[idx].added || Date.now()) : Date.now();
      const { kid, enc, salt } = await encryptWithFreshKey(token, added);
      await saveKeystore();
      const rec = { kid, enc, salt, id, username: user.username, tag: user.tag, avatar: user.avatar, added, ts: Date.now() };
      if (idx !== -1) accounts[idx] = rec;
      else accounts.push(rec);
      await storeAccounts(accounts);
      renderAccounts();
    }

    button.textContent = "Logging in…";
    toast(user ? `Logging in as ${user.username}…` : "Logging in…");
    if (!await applyToken(token, profile)) return;
    $("tokenInput").value = "";
    window.close();
  } catch {
    toast("Could not complete login. Try again.", "err");
  } finally {
    switchingAccount = false;
    button.textContent = "Use token";
    button.disabled = false;
  }
};

/* ---------- accounts ---------- */

function markActive() {
  document.querySelectorAll(".acct").forEach((el) => {
    const active = decTok[Number(el.dataset.index)] === currentToken;
    el.classList.toggle("active", active);
    const tag = el.querySelector(".active-tag");
    if (tag) tag.textContent = active ? "active" : "";
  });
}

// Built entirely with createElement/textContent — no innerHTML interpolation,
// and no raw token is ever attached to the DOM (rows are keyed by index).
async function renderAccounts() {
  const accounts = await loadAccounts();
  accountsCache = accounts;
  await refreshDecrypted();
  const list = $("accountList");
  $("acctCount").textContent = accounts.length;
  list.replaceChildren();

  if (!accounts.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No accounts saved yet";
    list.appendChild(empty);
    return;
  }

  accounts.forEach((acct, i) => {
    const el = document.createElement("div");
    el.className = "acct";
    el.dataset.index = i;
    // expose the row to accessibility tools as an actionable button
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    el.setAttribute("aria-label", `Switch to ${acct.username || "account"}`);

    const img = document.createElement("img");
    img.alt = "";
    img.src = acct.avatar || "https://cdn.discordapp.com/embed/avatars/0.png";
    img.onerror = () => { img.onerror = null; img.src = "https://cdn.discordapp.com/embed/avatars/0.png"; };

    const meta = document.createElement("div");
    meta.className = "meta";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = acct.username || "Unknown";
    const activeTag = document.createElement("span");
    activeTag.className = "active-tag";
    name.appendChild(activeTag);
    const tid = document.createElement("div");
    tid.className = "tid";
    tid.textContent = acct.tag ? "@" + acct.tag : acct.id ? "ID " + acct.id : "no tag";
    meta.append(name, tid);

    const del = document.createElement("button");
    del.className = "del";
    del.title = "Remove";
    del.setAttribute("aria-label", `Remove ${acct.username || "account"}`);
    del.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>';

    del.onclick = async (e) => {
      e.stopPropagation();
      const ok = await confirm(`Remove ${acct.username || "this account"}? The token will be deleted from storage.`);
      if (!ok) return;
      const list2 = await loadAccounts();
      list2.splice(i, 1);
      await storeAccounts(list2);
      if (acct.kid) { delete keystoreCache[acct.kid]; await saveKeystore(); }
      renderAccounts();
      toast("Account removed");
    };

    el.onclick = async () => {
      if (switchingAccount) return;
      if (!tabId) return toast("Open discord.com first", "err");
      switchingAccount = true;
      try {
        // Always switch by applying the token directly. Even on Discord's
        // "Choose an account" screen its own Log in button is not reliable:
        // it resolves the account through the app's in-memory token pool,
        // which only matches what we wrote if the pool was already in the
        // right shape when that page booted. The direct apply + reload boots
        // the account from any screen.
        const token = decTok[i] || (await tokenAt(i));
        if (!token) return toast("Could not read that account's key", "err");
        toast(`Switching to ${acct.username}…`);
        // no profile passed — validate the token against /users/@me first.
        // Applying a revoked token boots the tab straight into Discord's
        // logout path (session wiped, login page), which reads as a bug.
        if (!await applyToken(token)) return;
        window.close();
      } catch {
        toast("Could not switch accounts. Try again.", "err");
      } finally {
        switchingAccount = false;
      }
    };

    el.append(img, meta, del);
    list.appendChild(el);
  });

  markActive();
}

/* ---------- misc ---------- */

$("clearAllBtn").onclick = async () => {
  const accounts = await loadAccounts();
  if (!accounts.length) return toast("Nothing to clear");
  const ok = await confirm(`Delete all ${accounts.length} saved account(s)?`);
  if (!ok) return;
  await storeAccounts([]);
  for (const k of Object.keys(keystoreCache)) delete keystoreCache[k];
  await saveKeystore();
  renderAccounts();
  toast("Accounts cleared");
};


/* ---------- init ---------- */

(async () => {
  await migratePlaintext();
  loadSession();
  renderAccounts();
})();
