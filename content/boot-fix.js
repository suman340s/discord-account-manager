// Pre-boot repair for Discord's account-switcher state. Runs at
// document_start in the isolated world (localStorage is shared between
// worlds) before the app reads any state.
//
// Two state pieces the app relies on:
//
// 1. "tokens" — the account token pool, an OBJECT keyed by Discord user id
//    (decoded from each token's first segment). An account switch is resolved
//    with pool[userId]; a missing or stale entry makes the account
//    unswitchable. The legacy array format is migrated into the id-keyed map,
//    and the active token always wins its own account's entry.
//
// 2. "MultiAccountStore" — the persisted users list of Discord's account
//    switcher, stored as {_state: {users, ...}, _version}. Discord caps this
//    list at FIVE: every gateway connect, if the list holds more than five
//    entries, it evicts everything past the fifth — and the eviction removes
//    the evicted user's token from the pool too. If the evicted user is the
//    one just logged in, the eviction DELETES THE ACTIVE TOKEN itself, and
//    the boot lands on the login page. That is exactly what breaks refresh
//    persistence once more than five accounts have collected in the
//    switcher. This repair keeps the list at five or fewer with the ACTIVE
//    account's entry always inside (moved to the most-recent position and
//    marked token-valid), dropping the oldest entries instead — the same cap
//    Discord itself enforces, minus the session destruction.
//
// No messaging, no network, no logging.

(() => {
  try {
    const rawToken = window.localStorage.getItem("token");
    if (!rawToken) return; // no active session to protect
    let active;
    try { active = JSON.parse(rawToken); } catch (_) { return; }
    if (typeof active !== "string" || !active) return;

    const userId = (t) => {
      try {
        const seg = (t.split(".")[0] || "").replace(/-/g, "+").replace(/_/g, "/");
        const m = atob(seg).match(/\d{15,20}/);
        return m ? m[0] : null;
      } catch (_) { return null; }
    };

    const activeId = userId(active);
    if (activeId == null) return; // cannot place the active token — leave it alone

    /* --- 1. token pool ("tokens") --- */

    const rawList = window.localStorage.getItem("tokens");
    if (rawList != null) {
      let map;
      try {
        const parsed = JSON.parse(rawList);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          map = parsed;
        } else if (Array.isArray(parsed)) {
          // legacy array format — migrate entries into the id-keyed map;
          // the active token sat last in that list, so later entries win
          map = {};
          for (const e of parsed) {
            const v = typeof e === "string" ? e
              : e && typeof e === "object" && typeof e.token === "string" ? e.token
              : null;
            const uid = v != null ? userId(v) : null;
            if (uid != null) map[uid] = v;
          }
        } else {
          map = null; // unrecognized format — leave it alone
        }
      } catch (_) {
        map = null;
      }
      if (map != null) {
        map[activeId] = active; // one entry per account, always the active token
        const serialized = JSON.stringify(map);
        if (serialized !== rawList) window.localStorage.setItem("tokens", serialized);
      }
    }

    /* --- 2. switcher users list ("MultiAccountStore") --- */

    const rawStore = window.localStorage.getItem("MultiAccountStore");
    if (rawStore == null) return; // the app creates its own state
    let state;
    try {
      const parsed = JSON.parse(rawStore);
      if (!parsed || typeof parsed !== "object" || !parsed._state || typeof parsed._state !== "object") return;
      state = parsed;
    } catch (_) {
      return;
    }
    const users = state._state.users;
    if (!Array.isArray(users)) return;

    let changed = false;
    // drop junk entries (no usable id)
    const clean = users.filter((u) => u && typeof u.id === "string" && /^\d{15,20}$/.test(u.id));
    if (clean.length !== users.length) changed = true;

    // the active account's entry, present and valid
    let activeEntry = null;
    const rest = [];
    for (const u of clean) {
      if (u.id === activeId) {
        activeEntry = u;
        if (u.tokenStatus !== 2) { u.tokenStatus = 2; changed = true; }
      } else {
        rest.push(u);
      }
    }
    if (activeEntry == null) {
      // a minimal entry is enough: CONNECTION_OPEN fills in the profile and
      // marks the token valid on the next connect
      activeEntry = { id: activeId, tokenStatus: 2, pushSyncToken: null };
      changed = true;
    }

    // most-recent position last, matching where the app itself pushes entries
    const trimmed = rest.slice(-4); // keep the four newest others; active always survives
    const out = [...trimmed, activeEntry];
    if (out.length !== clean.length || out[out.length - 1] !== activeEntry) changed = true;

    if (!changed) return;
    state._state.users = out;
    const serialized = JSON.stringify(state);
    if (serialized !== rawStore) window.localStorage.setItem("MultiAccountStore", serialized);
  } catch (_) {}
})();
