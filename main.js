/*
 * specShell
 * Developer: specArchitect
 * Author: alter.daemon (https://github.com/alterdaemon)
 * License: Apache-2.0; see NOTICE for upstream attribution.
 */

const path = require("path");
const fs = require("fs");
const {
  DEFAULT_SHORTCUTS,
  clampZoomFactor,
  getBrowserUserAgent,
  getChatGPTActionShortcut,
  getInitialUrl,
  getPermissionDecision,
  isAllowedExternalUrl,
  isApplicationUrl,
  isChatGPTSettingsShortcut,
  isNewWindowShortcut,
  isTrustedNavigationUrl,
  loadScriptManifest,
  normalizeSettings,
} = require("./app-logic");
const {
  app,
  BrowserWindow,
  shell,
  globalShortcut,
  Tray,
  Menu,
  nativeImage,
  screen,
  dialog,
} = require("electron");

app.setName("specShell");

let cachedCss = "";
let cachedScripts = [];
let allowQuit = false;
let mainWindow = null;
let tray = null;
let spellCheckEnabled = false;
let zoomFactor = 1;
let vimiumNavigationEnabled = true;
let userAgentMode = "browser";
let userAgentChangePending = false;
let activeUserAgent;
let trustedNavigationHosts = [];
const initialUrl = getInitialUrl(process.env);
const deniedPermissionsLogged = new Set();
const DEFAULT_SHOW_SHORTCUT = "CommandOrControl+Shift+Space";
let showShortcut = DEFAULT_SHOW_SHORTCUT;
let shortcuts = { ...DEFAULT_SHORTCUTS };
const REPO_URL = "https://github.com/specArchitect/specShell";
let cachedVimiumNavigationModule = "";
let cachedSidebarUsageModule = "";
const chatActionsInFlight = new WeakSet();
const securedSessions = new WeakSet();

app.commandLine.appendSwitch("disable-smooth-scrolling");
app.commandLine.appendSwitch("disable-gpu-vsync");
app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");
// Window association must use the public ID, independently of the keyring name.
app.commandLine.appendSwitch("class", "io.github.specarchitect.specshell");

// Capture the unmodified runtime identity before selecting the saved startup mode.
const nativeUserAgent = app.userAgentFallback;

function getConfigRoot() {
  return process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config");
}

function getDataRoot() {
  return process.env.XDG_DATA_HOME || path.join(app.getPath("home"), ".local", "share");
}

function getCacheRoot() {
  return process.env.XDG_CACHE_HOME || path.join(app.getPath("home"), ".cache");
}

const configRoot = getConfigRoot();
const dataRoot = getDataRoot();
const cacheRoot = getCacheRoot();
const appConfigPath = path.join(configRoot, "specshell");
const appDataPath = path.join(dataRoot, "specshell");
const stylesPath = path.join(appConfigPath, "styles");
const scriptsPath = path.join(appConfigPath, "scripts");
const settingsPath = path.join(appConfigPath, "settings.json");
const cachePath = path.join(cacheRoot, "specshell");
const crashDumpsPath = path.join(cachePath, "crashpad");
const vimiumNavigationModulePath = path.join(__dirname, "page-modules", "vimium-navigation.js");

app.setPath("userData", appDataPath);
app.setPath("crashDumps", crashDumpsPath);

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.exit(0);
}

function getExternalCssPath() {
  return path.join(stylesPath, "custom.css");
}

function getBundledCssPath() {
  return path.join(__dirname, "custom.css");
}

function ensureAppPaths() {
  for (const dirPath of [appConfigPath, appDataPath, stylesPath, scriptsPath, cachePath, crashDumpsPath]) {
    try {
      fs.mkdirSync(dirPath, { recursive: true });
    } catch {}
  }
}

function loadCssOnce() {
  const externalCss = getExternalCssPath();
  const bundledCss = getBundledCssPath();

  try {
    if (fs.existsSync(externalCss)) {
      cachedCss = fs.readFileSync(externalCss, "utf8");
      return;
    }
  } catch {}

  try {
    cachedCss = fs.readFileSync(bundledCss, "utf8");
  } catch {
    cachedCss = "";
  }
}

function loadScriptsOnce() {
  cachedScripts = loadScriptManifest(scriptsPath);
}

function loadVimiumNavigationModuleOnce() {
  try {
    cachedVimiumNavigationModule = fs.readFileSync(vimiumNavigationModulePath, "utf8");
  } catch {
    cachedVimiumNavigationModule = "";
  }
}

function loadSidebarUsageModuleOnce() {
  try {
    cachedSidebarUsageModule = fs.readFileSync(path.join(__dirname, "page-modules/sidebar-usage.js"), "utf8");
  } catch {
    cachedSidebarUsageModule = "";
  }
}

function applySidebarUsageDisplay(window = mainWindow) {
  if (!window || window.isDestroyed() || !cachedSidebarUsageModule || !isOnApplicationPage(window)) return;
  return window.webContents.executeJavaScript(cachedSidebarUsageModule);
}

function loadSettings() {
  try {
    const rawSettings = fs.readFileSync(settingsPath, "utf8");
    const settings = normalizeSettings(JSON.parse(rawSettings), {
      spellCheckEnabled,
      showShortcut,
      shortcuts,
      zoomFactor,
      vimiumNavigationEnabled,
      userAgentMode,
      trustedNavigationHosts,
    });
    trustedNavigationHosts = settings.trustedNavigationHosts;
    spellCheckEnabled = settings.spellCheckEnabled;
    showShortcut = settings.showShortcut;
    shortcuts = settings.shortcuts;
    zoomFactor = settings.zoomFactor;
    vimiumNavigationEnabled = settings.vimiumNavigationEnabled;
    userAgentMode = settings.userAgentMode;
  } catch {}
}

function saveSettings() {
  try {
    fs.writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          spellCheckEnabled,
          showShortcut,
          shortcuts,
          zoomFactor,
          vimiumNavigationEnabled,
          userAgentMode,
          trustedNavigationHosts,
        },
        null,
        2
      ) + "\n"
    );
    return true;
  } catch {
    return false;
  }
}

function isOnApplicationPage(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return false;
  }

  try {
    return isApplicationUrl(window.webContents.getURL(), initialUrl);
  } catch {
    return false;
  }
}

function getActionWindow(window) {
  if (window && !window.isDestroyed()) return window;
  return BrowserWindow.getFocusedWindow() || (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
}

function handOffToSystemBrowser(url) {
  if (isAllowedExternalUrl(url)) {
    shell.openExternal(url).catch(() => {});
  }
}

function logDeniedPermission(permission) {
  if (!deniedPermissionsLogged.has(permission)) {
    deniedPermissionsLogged.add(permission);
    console.warn(`Denied web permission request: ${permission}`);
  }
}

function installSessionSecurity(window) {
  const { session } = window.webContents;

  window.webContents.on("select-bluetooth-device", (event, deviceList, callback) => {
    event.preventDefault();
    callback("");
  });
  if (securedSessions.has(session)) return;
  securedSessions.add(session);

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const granted = getPermissionDecision({
      permission,
      requestingUrl: details && details.requestingUrl,
      topLevelUrl: webContents.getURL(),
      initialUrl,
    });
    if (!granted) {
      logDeniedPermission(permission);
    }
    callback(granted);
  });

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    getPermissionDecision({
      permission,
      requestingUrl: (details && details.requestingUrl) || requestingOrigin,
      topLevelUrl: webContents ? webContents.getURL() : "",
      initialUrl,
    })
  );

  session.setDevicePermissionHandler(() => false);
  session.on("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    callback();
  });
  session.on("select-usb-device", (event, details, callback) => {
    event.preventDefault();
    callback();
  });
  session.on("select-serial-port", (event, portList, webContents, callback) => {
    event.preventDefault();
    callback("");
  });
}

function guardNavigation(window) {
  const guard = (event, url) => {
    const target = url || event.url;
    if (isTrustedNavigationUrl(target, { initialUrl, trustedHosts: trustedNavigationHosts })) {
      return;
    }

    event.preventDefault();
    handOffToSystemBrowser(target);
  };

  window.webContents.on("will-navigate", guard);
  window.webContents.on("will-redirect", guard);
}

function temporarilyShowOnAllWorkspaces(window) {
  if (!window || window.isDestroyed() || typeof window.setVisibleOnAllWorkspaces !== "function") {
    return;
  }

  try {
    window.setVisibleOnAllWorkspaces(true);
    setTimeout(() => {
      if (!window.isDestroyed()) {
        try {
          window.setVisibleOnAllWorkspaces(false);
        } catch {}
      }
    }, 1000);
  } catch {}
}

function moveWindowToCurrentDisplay(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  try {
    const currentDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    moveWindowToDisplay(window, currentDisplay);
  } catch {}
}

function moveWindowToDisplay(window, display) {
  if (!window || window.isDestroyed() || !display) {
    return;
  }

  try {
    const bounds = window.getBounds();
    const workArea = display.workArea;
    const x = Math.round(workArea.x + Math.max(0, (workArea.width - bounds.width) / 2));
    const y = Math.round(workArea.y + Math.max(0, (workArea.height - bounds.height) / 2));

    window.setPosition(x, y);
  } catch {}
}

function revealWindow(window = mainWindow) {
  if (!window || window.isDestroyed()) return;

  const currentDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  if (!window.isFocused() && window.isVisible()) {
    window.hide();
  }

  if (window.isMinimized()) {
    window.restore();
  }

  moveWindowToDisplay(window, currentDisplay);
  temporarilyShowOnAllWorkspaces(window);
  window.show();

  if (typeof window.moveTop === "function") {
    try {
      window.moveTop();
    } catch {}
  }

  try {
    if (process.platform === "darwin") {
      app.focus({ steal: true });
    } else {
      app.focus();
    }
  } catch {}

  window.focus();
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  if (mainWindow.isFocused()) {
    mainWindow.hide();
    return;
  }

  revealWindow();
}

function requestQuit() {
  allowQuit = true;
  app.quit();
}

function hideWindow(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.hide();
}

function refreshWindow(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.reload();
}

// Serialized into the page only during a shortcut action. No listeners or
// observers remain installed, and no page/account text leaves the renderer.
function inspectChatActionPage(toggleExpected, watchConfirmation, action, step) {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  };
  const hasDialog = () => [...document.querySelectorAll("[role='dialog'], [role='alertdialog']")].some(element =>
    visible(element) && !(action && action !== "home" && element.getAttribute("role") === "dialog" && element.querySelector('[data-explore-row="destination"]')));
  const blocked = hasDialog();
  // A menu can return focus after its exit animation, even after unmount.
  // Ignore only that return, never the next Tab, Vimium or pointer action.
  const releaseButton = element => {
    if (document.activeElement === element) element.blur();
    const guard = new AbortController();
    const stop = () => guard.abort();
    const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(500)]);
    window.addEventListener("keydown", stop, { capture: true, signal });
    window.addEventListener("pointerdown", stop, { capture: true, signal });
    element.addEventListener("focus", () => { stop(); element.blur(); }, { signal });
  };
  if (action) {
    const all = (selector, root = document) => [...root.querySelectorAll(selector)];
    if (action === "home") {
      if (!blocked) window.__specShellVimiumNavigation?.exitHintMode?.();
      return { blocked };
    }
    const trigger = document.querySelector("[data-specshell-nav-trigger]");
    if (step === "cleanup") {
      if (trigger) releaseButton(trigger);
      trigger?.removeAttribute("data-specshell-nav-trigger");
      return {};
    }
    const owner = trigger?.getAttribute("aria-controls");
    const popups = all('[role="menu"], [role="dialog"]:has([data-explore-row="destination"])')
      .filter(el => !owner || el.id === owner);
    // An exiting popup can still paint after it becomes aria-hidden.
    if (step === "closing") return { open: popups.some(el => el.checkVisibility()), blocked };
    const menus = popups.filter(visible);
    if (blocked) return { blocked };
    const point = el => {
      if (!el || !visible(el) || el.matches(':disabled,[disabled],[aria-disabled="true"],[data-disabled]')) return null;
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    };
    if (step === "recheck") return { point: point(trigger) };
    const label = (el, pattern) => {
      const labelledBy = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map(id => document.getElementById(id)?.textContent || "").join(" ");
      return [el.getAttribute("aria-label"), el.title, labelledBy, el.innerText, el.textContent,
        el.querySelector("svg title")?.textContent, el.querySelector("svg[aria-label]")?.getAttribute("aria-label")]
        .some(value => pattern.test((value || "").trim().replace(/\s+/g, " ")));
    };
    const destination = { codex: "builtin:codex", projects: "builtin:projects", schedule: "builtin:automations" }[action];
    const switching = action === "codex" || action === "chatgpt";
    const productLabel = /^(?:(?:Switch to )?(?:ChatGPT|Codex)|Switch product)$/i;
    const activate = el => {
      if (!point(el)) return { blocked: true, open: menus.length > 0 };
      if (action === "codex" && el.matches('[aria-checked="true"], [aria-selected="true"], [aria-current="page"], [data-state="checked"]')) {
        return { blocked: true, open: menus.length > 0 };
      }
      window.__specShellVimiumNavigation?.exitHintMode?.();
      const menu = menus[0];
      const opener = !trigger && menu?.id && all(':is(#app-shell-sidebar, [data-app-navigation-rail]) [aria-controls]')
        .find(button => button.getAttribute("aria-controls") === menu.id);
      el.click();
      if (opener) releaseButton(opener);
      if (!menu) releaseButton(el);
      return { clicked: true };
    };
    if (menus.length) {
      const menu = menus.length === 1 && menus[0];
      if (!menu || menu.closest("article, [data-message-author-role], form[data-chatgpt-composer]")) return { blocked: true };
      const rows = all('button, a, [role^="menuitem"]', menu).filter(visible);
      const entry = destination && rows.find(el => el.getAttribute("data-sidebar-destination") === destination ||
        (el.matches("button") && el.closest('[data-explore-row="destination"]') && el.id.endsWith(`-${destination}`)));
      if (entry) return activate(entry);
      // Product rows include a subtitle. Match the product name within the row,
      // and require both products in the same switcher, never a global text match.
      if (switching && (step === "product" || (!step && all(':is(#app-shell-sidebar, [data-app-navigation-rail]) [aria-expanded="true"][aria-haspopup="menu"]')
        .some(el => el.getAttribute("aria-controls") === menu.id && label(el, productLabel))))) {
        const named = name => rows.find(row => label(row, name) || all("span,div", row).some(child => name.test(child.textContent.trim())));
        const chat = named(/^ChatGPT$/i), codex = named(/^Codex$/i);
        if (chat && codex && chat !== codex) return activate(action === "chatgpt" ? chat : codex);
      }
      return { open: true, populated: rows.some(el => el.hasAttribute("data-sidebar-destination")) };
    }
    if (step === "more" || step === "product") return { open: false };
    if (step === "section") {
      const section = all('#app-shell-sidebar nav button[data-app-action-sidebar-section-toggle][aria-expanded]')
        .find(el => label(el, /^Projects$/i) && el.closest("nav").querySelector("[data-app-action-sidebar-project-create]"));
      if (!section || !section.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return {};
      if (!point(section)) section.scrollIntoView({ block: "center", behavior: "instant" });
      if (!point(section)) return {};
      window.__specShellVimiumNavigation?.exitHintMode?.();
      // Suppress only the focus default of this trusted mouse press. The
      // click still toggles Projects; keyboard and Vimium focus stay native.
      section.addEventListener("mousedown", event => {
        event.preventDefault();
        releaseButton(section);
      }, { once: true, signal: AbortSignal.timeout(1000) });
      return { point: point(section) };
    }
    const controls = all(':is(#app-shell-sidebar, [data-app-navigation-rail]) :is(a,button,[role="link"],[role="button"],[role="menuitem"]), [data-sidebar-destination="builtin:codex"]')
      .filter(el => !el.closest("article, [data-message-author-role], [data-chatgpt-search-message-ids], form[data-chatgpt-composer], [data-interactive-row-link]") && visible(el));
    const direct = controls.filter(el => el.getAttribute("data-sidebar-destination") === destination);
    if (direct.length) return activate(direct.find(point));
    const product = switching && controls.find(el => el.matches(':is(button,[role="button"])[aria-haspopup="menu"]') &&
      label(el, productLabel) && point(el));
    if (action === "chatgpt" && !product) return {};
    if (action === "codex" && product && label(product, /^(?:Codex|Switch to ChatGPT)$/i)) return { clicked: true };
    if (action === "codex" && !product) {
      const codex = controls.find(el => !el.hasAttribute("aria-haspopup") &&
        label(el, /^(?:codex|open codex)(?:\s*\(opens in (?:a )?new tab\))?$/i));
      if (codex) return activate(codex);
    }
    const more = controls.find(el => el.matches("button") &&
      (el.dataset.initialHomeAction === "explore" || label(el, /^(more|explore)$/i)) && point(el));
    const opener = product || more;
    if (!opener || opener.getAttribute("aria-expanded") === "true") return {};
    window.__specShellVimiumNavigation?.exitHintMode?.();
    opener.setAttribute("data-specshell-nav-trigger", "");
    return { menu: product ? "product" : "more", background: getComputedStyle(opener).backgroundColor };
  }
  const home = location.pathname === "/";
  const composer = [...document.querySelectorAll("#prompt-textarea, form [role='textbox'][contenteditable='true']")].some(visible);
  const temporary = new URL(location.href).searchParams.get("temporary-chat") === "true";
  const watchKey = "__specShellActionConfirmation";
  if (typeof watchConfirmation === "boolean") {
    window[watchKey]?.observer.disconnect();
    delete window[watchKey];
    if (watchConfirmation) {
      const observation = { seen: blocked };
      observation.observer = new MutationObserver(() => { if (hasDialog()) observation.seen = true; });
      observation.observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "style", "class", "hidden", "aria-hidden"] });
      window[watchKey] = observation;
    }
  }
  const label = temporary ? "Turn off temporary chat" : "Temporary chat";
  const button = [...document.querySelectorAll("button[aria-label]")].find(element => element.getAttribute("aria-label") === label && visible(element));
  let clicked = false;
  if (typeof toggleExpected === "boolean" && temporary === toggleExpected && composer && !blocked) {
    if (button && !button.disabled && button.getAttribute("aria-disabled") !== "true") {
      const rect = button.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (button.contains(top)) {
        button.click();
        if (button.isConnected) releaseButton(button);
        clicked = true;
      }
    }
  }
  return { home, composer, temporary, blocked, clicked, togglePresent: Boolean(button), confirmationSeen: window[watchKey]?.seen === true };
}

async function runNavigationAction(action, window, inspect) {
  const wc = window.webContents;
  const click = ({ x, y }) => {
    const zoom = wc.getZoomFactor();
    const point = { x: Math.round(x * zoom), y: Math.round(y * zoom) };
    for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
  };
  const start = await inspect();
  if (start.blocked || start.clicked || start.open) return;
  if (action === "home") {
    // Keep the existing settings key, but follow this window's browser history.
    const history = wc.navigationHistory;
    if (!isOnApplicationPage(window) || !history.canGoBack()) return;
    const previous = history.getEntryAtIndex(history.getActiveIndex() - 1);
    if (isApplicationUrl(previous?.url, initialUrl)) history.goBack();
    return;
  }
  if (start.menu) {
    let mask;
    try {
      // Keep hit testing intact, including while Radix mounts and dismisses
      // its portal. Never hide an unrelated confirmation dialog.
      mask = await wc.insertCSS(`
        [data-specshell-nav-trigger] { background-color: ${start.background} !important; box-shadow: none !important; outline: none !important; transition: none !important; }
        [role="menu"], [role="dialog"]:has([data-explore-row="destination"]), [data-radix-popper-content-wrapper]:has([role="menu"], [data-explore-row="destination"]) {
          filter: opacity(0) !important; animation: none !important; transition: none !important;
        }
      `);
      const { point } = await inspect("recheck");
      if (!point) return;
      click(point);
      // The synthetic click leaves Chromium hovering More. Restore the real
      // pointer position so a route change cannot reopen it after dismissal.
      const cursor = screen.getCursorScreenPoint(), bounds = window.getContentBounds();
      wc.sendInputEvent({ type: "mouseMove", x: cursor.x - bounds.x, y: cursor.y - bounds.y });
      const deadline = Date.now() + 3000;
      let entry;
      do {
        entry = await inspect(start.menu);
        if (entry.blocked || entry.clicked || (entry.populated && action === "projects")) break;
        await new Promise(resolve => setTimeout(resolve, 40));
      } while (Date.now() < deadline);
      // A site may ignore a click. Dismiss only our still-open menu, never
      // send Escape to a confirmation that replaced it.
      const closeBy = Date.now() + 1000;
      let dismissAt = entry.clicked ? Date.now() + 500 : 0;
      while (Date.now() < closeBy) {
        const state = await inspect("closing");
        if (!state.open) break;
        if (!state.blocked && (entry.open || entry.clicked) && Date.now() >= dismissAt) {
          dismissAt = Infinity;
          wc.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
          wc.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
        }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      if (entry.clicked || entry.blocked) return;
    } finally {
      await inspect("cleanup").catch(() => {});
      if (mask && !wc.isDestroyed()) await wc.removeInsertedCSS(mask).catch(() => {});
    }
  }
  if (action === "projects") {
    const { point } = await inspect("section");
    if (point) click(point);
  }
}

async function runChatGPTAction(action, window) {
  if (!isOnApplicationPage(window) || chatActionsInFlight.has(window)) return;
  if (action === "deleteChat") {
    // The preload watches every frame and key, so its hidden menu never shows
    // or receives typing.
    window.webContents.send("specshell:delete-chat");
    return;
  }
  chatActionsInFlight.add(window);
  const inspect = async (expected, watch, step) => {
    if (!isOnApplicationPage(window)) throw new Error("Application page unavailable");
    const args = JSON.stringify([expected, watch, action === "temporary" ? null : action, step]);
    return window.webContents.executeJavaScript(`(${inspectChatActionPage})(...${args})`, true);
  };
  // Bounded, action-time waits only; nothing is scheduled while idle.
  const waitFor = async predicate => {
    let deadline = Date.now() + 5000;
    let confirmationSeen = false;
    let state;
    do {
      state = await inspect();
      if (state.blocked || (state.confirmationSeen && !confirmationSeen)) {
        if (!confirmationSeen) deadline = Date.now() + 30000;
        confirmationSeen = true;
      }
      if (!state.blocked && (predicate(state) || confirmationSeen)) {
        return { ...state, cancelled: confirmationSeen && !predicate(state) };
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    return state;
  };
  try {
    if (action !== "temporary") {
      await runNavigationAction(action, window, step => inspect(undefined, undefined, step));
      return;
    }
    let state = await inspect();
    if (state.blocked) return;
    // Remember even a quickly cancelled dialog between action-time probes.
    await inspect(undefined, true);
    if (!state.home && (!state.composer || !state.togglePresent)) {
      // Only temporary-chat setup needs a new-chat composer. Sidebar actions
      // never take this path.
      window.webContents.sendInputEvent({ type: "keyDown", keyCode: "O", modifiers: ["control", "shift"] });
      window.webContents.sendInputEvent({ type: "keyUp", keyCode: "O", modifiers: ["control", "shift"] });
      state = await waitFor(page => page.home && page.composer);
      if (state.blocked || !state.home || !state.composer) return;
    }
    await inspect(undefined, true);
    const previousMode = state.temporary;
    const activation = await inspect(previousMode);
    if (!activation.clicked) return;
    state = await waitFor(page => page.temporary !== previousMode && page.composer && page.togglePresent);
    if (!state.blocked && !state.cancelled && state.temporary === previousMode) {
      console.warn("Temporary chat did not change mode.");
    }
  } catch {
    console.warn("ChatGPT shortcut action unavailable.");
  } finally {
    if (action === "temporary") {
      try { await inspect(undefined, false); } catch {}
    }
    chatActionsInFlight.delete(window);
  }
}

function openChatGPTSettings(window) {
  if (!isOnApplicationPage(window)) return;
  // Use the site's router in the current document. loadURL() would reset zoom
  // and remove injected styling until the new document finishes loading.
  window.webContents.executeJavaScript(`(() => {
    const target = ${JSON.stringify(new URL("/settings/account", initialUrl).href)};
    if (location.href === target) return;
    const state = history.state;
    history.pushState(state, "", target);
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  })()`).catch(() => {
    console.error("Failed to open ChatGPT Settings.");
  });
}

function updateChatGPTSettingsMenu(window = getActionWindow()) {
  const item = Menu.getApplicationMenu()?.getMenuItemById("chatgpt-settings");
  if (item) item.enabled = isOnApplicationPage(window);
}

function getCurrentZoomFactor(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return zoomFactor;
  }

  try {
    return window.webContents.getZoomFactor();
  } catch {
    return zoomFactor;
  }
}

function applyZoomFactor(value, window = mainWindow) {
  zoomFactor = clampZoomFactor(value);

  if (!window || window.isDestroyed()) {
    return;
  }

  try {
    window.webContents.setZoomFactor(zoomFactor);
  } catch {}
}

function zoomIn(window) {
  applyZoomFactor(getCurrentZoomFactor(window) + 0.1, window);
}

function zoomOut(window) {
  applyZoomFactor(getCurrentZoomFactor(window) - 0.1, window);
}

function resetZoom(window) {
  applyZoomFactor(1, window);
}

function toggleFullScreen(window) {
  if (!window || window.isDestroyed()) {
    return;
  }

  window.setFullScreen(!window.isFullScreen());
}

function saveCurrentSettings(window = mainWindow) {
  zoomFactor = getCurrentZoomFactor(window);
  saveSettings();
}

function showAbout() {
  dialog.showMessageBox({
    type: "info",
    title: "About specShell",
    message: "specShell",
    detail: [
      `Version: ${app.getVersion()}`,
      `Node: ${process.versions.node}`,
      `V8: ${process.versions.v8}`,
      `Chrome: ${process.versions.chrome}`,
      `Electron: ${process.versions.electron}`,
    ].join("\n"),
    buttons: ["OK"],
  }).catch(() => {});
}

function openHelp() {
  shell.openExternal(REPO_URL);
}

function getZoomSubmenu(trayMenu = false) {
  const target = window => trayMenu ? mainWindow : getActionWindow(window);
  return [
    {
      label: "Actual",
      click: (_item, window) => resetZoom(target(window)),
    },
    {
      label: "Zoom In",
      accelerator: "CommandOrControl+Plus",
      click: (_item, window) => zoomIn(target(window)),
    },
    {
      label: "Zoom Out",
      accelerator: "CommandOrControl+-",
      click: (_item, window) => zoomOut(target(window)),
    },
    {
      label: "Full Screen",
      click: (_item, window) => toggleFullScreen(target(window)),
    },
  ];
}

function getTrayIcon() {
  const iconPath = path.join(__dirname, "build", "icons", "icon.png");
  return nativeImage.createFromPath(iconPath);
}

function applySpellCheckEnabled(window = mainWindow) {
  if (!window || window.isDestroyed()) {
    return Promise.resolve();
  }

  const { session } = window.webContents;

  if (typeof session.setSpellCheckerEnabled === "function") {
    session.setSpellCheckerEnabled(spellCheckEnabled);
  }

  if (!isOnApplicationPage(window)) {
    return Promise.resolve();
  }

  return window.webContents
    .executeJavaScript(
      `(() => {
        const enabled = ${spellCheckEnabled ? "true" : "false"};
        const selectors = [
          'textarea',
          'input[type="text"]',
          'input[type="search"]',
          '[contenteditable="true"]',
          '[role="textbox"]'
        ];

        for (const element of document.querySelectorAll(selectors.join(','))) {
          element.spellcheck = enabled;
          element.setAttribute('spellcheck', String(enabled));
        }
      })();`,
      true
    )
    .catch(() => {});
}

function updateSpellCheck(enabled) {
  spellCheckEnabled = enabled;
  saveSettings();
  for (const window of BrowserWindow.getAllWindows()) applySpellCheckEnabled(window).catch(() => {});
  createAppMenu();
  updateTrayMenu();
}

function ensureVimiumNavigationModule(window = mainWindow) {
  if (!window || window.isDestroyed() || !cachedVimiumNavigationModule) {
    return Promise.resolve(false);
  }

  return window.webContents.executeJavaScript(
    "Boolean(window.__specShellVimiumNavigation)",
    true
  ).then((installed) => {
    if (installed) {
      return true;
    }

    return window.webContents.executeJavaScript(cachedVimiumNavigationModule, true).then(() => true);
  });
}

function applyVimiumNavigationEnabled(window = mainWindow) {
  if (!window || window.isDestroyed() || !cachedVimiumNavigationModule || !isOnApplicationPage(window)) {
    return Promise.resolve();
  }

  const enabledLiteral = vimiumNavigationEnabled ? "true" : "false";

  return ensureVimiumNavigationModule(window).then((installed) => {
    if (!installed) {
      return undefined;
    }

    return window.webContents.executeJavaScript(
      `(() => {
        if (window.__specShellVimiumNavigation) {
          window.__specShellVimiumNavigation.setEnabled(${enabledLiteral});
        }
      })();`,
      true
    );
  });
}

function updateVimiumNavigation(enabled) {
  vimiumNavigationEnabled = enabled;
  saveSettings();
  for (const window of BrowserWindow.getAllWindows()) applyVimiumNavigationEnabled(window).catch(() => {});
  createAppMenu();
  updateTrayMenu();
}

function getTraySpellCheckLabel() {
  return spellCheckEnabled ? "Spellcheck ✓" : "Spellcheck";
}

function getTrayVimiumNavigationLabel() {
  return vimiumNavigationEnabled ? "Vimium-Style Navigation ✓" : "Vimium-Style Navigation";
}

async function updateUserAgentMode(mode, window = mainWindow) {
  if (mode === userAgentMode || userAgentChangePending) return;
  userAgentChangePending = true;
  try {
    if (mode === "native") {
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        title: "Performance mode",
        message: "Enable Performance mode?",
        detail: "Requests simpler output from ChatGPT. Some rich or interactive information may differ or be missing, and sign-in may be affected. Simpler output and faster rendering are not guaranteed.\n\nApplies after you fully Quit (Ctrl+Q) and reopen, not Refresh or closing to the tray. Your current chat will not reload.",
        buttons: ["Cancel", "Enable"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response !== 1) return;
    }
    const previous = userAgentMode;
    userAgentMode = mode;
    if (!saveSettings()) {
      userAgentMode = previous;
      console.warn("Unable to save Performance mode preference.");
    }
  } catch {
    console.warn("Performance mode preference unchanged.");
  } finally {
    userAgentChangePending = false;
    createAppMenu();
    updateTrayMenu();
  }
}

function getPerformanceModeSubmenu(trayMenu = false) {
  const target = window => trayMenu ? mainWindow : getActionWindow(window);
  return {
    id: "performance-mode",
    label: "Performance mode (next launch)",
    submenu: [
      { id: "performance-mode-off", label: "Off (default output)", type: "radio", checked: userAgentMode === "browser", click: (_item, window) => updateUserAgentMode("browser", target(window)) },
      { id: "performance-mode-on", label: "On (simpler output)", type: "radio", checked: userAgentMode === "native", click: (_item, window) => updateUserAgentMode("native", target(window)) },
      { type: "separator" },
      { label: "Quit (Ctrl+Q) and reopen; not Refresh or closing to tray", enabled: false },
    ],
  };
}

function createAppMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: "Application",
      submenu: [
        {
          label: "Show",
          click: (_item, window) => revealWindow(getActionWindow(window)),
        },
        {
          label: "Hide",
          click: (_item, window) => hideWindow(getActionWindow(window)),
        },
        {
          id: "new-window",
          label: "New Window",
          accelerator: shortcuts.newWindow,
          click: () => createWindow(),
        },
        {
          label: "Refresh",
          click: (_item, window) => refreshWindow(getActionWindow(window)),
        },
        {
          id: "chatgpt-settings",
          label: "ChatGPT Settings",
          accelerator: shortcuts.settings,
          enabled: isOnApplicationPage(getActionWindow()),
          click: (_item, window) => openChatGPTSettings(getActionWindow(window)),
        },
        {
          label: "Zoom",
          submenu: getZoomSubmenu(),
        },
        {
          label: "Spellcheck",
          type: "checkbox",
          checked: spellCheckEnabled,
          click: (menuItem) => updateSpellCheck(menuItem.checked),
        },
        {
          label: "Vimium-Style Navigation",
          type: "checkbox",
          checked: vimiumNavigationEnabled,
          click: (menuItem) => updateVimiumNavigation(menuItem.checked),
        },
        getPerformanceModeSubmenu(),
        {
          label: "Save Settings",
          click: (_item, window) => saveCurrentSettings(getActionWindow(window)),
        },
        {
          label: "About",
          click: () => showAbout(),
        },
        {
          label: "Help",
          click: () => openHelp(),
        },
        {
          label: "Quit",
          accelerator: "CommandOrControl+Q",
          click: () => requestQuit(),
        },
      ],
    },
  ]);

  Menu.setApplicationMenu(menu);
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: "Show",
      click: () => revealWindow(),
    },
    {
      label: "Hide",
      click: () => hideWindow(),
    },
    {
      label: "Refresh",
      click: () => refreshWindow(),
    },
    {
      label: "Zoom",
      submenu: getZoomSubmenu(true),
    },
    {
      label: getTraySpellCheckLabel(),
      click: () => updateSpellCheck(!spellCheckEnabled),
    },
    {
      label: getTrayVimiumNavigationLabel(),
      click: () => updateVimiumNavigation(!vimiumNavigationEnabled),
    },
    getPerformanceModeSubmenu(true),
    {
      label: "Save Settings",
      click: () => saveCurrentSettings(),
    },
    {
      label: "About",
      click: () => showAbout(),
    },
    {
      label: "Help",
      click: () => openHelp(),
    },
    {
      type: "separator",
    },
    {
      label: "Quit",
      click: () => requestQuit(),
    },
  ]);
}

function updateTrayMenu() {
  if (!tray) {
    return;
  }

  tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  if (tray) {
    return true;
  }

  try {
    tray = new Tray(getTrayIcon());
    tray.setToolTip("specShell");
    tray.setTitle("specShell");
    updateTrayMenu();
    tray.on("click", () => {
      revealWindow();
    });
    return true;
  } catch (error) {
    tray = null;
    console.warn("Tray integration unavailable in this session:", error);
    return false;
  }
}

function registerGlobalShortcut(accelerator, handler, label) {
  try {
    const registered = globalShortcut.register(accelerator, handler);

    if (!registered) {
      console.warn(`Global shortcut unavailable for ${label}: ${accelerator}`);
    }

    return registered;
  } catch (error) {
    console.warn(`Failed to register global shortcut for ${label}: ${accelerator}`, error);
    return false;
  }
}

async function runCustomizationStep(label, action) {
  try {
    await action();
  } catch (error) {
    console.error(`Failed to apply ${label}:`, error);
  }
}

function createWindow() {
  const nativeStartup = activeUserAgent === nativeUserAgent;
  let initialContentPending = nativeStartup;
  let initialLoadFailed = false;
  let initialShowPending = true;
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    // No minimum size: tiling compositors assign smaller tiles, and Chromium
    // would keep laying out at the minimum and clip the page.
    autoHideMenuBar: !nativeStartup,
    show: false,
    backgroundColor: "#111111",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: [`--specshell-origin=${new URL(initialUrl).origin}`],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: spellCheckEnabled,
      devTools: false,
    },
  });

  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = window;
  window.webContents.setUserAgent(activeUserAgent);
  window.webContents.session.setUserAgent(activeUserAgent);
  if (nativeStartup) {
    window.contentView.setVisible(false);
    window.setMenuBarVisibility(true);
    window.show();
    window.webContents.on("did-start-navigation", event => {
      if (event.isMainFrame && !event.isSameDocument) initialLoadFailed = false;
    });
    window.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) initialLoadFailed = true;
    });
  }

  applySpellCheckEnabled(window);
  applyZoomFactor(zoomFactor, window);

  window.on("close", (e) => {
    if (window === mainWindow && !allowQuit && tray) {
      e.preventDefault();
      window.hide();
    }
  });

  window.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") {
      return;
    }

    if (isNewWindowShortcut(input, shortcuts.newWindow)) {
      event.preventDefault();
      if (!input.isAutoRepeat) createWindow();
      return;
    }

    const chatAction = getChatGPTActionShortcut(input, shortcuts);
    if (chatAction && isOnApplicationPage(window)) {
      event.preventDefault();
      if (!input.isAutoRepeat) runChatGPTAction(chatAction, window);
      return;
    }

    // Consume repeats as well, so the native accelerator cannot reopen Settings.
    if (isChatGPTSettingsShortcut({ ...input, isAutoRepeat: false }, shortcuts.settings) && isOnApplicationPage(window)) {
      event.preventDefault();
      if (!input.isAutoRepeat) openChatGPTSettings(window);
      return;
    }

    const isQuitShortcut =
      input.key.toLowerCase() === "q" && (input.control || input.meta);

    if (isQuitShortcut) {
      event.preventDefault();
      requestQuit();
    }
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    handOffToSystemBrowser(url);
    return { action: "deny" };
  });

  installSessionSecurity(window);
  guardNavigation(window);

  const injectScripts = async () => {
    if (window.isDestroyed() || cachedScripts.length === 0 || !isOnApplicationPage(window)) {
      return;
    }

    for (const { fileName, script, signature } of cachedScripts) {
      try {
        const shouldRun = await window.webContents.executeJavaScript(`
          (() => {
            const registry = window.__specShellUserScriptRegistry || (window.__specShellUserScriptRegistry = Object.create(null));
            const routeKey = location.href;
            const fileKey = ${JSON.stringify(fileName)};
            const scriptSignature = ${JSON.stringify(signature)};
            const previousRun = registry[fileKey];

            if (previousRun && previousRun.routeKey === routeKey && previousRun.scriptSignature === scriptSignature) {
              return false;
            }

            return { fileKey, routeKey, scriptSignature };
          })();
        `);

        if (!shouldRun) {
          continue;
        }

        await window.webContents.executeJavaScript(script);
        await window.webContents.executeJavaScript(`
          (() => {
            const registry = window.__specShellUserScriptRegistry || (window.__specShellUserScriptRegistry = Object.create(null));
            registry[${JSON.stringify(fileName)}] = {
              routeKey: ${JSON.stringify(shouldRun.routeKey)},
              scriptSignature: ${JSON.stringify(shouldRun.scriptSignature)}
            };
          })();
        `);
      } catch (error) {
        try {
          await window.webContents.executeJavaScript(`
            (() => {
              const registry = window.__specShellUserScriptRegistry;
              if (registry) {
                delete registry[${JSON.stringify(fileName)}];
              }
            })();
          `);
        } catch {}
        console.error(`Failed to execute script ${fileName}:`, error);
      }
    }
  };

  const applyCustomizations = async () => {
    applyZoomFactor(zoomFactor, window);
    await runCustomizationStep("spellcheck", () => applySpellCheckEnabled(window));
    await runCustomizationStep("Vimium navigation", () => applyVimiumNavigationEnabled(window));
    await runCustomizationStep("sidebar usage", () => applySidebarUsageDisplay(window));

    if (cachedCss && isOnApplicationPage(window)) {
      await runCustomizationStep("custom CSS", () => window.webContents.insertCSS(cachedCss));
    }
    await runCustomizationStep("custom scripts", () => injectScripts());

    revealCustomizedContent();
  };

  const revealCustomizedContent = () => {
    if (window.isDestroyed()) return;
    if (initialContentPending) {
      window.contentView.setVisible(true);
      window.setAutoHideMenuBar(true);
      window.setMenuBarVisibility(false);
      initialContentPending = false;
    }
    if (initialShowPending) {
      initialShowPending = false;
      window.show();
      window.focus();
    }
  };

  window.webContents.on("did-finish-load", () => {
    updateChatGPTSettingsMenu();
    if (initialContentPending && initialLoadFailed) return;
    applyCustomizations().catch(() => {
      revealCustomizedContent();
    });
  });

  window.webContents.on("did-navigate-in-page", () => {
    updateChatGPTSettingsMenu();
    applyZoomFactor(zoomFactor, window);
    runCustomizationStep("Vimium navigation", () => applyVimiumNavigationEnabled(window));
    runCustomizationStep("sidebar usage", () => applySidebarUsageDisplay(window));
    runCustomizationStep("custom scripts", () => injectScripts());
  });

  window.webContents.on("did-navigate", () => updateChatGPTSettingsMenu());
  // Electron's global focused-window getter can still report the losing window
  // during this event. The event's owner is the authoritative new focus target.
  window.on("focus", () => updateChatGPTSettingsMenu(window));
  window.on("closed", () => {
    if (window === mainWindow) mainWindow = BrowserWindow.getAllWindows().find(other => !other.isDestroyed()) || null;
    updateChatGPTSettingsMenu();
  });

  window.loadURL(initialUrl).catch(() => {});
  return window;
}

app.whenReady().then(() => {
  ensureAppPaths();
  loadSettings();
  activeUserAgent = userAgentMode === "native" ? nativeUserAgent : getBrowserUserAgent(nativeUserAgent);
  app.userAgentFallback = activeUserAgent;
  saveSettings();
  loadCssOnce();
  loadScriptsOnce();
  loadVimiumNavigationModuleOnce();
  loadSidebarUsageModuleOnce();
  createAppMenu();
  createWindow();
  createTray();

  registerGlobalShortcut(showShortcut, () => {
    toggleMainWindow();
  }, "show or hide");

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      revealWindow();
    }
  });
});

app.on("second-instance", () => {
  revealWindow();
});

app.on("before-quit", () => {
  allowQuit = true;
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  if (!tray) {
    app.quit();
  }
});
