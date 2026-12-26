/* Moneta To-Do — front-end logic (no framework, no build step). */

(function () {
  "use strict";

  const ACTIVE_KEY = "moneta.activeList";
  const THEME_KEY = "moneta.theme";
  const CUSTOM_KEY = "moneta.customTheme";
  const DEFAULT_CUSTOM = { accent: "#1a7f5f", bg: "#f1f5f9" };

  const $ = (id) => document.getElementById(id);

  const els = {
    skipLink: $("skip-link"),

    authView: $("auth-view"),
    authTabs: $("auth-tabs"),
    authForm: $("auth-form"),
    authTitle: $("auth-title"),
    authSubtitle: $("auth-subtitle"),
    authEmail: $("auth-email"),
    authPassword: $("auth-password"),
    authConfirm: $("auth-confirm"),
    authPasswordLabel: $("auth-password-label"),
    emailField: $("email-field"),
    passwordField: $("password-field"),
    confirmField: $("confirm-field"),
    authSubmit: $("auth-submit"),
    authError: $("auth-error"),
    authNotice: $("auth-notice"),
    authHint: $("password-hint"),
    forgotRow: $("forgot-row"),
    forgotBtn: $("forgot-btn"),
    authBackRow: $("auth-back-row"),
    authBack: $("auth-back"),
    authSwitchRow: $("auth-switch-row"),
    authSwitch: $("auth-switch"),
    authSwitchText: $("auth-switch-text"),
    tabLogin: $("tab-login"),
    tabSignup: $("tab-signup"),

    appView: $("app-view"),
    workspace: $("workspace"),
    userEmail: $("user-email"),
    logoutBtn: $("logout-btn"),

    listNav: $("list-nav"),
    listsEmpty: $("lists-empty"),
    newListBtn: $("new-list-btn"),
    noList: $("no-list"),
    noListBtn: $("no-list-btn"),

    activeList: $("active-list"),
    listTitle: $("list-title"),
    listSharedBadge: $("list-shared-badge"),
    listMeta: $("list-meta"),
    shareListBtn: $("share-list-btn"),
    renameListBtn: $("rename-list-btn"),
    deleteListBtn: $("delete-list-btn"),
    addItemForm: $("add-item-form"),
    addItemInput: $("add-item-input"),
    addItemDue: $("add-item-due"),
    chips: Array.from(document.querySelectorAll(".chip[data-filter]")),
    reorderHint: $("reorder-hint"),
    clearDoneBtn: $("clear-done-btn"),
    itemList: $("item-list"),
    itemsEmpty: $("items-empty"),

    modal: $("modal"),
    modalForm: $("modal-form"),
    modalTitle: $("modal-title"),
    modalMessage: $("modal-message"),
    modalField: $("modal-field"),
    modalInputLabel: $("modal-input-label"),
    modalInput: $("modal-input"),
    modalError: $("modal-error"),
    modalConfirm: $("modal-confirm"),
    modalCancel: $("modal-cancel"),

    shareModal: $("share-modal"),
    shareForm: $("share-form"),
    shareEmail: $("share-email"),
    shareError: $("share-error"),
    shareSubmit: $("share-submit"),
    shareList: $("share-list"),
    shareEmpty: $("share-empty"),
    shareClose: $("share-close"),

    toast: $("toast"),
  };

  const state = {
    user: null,
    lists: [],
    activeListId: null,
    filter: "all",
    editingItemId: null,
    pending: false,
    draggingId: null,
    resetToken: null,
  };

  let authMode = "login";
  let modalConfig = null;
  let toastTimer = null;
  let lastFocused = null;
  let shareListId = null;

  // ---------------------------------------------------------------------
  // API helper
  // ---------------------------------------------------------------------

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  async function api(path, options = {}) {
    const init = {
      method: options.method || "GET",
      headers: {},
      credentials: "same-origin",
    };
    if (options.body !== undefined) {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch {
      throw new ApiError("Could not reach the server. Check your connection and try again.", 0);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const message = data && typeof data.error === "string" ? data.error : "Something went wrong. Please try again.";
      throw new ApiError(message, res.status);
    }
    return data || {};
  }

  // ---------------------------------------------------------------------
  // Small UI helpers
  // ---------------------------------------------------------------------

  function toast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 3200);
  }

  function getStoredActive() {
    try {
      return localStorage.getItem(ACTIVE_KEY);
    } catch {
      return null;
    }
  }

  function storeActive(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_KEY, id);
      else localStorage.removeItem(ACTIVE_KEY);
    } catch {
      /* storage may be disabled; the app still works */
    }
  }

  function handleError(err) {
    if (err && err.status === 401) {
      sessionExpired();
      return;
    }
    toast(err && err.message ? err.message : "Something went wrong. Please try again.");
  }

  // ---------------------------------------------------------------------
  // Themes: Light, Dark and Custom (accent + background colours)
  // ---------------------------------------------------------------------

  function parseHex(hex) {
    if (typeof hex !== "string") return null;
    let h = hex.trim().replace(/^#/, "");
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function toHex(rgb) {
    return "#" + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
  }

  function normalizeHex(value) {
    const rgb = parseHex(value);
    return rgb ? toHex(rgb) : null;
  }

  function mix(hexA, hexB, t) {
    const a = parseHex(hexA);
    const b = parseHex(hexB);
    if (!a || !b) return hexA;
    return toHex(a.map((v, i) => v + (b[i] - v) * t));
  }

  function darken(hex, amount) {
    return mix(hex, "#000000", amount);
  }

  function rgba(hex, alpha) {
    const c = parseHex(hex);
    return c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha})` : hex;
  }

  function luminance(hex) {
    const c = parseHex(hex);
    if (!c) return 1;
    const [r, g, b] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const CUSTOM_VARS = [
    "--bg", "--surface", "--surface-2", "--ink", "--ink-soft", "--muted", "--foot-ink", "--label",
    "--line", "--line-strong", "--row-line", "--card-border", "--brand", "--brand-dark", "--brand-soft",
    "--brand-hi", "--brand-lo", "--on-brand", "--overdue", "--overdue-soft", "--overdue-line",
    "--due-soft", "--due-ink", "--input-bg", "--placeholder", "--hover", "--badge-bg", "--tab-bg",
    "--tab-active-bg", "--topbar-bg", "--modal-bg", "--focus-ring", "--auth-glow-1", "--auth-glow-2",
  ];

  function customPalette(accent, bg) {
    if (luminance(bg) >= 0.45) {
      const line = darken(bg, 0.08);
      const surface = mix(bg, "#ffffff", 0.85);
      return {
        "--bg": bg,
        "--surface": surface,
        "--surface-2": mix(bg, "#ffffff", 0.5),
        "--ink": "#17212e",
        "--ink-soft": "#2b3849",
        "--muted": "#5b6879",
        "--foot-ink": "#7c8898",
        "--label": "#334155",
        "--line": line,
        "--line-strong": darken(bg, 0.16),
        "--row-line": mix(bg, "#ffffff", 0.45),
        "--card-border": rgba(line, 0.9),
        "--brand": accent,
        "--brand-dark": darken(accent, 0.25),
        "--brand-soft": mix(accent, "#ffffff", 0.86),
        "--brand-hi": mix(accent, "#ffffff", 0.12),
        "--brand-lo": darken(accent, 0.18),
        "--on-brand": luminance(accent) > 0.6 ? "#06251c" : "#ffffff",
        "--overdue": "#b42318",
        "--overdue-soft": "#fee4e2",
        "--overdue-line": "#f5b5ae",
        "--due-soft": mix(bg, "#ffffff", 0.45),
        "--due-ink": "#475569",
        "--input-bg": mix(bg, "#ffffff", 0.9),
        "--placeholder": "#8b97a7",
        "--hover": mix(bg, "#ffffff", 0.4),
        "--badge-bg": mix(bg, "#ffffff", 0.45),
        "--tab-bg": mix(bg, "#ffffff", 0.45),
        "--tab-active-bg": surface,
        "--topbar-bg": rgba(surface, 0.92),
        "--modal-bg": surface,
        "--focus-ring": rgba(accent, 0.18),
        "--auth-glow-1": rgba(accent, 0.16),
        "--auth-glow-2": rgba(accent, 0.12),
      };
    }

    const surface = mix(bg, "#ffffff", 0.07);
    const line = mix(bg, "#ffffff", 0.15);
    return {
      "--bg": bg,
      "--surface": surface,
      "--surface-2": mix(bg, "#ffffff", 0.12),
      "--ink": "#e8eef5",
      "--ink-soft": "#d3dde8",
      "--muted": "#9fb0c3",
      "--foot-ink": "#7f90a3",
      "--label": "#c7d3e0",
      "--line": line,
      "--line-strong": mix(bg, "#ffffff", 0.26),
      "--row-line": mix(bg, "#ffffff", 0.1),
      "--card-border": rgba(line, 0.9),
      "--brand": mix(accent, "#ffffff", 0.25),
      "--brand-dark": mix(accent, "#ffffff", 0.55),
      "--brand-soft": mix(accent, bg, 0.75),
      "--brand-hi": mix(accent, "#ffffff", 0.18),
      "--brand-lo": mix(accent, "#000000", 0.2),
      "--on-brand": luminance(accent) > 0.55 ? "#06251c" : "#ffffff",
      "--overdue": "#ff8a7a",
      "--overdue-soft": "#3d1d1a",
      "--overdue-line": "#6b2f28",
      "--due-soft": mix(bg, "#ffffff", 0.12),
      "--due-ink": "#b8c6d6",
      "--input-bg": mix(bg, "#000000", 0.28),
      "--placeholder": "#71839a",
      "--hover": mix(bg, "#ffffff", 0.1),
      "--badge-bg": mix(bg, "#ffffff", 0.12),
      "--tab-bg": mix(bg, "#000000", 0.22),
      "--tab-active-bg": surface,
      "--topbar-bg": rgba(surface, 0.92),
      "--modal-bg": surface,
      "--focus-ring": rgba(mix(accent, "#ffffff", 0.25), 0.3),
      "--auth-glow-1": rgba(accent, 0.16),
      "--auth-glow-2": rgba(accent, 0.1),
    };
  }

  function getTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t === "light" || t === "dark" || t === "custom") return t;
    } catch {
      /* storage may be disabled */
    }
    return "light";
  }

  function getCustom() {
    try {
      const raw = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "null");
      if (raw && typeof raw === "object") {
        return {
          accent: normalizeHex(raw.accent) || DEFAULT_CUSTOM.accent,
          bg: normalizeHex(raw.bg) || DEFAULT_CUSTOM.bg,
        };
      }
    } catch {
      /* ignore bad stored values */
    }
    return { ...DEFAULT_CUSTOM };
  }

  function saveCustom(custom) {
    try {
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom));
    } catch {
      /* storage may be disabled */
    }
  }

  function syncThemeControls() {
    const theme = getTheme();
    const custom = getCustom();
    document.querySelectorAll(".theme-select").forEach((sel) => {
      sel.value = theme;
    });
    document.querySelectorAll(".theme-accent").forEach((input) => {
      input.value = custom.accent;
    });
    document.querySelectorAll(".theme-bg").forEach((input) => {
      input.value = custom.bg;
    });
    document.querySelectorAll(".custom-colors").forEach((box) => {
      box.hidden = theme !== "custom";
    });
  }

  function applyTheme() {
    const root = document.documentElement;
    const theme = getTheme();
    root.dataset.theme = theme;
    root.style.removeProperty("color-scheme");
    for (const prop of CUSTOM_VARS) root.style.removeProperty(prop);

    let custom = null;
    if (theme === "custom") {
      custom = getCustom();
      root.style.setProperty("color-scheme", luminance(custom.bg) < 0.45 ? "dark" : "light");
      const palette = customPalette(custom.accent, custom.bg);
      for (const [prop, value] of Object.entries(palette)) root.style.setProperty(prop, value);
    }
    syncThemeControls();

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", theme === "custom" && custom ? custom.bg : theme === "dark" ? "#0e1620" : "#1a7f5f");
    }
  }

  // ---------------------------------------------------------------------
  // Dates
  // ---------------------------------------------------------------------

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function todayLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatDue(dateStr) {
    const parts = String(dateStr).split("-").map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateStr;
    const [y, m, d] = parts;
    const date = new Date(y, m - 1, d);
    const opts = { month: "short", day: "numeric" };
    if (y !== new Date().getFullYear()) opts.year = "numeric";
    try {
      return new Intl.DateTimeFormat(undefined, opts).format(date);
    } catch {
      return dateStr;
    }
  }

  function isOverdue(item) {
    return Boolean(!item.done && item.dueDate && item.dueDate < todayLocal());
  }

  // ---------------------------------------------------------------------
  // Auth screen
  // ---------------------------------------------------------------------

  function setAuthMode(mode) {
    authMode = mode;
    const isLogin = mode === "login";
    const isSignup = mode === "signup";
    const isForgot = mode === "forgot";
    const isReset = mode === "reset";
    const isCreds = isLogin || isSignup;

    els.authTabs.hidden = !isCreds;
    els.tabLogin.setAttribute("aria-selected", String(isLogin));
    els.tabSignup.setAttribute("aria-selected", String(isSignup));

    els.authTitle.textContent = isSignup
      ? "Create your account"
      : isForgot
        ? "Reset your password"
        : isReset
          ? "Choose a new password"
          : "Welcome back";
    els.authSubtitle.textContent = isSignup
      ? "Sign up with your email and a password. It takes a few seconds."
      : isForgot
        ? "Enter your email address and we will send you a link to choose a new password."
        : isReset
          ? "Enter a new password for your account. The reset link works only once."
          : "Sign in to see your lists and keep your work moving.";
    els.authSubmit.textContent = isSignup
      ? "Create account"
      : isForgot
        ? "Send reset link"
        : isReset
          ? "Save new password"
          : "Sign in";

    els.emailField.hidden = isReset;
    els.passwordField.hidden = isForgot;
    els.confirmField.hidden = !isReset;
    els.authPasswordLabel.textContent = isReset ? "New password" : "Password";
    els.authPassword.placeholder = isReset ? "At least 8 characters" : "Your password";
    els.authHint.hidden = !(isSignup || isReset);
    els.forgotRow.hidden = !isLogin;
    els.authSwitchRow.hidden = !isCreds;
    els.authSwitchText.textContent = isSignup ? "Already have an account?" : "New here?";
    els.authSwitch.textContent = isSignup ? "Sign in" : "Create an account";
    els.authBackRow.hidden = !(isForgot || isReset);
    els.authPassword.setAttribute("autocomplete", isSignup || isReset ? "new-password" : "current-password");
    els.authEmail.setAttribute("aria-invalid", "false");
    els.authPassword.setAttribute("aria-invalid", "false");
    hideAuthError();
    hideAuthNotice();
  }

  function showAuthError(message) {
    els.authError.textContent = message;
    els.authError.hidden = false;
  }

  function hideAuthError() {
    els.authError.textContent = "";
    els.authError.hidden = true;
  }

  function hideAuthNotice() {
    els.authNotice.hidden = true;
    els.authNotice.replaceChildren();
  }

  function showAuthNotice(message, resetUrl) {
    els.authNotice.replaceChildren();
    const text = document.createElement("p");
    text.className = "notice-text";
    text.textContent = message;
    els.authNotice.appendChild(text);

    if (resetUrl) {
      const link = document.createElement("a");
      link.href = resetUrl;
      link.className = "notice-link";
      link.textContent = "Open your reset link";
      els.authNotice.appendChild(link);

      const note = document.createElement("p");
      note.className = "notice-note";
      note.textContent = "Email delivery is not set up yet, so the one-time link is shown here. It expires in 30 minutes.";
      els.authNotice.appendChild(note);
    }
    els.authNotice.hidden = false;
    els.authNotice.focus();
  }

  function showAuth(message) {
    state.user = null;
    state.lists = [];
    state.activeListId = null;
    state.editingItemId = null;
    state.filter = "all";
    state.resetToken = null;
    els.skipLink.hidden = true;
    els.appView.hidden = true;
    els.authView.hidden = false;
    els.authForm.reset();
    setAuthMode("login");
    if (message) showAuthError(message);
    document.title = "Moneta To-Do";
    (els.authEmail.value ? els.authPassword : els.authEmail).focus();
  }

  function sessionExpired() {
    closeModal();
    closeShareModal();
    showAuth("Your session ended. Sign in again to continue.");
  }

  async function handleAuthSubmit(event) {
    event.preventDefault();
    if (state.pending) return;
    hideAuthError();
    hideAuthNotice();

    const email = els.authEmail.value;
    const password = els.authPassword.value;
    const isCreds = authMode === "login" || authMode === "signup";

    if (authMode === "forgot") {
      if (!email.trim()) {
        els.authEmail.setAttribute("aria-invalid", "true");
        showAuthError("Enter your email address.");
        els.authEmail.focus();
        return;
      }
      state.pending = true;
      els.authSubmit.disabled = true;
      const label = els.authSubmit.textContent;
      els.authSubmit.textContent = "Sending…";
      try {
        const data = await api("/api/auth/forgot", { method: "POST", body: { email } });
        showAuthNotice(data.message || "If an account exists for that email, we sent a reset link.", data.resetUrl || null);
        if (!data.resetUrl) {
          els.authEmail.value = "";
        }
      } catch (err) {
        showAuthError(err.message);
      } finally {
        state.pending = false;
        els.authSubmit.disabled = false;
        els.authSubmit.textContent = label;
      }
      return;
    }

    if (authMode === "reset") {
      if (!password) {
        els.authPassword.setAttribute("aria-invalid", "true");
        showAuthError("Enter a new password.");
        els.authPassword.focus();
        return;
      }
      if (password.length < 8) {
        els.authPassword.setAttribute("aria-invalid", "true");
        showAuthError("Use at least 8 characters for your password.");
        els.authPassword.focus();
        return;
      }
      if (password !== els.authConfirm.value) {
        els.authConfirm.setAttribute("aria-invalid", "true");
        showAuthError("The two passwords do not match.");
        els.authConfirm.focus();
        return;
      }
      state.pending = true;
      els.authSubmit.disabled = true;
      const label = els.authSubmit.textContent;
      els.authSubmit.textContent = "Saving…";
      try {
        const data = await api("/api/auth/reset", {
          method: "POST",
          body: { token: state.resetToken, password },
        });
        els.authForm.reset();
        state.resetToken = null;
        if (window.location.pathname !== "/") window.history.replaceState({}, "", "/");
        enterApp(data.user);
        toast("Password changed. You are signed in.");
      } catch (err) {
        showAuthError(err.message);
      } finally {
        state.pending = false;
        els.authSubmit.disabled = false;
        els.authSubmit.textContent = label;
      }
      return;
    }

    if (!isCreds) return;

    const isSignup = authMode === "signup";
    state.pending = true;
    els.authSubmit.disabled = true;
    const originalLabel = els.authSubmit.textContent;
    els.authSubmit.textContent = isSignup ? "Creating account…" : "Signing in…";

    try {
      const data = await api(isSignup ? "/api/auth/signup" : "/api/auth/login", {
        method: "POST",
        body: { email, password },
      });
      els.authForm.reset();
      enterApp(data.user);
    } catch (err) {
      showAuthError(err.message);
    } finally {
      state.pending = false;
      els.authSubmit.disabled = false;
      els.authSubmit.textContent = originalLabel;
    }
  }

  async function handleLogout() {
    els.logoutBtn.disabled = true;
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      /* Even if the request fails, clear the local screen. */
    } finally {
      els.logoutBtn.disabled = false;
      storeActive(null);
      showAuth();
      toast("You are logged out.");
    }
  }

  // ---------------------------------------------------------------------
  // Enter app and load data
  // ---------------------------------------------------------------------

  function enterApp(user) {
    state.user = user;
    els.userEmail.textContent = user.email;
    els.userEmail.title = user.email;
    els.authView.hidden = true;
    els.appView.hidden = false;
    els.skipLink.hidden = false;
    document.title = "Your lists · Moneta To-Do";
    state.activeListId = null;
    state.filter = "all";
    state.editingItemId = null;
    loadLists();
  }

  async function loadLists() {
    try {
      const data = await api("/api/lists");
      state.lists = Array.isArray(data.lists) ? data.lists : [];
      const stored = getStoredActive();
      if (!state.lists.some((l) => l.id === state.activeListId)) {
        state.activeListId = state.lists.some((l) => l.id === stored)
          ? stored
          : state.lists.length
            ? state.lists[0].id
            : null;
      }
      render();
    } catch (err) {
      handleError(err);
    }
  }

  function getActiveList() {
    return state.lists.find((l) => l.id === state.activeListId) || null;
  }

  function selectList(id) {
    state.activeListId = id;
    state.filter = "all";
    state.editingItemId = null;
    storeActive(id);
    render();
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------

  function render() {
    renderNav();
    renderContent();
  }

  function renderNav() {
    els.listNav.replaceChildren();
    els.listsEmpty.hidden = state.lists.length > 0;

    for (const list of state.lists) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "list-link";
      if (list.id === state.activeListId) btn.setAttribute("aria-current", "true");

      const name = document.createElement("span");
      name.className = "name";
      name.textContent = list.name;
      btn.title = list.isOwner === false && list.sharedBy ? `${list.name} — shared by ${list.sharedBy}` : list.name;

      const right = document.createElement("span");
      right.className = "list-link-right";

      if (list.isOwner === false) {
        const tag = document.createElement("span");
        tag.className = "shared-tag";
        tag.textContent = "Shared";
        right.appendChild(tag);
      }

      // Count from the local items so the badge always matches the list view.
      const openCount = list.items.filter((i) => !i.done).length;
      const count = document.createElement("span");
      count.className = "count" + (openCount === 0 ? " zero" : "");
      count.textContent = String(openCount);
      const label = openCount === 1 ? "1 open item" : `${openCount} open items`;
      count.setAttribute("aria-label", label);
      right.appendChild(count);

      btn.append(name, right);
      btn.addEventListener("click", () => selectList(list.id));
      li.appendChild(btn);
      els.listNav.appendChild(li);
    }
  }

  function renderContent() {
    const list = getActiveList();
    els.noList.hidden = Boolean(list);
    els.activeList.hidden = !list;
    if (!list) return;

    const isOwner = list.isOwner !== false;
    const doneCount = list.items.filter((i) => i.done).length;
    const openCount = list.items.length - doneCount;
    const overdueCount = list.items.filter(isOverdue).length;

    els.listTitle.textContent = list.name;
    els.listSharedBadge.hidden = isOwner;
    els.shareListBtn.hidden = !isOwner;
    els.renameListBtn.hidden = !isOwner;
    els.deleteListBtn.hidden = !isOwner;

    const metaParts = [];
    if (!isOwner && list.sharedBy) metaParts.push(`Shared by ${list.sharedBy}`);
    if (list.items.length === 0) {
      metaParts.push("No items yet");
    } else {
      metaParts.push(`${openCount} open`);
      metaParts.push(`${doneCount} done`);
      if (overdueCount > 0) metaParts.push(`${overdueCount} overdue`);
    }
    els.listMeta.textContent = metaParts.join(" · ");

    for (const chip of els.chips) {
      chip.setAttribute("aria-pressed", String(chip.dataset.filter === state.filter));
    }
    els.clearDoneBtn.hidden = doneCount === 0;
    els.reorderHint.hidden = state.filter === "all" || list.items.length < 2;

    const visible = list.items.filter((item) => {
      if (state.filter === "open") return !item.done;
      if (state.filter === "done") return item.done;
      return true;
    });

    els.itemList.replaceChildren();
    for (const item of visible) {
      els.itemList.appendChild(renderItem(list, item));
    }

    els.itemsEmpty.hidden = visible.length > 0;
    if (visible.length === 0) {
      els.itemsEmpty.textContent =
        list.items.length === 0
          ? "No items yet. Add your first task above."
          : state.filter === "open"
            ? "No open items. Everything is done."
            : "No done items yet. Tick an item when you finish it.";
    }

    const editInput = els.itemList.querySelector(".edit-form input[type='text']");
    if (editInput) {
      editInput.focus();
      editInput.select();
    }
  }

  function renderDueChip(item, overdue) {
    if (!item.dueDate) return null;
    const chip = document.createElement("span");
    chip.className = "due-chip" + (overdue ? " due-overdue" : "") + (item.done ? " due-done" : "");
    const label = formatDue(item.dueDate);
    chip.textContent = overdue ? `Overdue · ${label}` : `Due ${label}`;
    chip.title = `Due date: ${item.dueDate}`;
    return chip;
  }

  function clearDropMarkers() {
    els.itemList.querySelectorAll(".drop-before, .drop-after").forEach((node) => {
      node.classList.remove("drop-before", "drop-after");
    });
  }

  function renderItem(list, item) {
    const overdue = isOverdue(item);
    const li = document.createElement("li");
    li.className = "item" + (item.done ? " done" : "") + (overdue ? " overdue" : "");
    li.dataset.id = item.id;

    const editable = state.editingItemId === item.id;
    const canDrag = state.filter === "all" && !editable;
    if (state.filter === "all") {
      li.draggable = true;
    }

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = item.done;
    checkbox.setAttribute(
      "aria-label",
      item.done ? `Mark "${item.text}" as not done` : `Mark "${item.text}" as done`
    );
    checkbox.addEventListener("change", () => toggleItem(list, item, checkbox));

    if (editable) {
      const form = document.createElement("form");
      form.className = "edit-form";
      form.noValidate = true;

      const input = document.createElement("input");
      input.type = "text";
      input.value = item.text;
      input.maxLength = 500;
      input.setAttribute("aria-label", "Edit item text");
      input.autocomplete = "off";

      const dueInput = document.createElement("input");
      dueInput.type = "date";
      dueInput.className = "edit-due";
      dueInput.value = item.dueDate || "";
      dueInput.setAttribute("aria-label", "Due date (optional)");
      dueInput.title = "Due date (optional)";

      const save = document.createElement("button");
      save.type = "submit";
      save.className = "btn primary small";
      save.textContent = "Save";

      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "btn ghost small";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => {
        state.editingItemId = null;
        render();
        focusEditButton(item.id);
      });

      form.addEventListener("submit", (event) => {
        event.preventDefault();
        saveItem(list, item, input.value, dueInput.value, save);
      });

      form.append(input, dueInput, save, cancel);
      li.append(checkbox, form);
      return li;
    }

    const actionWrap = document.createElement("div");
    actionWrap.className = "item-main";

    const text = document.createElement("span");
    text.className = "item-text";
    text.textContent = item.text;
    actionWrap.appendChild(text);

    const chip = renderDueChip(item, overdue);
    if (chip) actionWrap.appendChild(chip);

    const actions = document.createElement("div");
    actions.className = "item-actions";

    if (state.filter === "all" && list.items.length > 1) {
      const position = list.items.findIndex((i) => i.id === item.id);

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "icon-btn move-btn";
      upBtn.textContent = "↑";
      upBtn.dataset.action = "up";
      upBtn.dataset.id = item.id;
      upBtn.disabled = position <= 0;
      upBtn.title = "Move up";
      upBtn.setAttribute("aria-label", `Move "${item.text}" up`);
      upBtn.addEventListener("click", () => moveItem(list, item.id, -1, "up"));

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "icon-btn move-btn";
      downBtn.textContent = "↓";
      downBtn.dataset.action = "down";
      downBtn.dataset.id = item.id;
      downBtn.disabled = position === -1 || position >= list.items.length - 1;
      downBtn.title = "Move down";
      downBtn.setAttribute("aria-label", `Move "${item.text}" down`);
      downBtn.addEventListener("click", () => moveItem(list, item.id, 1, "down"));

      actions.append(upBtn, downBtn);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "icon-btn";
    editBtn.textContent = "Edit";
    editBtn.dataset.action = "edit";
    editBtn.dataset.id = item.id;
    editBtn.setAttribute("aria-label", `Edit "${item.text}"`);
    editBtn.addEventListener("click", () => {
      state.editingItemId = item.id;
      render();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "icon-btn remove";
    delBtn.textContent = "Delete";
    delBtn.dataset.action = "delete";
    delBtn.dataset.id = item.id;
    delBtn.setAttribute("aria-label", `Delete "${item.text}"`);
    delBtn.addEventListener("click", () => deleteItem(list, item, delBtn));

    actions.append(editBtn, delBtn);

    if (canDrag) {
      const handle = document.createElement("span");
      handle.className = "drag-handle";
      handle.setAttribute("aria-hidden", "true");
      handle.title = "Drag to reorder";
      handle.textContent = "⋮⋮";
      li.append(handle);
    }

    li.append(checkbox, actionWrap, actions);

    if (canDrag) {
      li.addEventListener("dragstart", (event) => {
        if (event.target.closest("input, button, form, a, select, textarea")) {
          event.preventDefault();
          return;
        }
        state.draggingId = item.id;
        event.dataTransfer.effectAllowed = "move";
        try {
          event.dataTransfer.setData("text/plain", item.id);
        } catch {
          /* some browsers block custom data */
        }
        li.classList.add("dragging");
      });
      li.addEventListener("dragend", () => {
        state.draggingId = null;
        li.classList.remove("dragging");
        clearDropMarkers();
      });
      li.addEventListener("dragover", (event) => {
        if (!state.draggingId || state.draggingId === item.id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = li.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        clearDropMarkers();
        li.classList.add(after ? "drop-after" : "drop-before");
      });
      li.addEventListener("dragleave", () => {
        li.classList.remove("drop-before", "drop-after");
      });
      li.addEventListener("drop", (event) => {
        event.preventDefault();
        const draggedId = state.draggingId || event.dataTransfer.getData("text/plain");
        if (!draggedId || draggedId === item.id) return;
        const after = li.classList.contains("drop-after");
        clearDropMarkers();
        state.draggingId = null;
        const fromIndex = list.items.findIndex((i) => i.id === draggedId);
        if (fromIndex === -1) return;
        const previous = list.items.slice();
        const [moved] = list.items.splice(fromIndex, 1);
        let targetIndex = list.items.findIndex((i) => i.id === item.id);
        if (targetIndex === -1) {
          list.items = previous;
          return;
        }
        if (after) targetIndex += 1;
        list.items.splice(targetIndex, 0, moved);
        render();
        persistOrder(list, previous);
        focusMoveButton(draggedId, after ? "down" : "up");
      });
    }

    return li;
  }

  function focusEditButton(itemId) {
    const btn = els.itemList.querySelector(`.icon-btn[data-action="edit"][data-id="${CSS.escape(itemId)}"]`);
    if (btn) btn.focus();
  }

  function focusCheckbox(itemId) {
    const box = els.itemList.querySelector(`.item[data-id="${CSS.escape(itemId)}"] input[type="checkbox"]`);
    if (box) box.focus();
  }

  function focusMoveButton(itemId, action) {
    const primary = els.itemList.querySelector(
      `.icon-btn[data-action="${action}"][data-id="${CSS.escape(itemId)}"]`
    );
    if (primary && !primary.disabled) {
      primary.focus();
      return;
    }
    const otherAction = action === "up" ? "down" : "up";
    const other = els.itemList.querySelector(
      `.icon-btn[data-action="${otherAction}"][data-id="${CSS.escape(itemId)}"]`
    );
    if (other && !other.disabled) other.focus();
  }

  // ---------------------------------------------------------------------
  // Reordering
  // ---------------------------------------------------------------------

  async function persistOrder(list, previous) {
    const itemIds = list.items.map((i) => i.id);
    try {
      await api(`/api/lists/${encodeURIComponent(list.id)}/reorder`, {
        method: "POST",
        body: { itemIds },
      });
    } catch (err) {
      list.items = previous;
      render();
      handleError(err);
    }
  }

  function moveItem(list, itemId, delta, direction) {
    if (!list) return;
    const index = list.items.findIndex((i) => i.id === itemId);
    const target = index + delta;
    if (index === -1 || target < 0 || target >= list.items.length) return;

    const previous = list.items.slice();
    [list.items[index], list.items[target]] = [list.items[target], list.items[index]];
    render();
    persistOrder(list, previous);
    focusMoveButton(itemId, direction);
  }

  // ---------------------------------------------------------------------
  // Item actions
  // ---------------------------------------------------------------------

  async function addItem(event) {
    event.preventDefault();
    const list = getActiveList();
    if (!list || state.pending) return;

    const text = els.addItemInput.value.trim();
    if (!text) {
      toast("Enter the item text.");
      els.addItemInput.focus();
      return;
    }
    const dueDate = els.addItemDue.value || null;

    state.pending = true;
    const submitBtn = els.addItemForm.querySelector("button[type='submit']");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const data = await api(`/api/lists/${encodeURIComponent(list.id)}/items`, {
        method: "POST",
        body: { text, dueDate },
      });
      list.items.push({
        id: data.item.id,
        text: data.item.text,
        done: false,
        dueDate: data.item.dueDate || null,
        createdAt: data.item.createdAt,
      });
      if (state.filter === "done") state.filter = "all";
      els.addItemInput.value = "";
      els.addItemDue.value = "";
      render();
      els.addItemInput.focus();
    } catch (err) {
      handleError(err);
    } finally {
      state.pending = false;
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function toggleItem(list, item, checkbox) {
    if (state.pending) {
      checkbox.checked = item.done;
      return;
    }
    const nextDone = checkbox.checked;
    state.pending = true;
    checkbox.disabled = true;
    try {
      const data = await api(`/api/items/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        body: { done: nextDone },
      });
      item.done = Boolean(data.item.done);
      render();
      focusCheckbox(item.id);
    } catch (err) {
      checkbox.checked = item.done;
      checkbox.disabled = false;
      handleError(err);
    } finally {
      state.pending = false;
    }
  }

  async function saveItem(list, item, rawText, rawDue, saveBtn) {
    const text = rawText.trim();
    if (!text) {
      toast("Enter the item text.");
      return;
    }
    const dueDate = rawDue || null;
    const currentDue = item.dueDate || null;

    if (text === item.text && dueDate === currentDue) {
      state.editingItemId = null;
      render();
      focusEditButton(item.id);
      return;
    }
    if (state.pending) return;
    state.pending = true;
    if (saveBtn) saveBtn.disabled = true;
    try {
      const data = await api(`/api/items/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        body: { text, dueDate },
      });
      item.text = data.item.text;
      item.dueDate = data.item.dueDate || null;
      state.editingItemId = null;
      render();
      focusEditButton(item.id);
    } catch (err) {
      if (saveBtn) saveBtn.disabled = false;
      handleError(err);
    } finally {
      state.pending = false;
    }
  }

  async function deleteItem(list, item, button) {
    if (state.pending) return;
    state.pending = true;
    button.disabled = true;
    try {
      await api(`/api/items/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      list.items = list.items.filter((i) => i.id !== item.id);
      if (state.editingItemId === item.id) state.editingItemId = null;
      render();
    } catch (err) {
      button.disabled = false;
      handleError(err);
    } finally {
      state.pending = false;
    }
  }

  async function clearDone() {
    const list = getActiveList();
    if (!list || state.pending) return;
    const doneItems = list.items.filter((i) => i.done);
    if (doneItems.length === 0) return;
    state.pending = true;
    els.clearDoneBtn.disabled = true;
    try {
      for (const item of doneItems) {
        await api(`/api/items/${encodeURIComponent(item.id)}`, { method: "DELETE" });
        list.items = list.items.filter((i) => i.id !== item.id);
      }
      render();
      toast(doneItems.length === 1 ? "Completed item cleared." : "Completed items cleared.");
    } catch (err) {
      handleError(err);
      loadLists();
    } finally {
      state.pending = false;
      els.clearDoneBtn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------
  // Dialogs and focus handling
  // ---------------------------------------------------------------------

  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function openDialog() {
    if (!els.shareModal.hidden) return els.shareModal.querySelector(".modal-card");
    if (!els.modal.hidden) return els.modal.querySelector(".modal-card");
    return null;
  }

  function trapTab(event) {
    const dialog = openDialog();
    if (!dialog) return;
    const items = Array.from(dialog.querySelectorAll(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function restoreFocus() {
    if (lastFocused && document.contains(lastFocused) && !lastFocused.disabled) {
      lastFocused.focus();
    }
    lastFocused = null;
  }

  // ---------------------------------------------------------------------
  // Modal (new list, rename list, delete confirmation)
  // ---------------------------------------------------------------------

  function openModal(config) {
    modalConfig = config;
    lastFocused = document.activeElement;
    els.modalTitle.textContent = config.title;
    els.modalMessage.hidden = !config.message;
    els.modalMessage.textContent = config.message || "";

    els.modalField.hidden = !config.input;
    if (config.input) {
      els.modalInputLabel.textContent = config.inputLabel || "Name";
      els.modalInput.placeholder = config.placeholder || "";
      els.modalInput.maxLength = config.maxLength || 100;
      els.modalInput.value = config.initialValue || "";
    }

    els.modalError.hidden = true;
    els.modalError.textContent = "";
    els.modalConfirm.textContent = config.confirmLabel || "Save";
    els.modalConfirm.className = "btn " + (config.danger ? "danger" : "primary");
    els.modalConfirm.disabled = false;
    els.modal.hidden = false;

    if (config.input) {
      els.modalInput.focus();
      els.modalInput.select();
    } else {
      els.modalCancel.focus();
    }
  }

  function closeModal() {
    if (els.modal.hidden) return;
    els.modal.hidden = true;
    modalConfig = null;
    els.modalForm.reset();
    restoreFocus();
  }

  function showModalError(message) {
    els.modalError.textContent = message;
    els.modalError.hidden = false;
  }

  async function handleModalSubmit(event) {
    event.preventDefault();
    if (!modalConfig || els.modalConfirm.disabled) return;

    let value;
    if (modalConfig.input) {
      value = els.modalInput.value.trim().replace(/\s+/g, " ");
      if (!value) {
        showModalError(modalConfig.inputLabel === "List name" ? "Enter a list name." : "Enter a value.");
        els.modalInput.focus();
        return;
      }
    }

    els.modalConfirm.disabled = true;
    try {
      const errorMessage = await modalConfig.onSubmit(value);
      if (errorMessage) {
        showModalError(errorMessage);
        els.modalConfirm.disabled = false;
        if (modalConfig && modalConfig.input) els.modalInput.focus();
        return;
      }
      closeModal();
    } catch (err) {
      if (err && err.status === 401) {
        closeModal();
        sessionExpired();
        return;
      }
      showModalError(err && err.message ? err.message : "Something went wrong. Please try again.");
      els.modalConfirm.disabled = false;
    }
  }

  function promptNewList() {
    openModal({
      title: "New list",
      message: "Give the list a short name. You can rename it later.",
      input: true,
      inputLabel: "List name",
      placeholder: "e.g. Data Analysis course",
      initialValue: "",
      confirmLabel: "Create list",
      onSubmit: async (name) => {
        const data = await api("/api/lists", { method: "POST", body: { name } });
        const list = {
          id: data.list.id,
          name: data.list.name,
          items: [],
          openCount: 0,
          isOwner: true,
          sharedBy: null,
          createdAt: data.list.createdAt,
        };
        state.lists.push(list);
        state.activeListId = list.id;
        state.filter = "all";
        state.editingItemId = null;
        storeActive(list.id);
        render();
        toast("List created.");
      },
    });
  }

  function promptRenameList() {
    const list = getActiveList();
    if (!list || list.isOwner === false) return;
    openModal({
      title: "Rename list",
      input: true,
      inputLabel: "List name",
      placeholder: "List name",
      initialValue: list.name,
      confirmLabel: "Save name",
      onSubmit: async (name) => {
        const data = await api(`/api/lists/${encodeURIComponent(list.id)}`, {
          method: "PATCH",
          body: { name },
        });
        list.name = data.list.name;
        render();
        toast("List renamed.");
      },
    });
  }

  function promptDeleteList() {
    const list = getActiveList();
    if (!list || list.isOwner === false) return;
    const count = list.items.length;
    const itemWord = count === 1 ? "1 item" : `${count} items`;
    openModal({
      title: "Delete this list?",
      message:
        count > 0
          ? `"${list.name}" and its ${itemWord} will be deleted. This cannot be undone.`
          : `"${list.name}" will be deleted. This cannot be undone.`,
      confirmLabel: "Delete list",
      danger: true,
      onSubmit: async () => {
        const index = state.lists.findIndex((l) => l.id === list.id);
        await api(`/api/lists/${encodeURIComponent(list.id)}`, { method: "DELETE" });
        state.lists = state.lists.filter((l) => l.id !== list.id);
        if (state.activeListId === list.id) {
          const next = state.lists[index] || state.lists[index - 1] || null;
          state.activeListId = next ? next.id : null;
          state.filter = "all";
          state.editingItemId = null;
          storeActive(state.activeListId);
        }
        render();
        toast("List deleted.");
      },
    });
  }

  // ---------------------------------------------------------------------
  // Share dialog
  // ---------------------------------------------------------------------

  function showShareError(message) {
    els.shareError.textContent = message;
    els.shareError.hidden = false;
  }

  function hideShareError() {
    els.shareError.textContent = "";
    els.shareError.hidden = true;
  }

  function openShareModal() {
    const list = getActiveList();
    if (!list || list.isOwner === false) return;
    shareListId = list.id;
    lastFocused = document.activeElement;
    hideShareError();
    els.shareEmail.value = "";
    els.shareModal.hidden = false;
    els.shareEmail.focus();
    loadShares();
  }

  function closeShareModal() {
    if (els.shareModal.hidden) return;
    els.shareModal.hidden = true;
    shareListId = null;
    els.shareForm.reset();
    restoreFocus();
  }

  function renderShares(shares) {
    els.shareList.replaceChildren();
    els.shareEmpty.hidden = shares.length > 0;
    for (const share of shares) {
      const li = document.createElement("li");
      li.className = "share-item";

      const email = document.createElement("span");
      email.className = "share-email";
      email.textContent = share.email;

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "icon-btn remove";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove access for ${share.email}`);
      remove.addEventListener("click", async () => {
        const listId = shareListId;
        if (!listId) return;
        remove.disabled = true;
        try {
          await api(
            `/api/lists/${encodeURIComponent(listId)}/shares/${encodeURIComponent(share.userId)}`,
            { method: "DELETE" }
          );
          await loadShares();
          toast("Access removed.");
        } catch (err) {
          remove.disabled = false;
          if (err.status === 401) {
            closeShareModal();
            sessionExpired();
            return;
          }
          showShareError(err.message);
        }
      });

      li.append(email, remove);
      els.shareList.appendChild(li);
    }
  }

  async function loadShares() {
    if (!shareListId) return;
    try {
      const data = await api(`/api/lists/${encodeURIComponent(shareListId)}/shares`);
      renderShares(Array.isArray(data.shares) ? data.shares : []);
    } catch (err) {
      if (err.status === 401) {
        closeShareModal();
        sessionExpired();
        return;
      }
      showShareError(err.message);
    }
  }

  async function handleShareSubmit(event) {
    event.preventDefault();
    if (!shareListId) return;
    hideShareError();
    const email = els.shareEmail.value.trim();
    if (!email) {
      showShareError("Enter the email address of the person.");
      els.shareEmail.focus();
      return;
    }
    els.shareSubmit.disabled = true;
    try {
      await api(`/api/lists/${encodeURIComponent(shareListId)}/shares`, {
        method: "POST",
        body: { email },
      });
      els.shareEmail.value = "";
      await loadShares();
      toast("List shared.");
    } catch (err) {
      if (err.status === 401) {
        closeShareModal();
        sessionExpired();
        return;
      }
      showShareError(err.message);
    } finally {
      els.shareSubmit.disabled = false;
    }
  }

  // ---------------------------------------------------------------------
  // Events and start-up
  // ---------------------------------------------------------------------

  els.tabLogin.addEventListener("click", () => setAuthMode("login"));
  els.tabSignup.addEventListener("click", () => setAuthMode("signup"));
  els.authSwitch.addEventListener("click", () => {
    setAuthMode(authMode === "login" ? "signup" : "login");
    els.authEmail.focus();
  });
  els.forgotBtn.addEventListener("click", () => {
    els.authPassword.value = "";
    setAuthMode("forgot");
    els.authEmail.focus();
  });
  els.authBack.addEventListener("click", () => {
    state.resetToken = null;
    if (window.location.pathname !== "/") window.history.replaceState({}, "", "/");
    els.authForm.reset();
    setAuthMode("login");
    els.authEmail.focus();
  });
  els.authForm.addEventListener("submit", handleAuthSubmit);

  els.logoutBtn.addEventListener("click", handleLogout);
  els.newListBtn.addEventListener("click", promptNewList);
  els.noListBtn.addEventListener("click", promptNewList);
  els.shareListBtn.addEventListener("click", openShareModal);
  els.renameListBtn.addEventListener("click", promptRenameList);
  els.deleteListBtn.addEventListener("click", promptDeleteList);
  els.addItemForm.addEventListener("submit", addItem);
  els.clearDoneBtn.addEventListener("click", clearDone);

  els.shareForm.addEventListener("submit", handleShareSubmit);
  els.shareClose.addEventListener("click", closeShareModal);
  els.shareModal.querySelectorAll("[data-share-cancel]").forEach((node) => {
    node.addEventListener("click", closeShareModal);
  });

  for (const chip of els.chips) {
    chip.addEventListener("click", () => {
      state.filter = chip.dataset.filter;
      state.editingItemId = null;
      render();
    });
  }

  els.itemList.addEventListener("keydown", (event) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    if (state.filter !== "all" || state.editingItemId) return;
    const li = event.target.closest(".item");
    if (!li) return;
    const list = getActiveList();
    if (!list) return;
    event.preventDefault();
    const direction = event.key === "ArrowUp" ? "up" : "down";
    moveItem(list, li.dataset.id, direction === "up" ? -1 : 1, direction);
  });

  els.modalForm.addEventListener("submit", handleModalSubmit);
  els.modalCancel.addEventListener("click", closeModal);
  els.modal.querySelectorAll("[data-modal-cancel]").forEach((node) => {
    if (node !== els.modalCancel) node.addEventListener("click", closeModal);
  });

  document.querySelectorAll(".theme-select").forEach((sel) => {
    sel.addEventListener("change", () => {
      try {
        localStorage.setItem(THEME_KEY, sel.value);
      } catch {
        /* storage may be disabled */
      }
      applyTheme();
    });
  });

  document.querySelectorAll(".theme-accent").forEach((input) => {
    input.addEventListener("input", () => {
      const custom = getCustom();
      custom.accent = normalizeHex(input.value) || DEFAULT_CUSTOM.accent;
      saveCustom(custom);
      applyTheme();
    });
  });

  document.querySelectorAll(".theme-bg").forEach((input) => {
    input.addEventListener("input", () => {
      const custom = getCustom();
      custom.bg = normalizeHex(input.value) || DEFAULT_CUSTOM.bg;
      saveCustom(custom);
      applyTheme();
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      trapTab(event);
      return;
    }
    if (event.key !== "Escape") return;
    if (!els.shareModal.hidden) {
      closeShareModal();
      return;
    }
    if (!els.modal.hidden) {
      closeModal();
      return;
    }
    if (state.editingItemId) {
      const id = state.editingItemId;
      state.editingItemId = null;
      render();
      focusEditButton(id);
    }
  });

  async function init() {
    applyTheme();
    setAuthMode("login");

    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");
    if (window.location.pathname === "/reset" && token) {
      showAuth();
      state.resetToken = token;
      setAuthMode("reset");
      els.authPassword.focus();
      return;
    }

    try {
      const data = await api("/api/auth/me");
      if (data && data.user) {
        enterApp(data.user);
        return;
      }
    } catch {
      /* Not signed in yet. */
    }
    showAuth();
  }

  init();
})();
