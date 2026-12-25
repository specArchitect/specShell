// Read-only Settings, sidebar and shared-window regression, with no debugger.
// Emits only structural counts/booleans; never reads account values or sends a prompt.
const fs = require("fs");
const path = require("path");
const { app, BrowserWindow, Menu, session } = require("electron");
const { COMPOSER_SELECTOR, inspectLiveReadiness } = require("./live-composer");
const { observeLiveUserAgent } = require("./live-user-agent");

const output = process.env.SETTINGS_AUDIT_OUT;
if (!output || !["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME"].every(key => process.env[key])) {
  throw new Error("Settings audit requires an output path and isolated XDG profile roots.");
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const result = { checks: [], actions: [], back: [], hintReturns: [], sidebarNavigation: [] };
app.setName("specShell");
const identity = observeLiveUserAgent(app, process.env.XDG_CONFIG_HOME);
result.routeEvents = [];
let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  for (const window of additionalWindows) {
    if (!window.isDestroyed()) window.destroy();
  }
  fs.writeFileSync(output, JSON.stringify(result));
  app.exit(code);
}
const timeout = setTimeout(() => { result.error = "audit-timeout"; finish(2); }, 380000);

function inspectPage(composerSelector) {
  const visible = element => Boolean(element && element.getBoundingClientRect().width && element.getBoundingClientRect().height);
  const composer = [...document.querySelectorAll(composerSelector)].find(visible);
  const headings = [...document.querySelectorAll("main h1, main h2, main [role='heading']")].filter(visible).length;
  const controls = [...document.querySelectorAll("main input, main select, main [role='switch'], main [role='checkbox']")].filter(visible).length;
  const settingsLinks = [...document.querySelectorAll("main a[href]")].filter(element => {
    try { return visible(element) && new URL(element.href).pathname.startsWith("/settings"); } catch { return false; }
  }).length;
  const settingsRoute = location.pathname === "/settings/account";
  const fullBleed = Boolean(document.querySelector('[data-app-shell-main-content-layout="full-bleed"]'));
  const settingsSidebar = [...document.querySelectorAll("button[data-settings-panel-slug]")].some(visible);
  const accountHeading = [...document.querySelectorAll("main h1, main h2")].some(element => visible(element) && element.textContent.trim() === "Account");
  const scheduled = !composer && [...document.querySelectorAll("main h1")].some(element => visible(element) && element.textContent.trim() === "Scheduled");
  const savedChat = Boolean(composer && location.pathname.startsWith("/c/") && location.href === window.__settingsAuditChat &&
    [...document.querySelectorAll("main [data-app-action-timeline-scroll]")].some(visible));
  const home = location.pathname === "/";
  const temporary = new URL(location.href).searchParams.get("temporary-chat") === "true";
  const onControl = [...document.querySelectorAll('button[aria-label="Temporary chat"]')].some(visible);
  const offControl = [...document.querySelectorAll('button[aria-label="Turn off temporary chat"]')].some(visible);
  return { composer: Boolean(composer), settingsRoute, fullBleed, headings, controls, settingsLinks,
    home, temporary, onControl, offControl, scheduled, savedChat,
    sameDocument: window.__settingsAuditDocument === true,
    settingsReady: settingsRoute && (fullBleed || settingsSidebar) && accountHeading && !composer };
}

// Drafts, routes and font names stay in their owning renderer, including when
// another window is inspected. No input, profile setting or account data changes.
function inspectPreservation(composerSelector, remember) {
  const editor = [...document.querySelectorAll(composerSelector)].find(element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
  const draft = editor ? (editor.value ?? editor.innerText ?? "") : null;
  const font = getComputedStyle(document.body).fontFamily;
  if (remember) window.__sharedWindowAudit = { document, route: location.href, draft, font };
  const before = window.__sharedWindowAudit;
  return {
    documentPreserved: Boolean(before && before.document === document),
    routePreserved: Boolean(before && before.route === location.href),
    draftPreserved: Boolean(before && before.draft === draft),
    fontPreserved: Boolean(before && before.font === font),
  };
}

// Survey the signed-in navigation independently of shortcut dispatch. Open
// More and the product picker with real input and inspect their mounted rows.
function inspectSidebarOptions(pointFor) {
  const shown = element => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !element.closest('[inert], [aria-hidden="true"]');
  const point = element => {
    if (!element || !shown(element) || element.matches(':disabled, [aria-disabled="true"]')) return null;
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  };
  const named = (element, pattern) => [element.getAttribute("aria-label"), element.getAttribute("title"),
    element.innerText, element.querySelector("svg title")?.textContent, element.querySelector("svg[aria-label]")?.getAttribute("aria-label"),
    ...(element.getAttribute("aria-labelledby") || "").split(/\s+/).map(id => document.getElementById(id)?.textContent)]
    .some(text => pattern.test((text || "").trim()));
  const controls = [...document.querySelectorAll(':is(#app-shell-sidebar, [data-app-navigation-rail]) :is(button, a, [role="button"], [role="link"], [role="menuitem"]), [data-sidebar-destination="builtin:codex"]')]
    .filter(element => shown(element) && !element.closest('[data-interactive-row-link], [role="menu"], [data-explore-row]'));
  const moreControls = controls.filter(element => element.matches("button") &&
    (element.matches('[data-initial-home-action="explore"]') || named(element, /^(more|explore)$/i)));
  const more = moreControls.find(point);
  const product = controls.find(element => element.matches('button, [role="button"], [aria-haspopup="menu"]') &&
    named(element, /^(?:(?:switch to )?(?:ChatGPT|Codex)|switch product)$/i) && !element.hasAttribute("data-sidebar-destination") &&
    (element.hasAttribute("aria-haspopup") || element.hasAttribute("aria-expanded") || element.closest("header")));
  const rows = [...document.querySelectorAll('[role="menu"] :is([role^="menuitem"], button, a), [data-explore-row="destination"] button')].filter(shown);
  const chatGPT = rows.find(row => named(row, /^ChatGPT(?:\s*Create, learn, and explore)?$/i));
  const codex = rows.find(row => named(row, /^Codex(?:\s*Build, debug, and ship)?$/i));
  const section = [...document.querySelectorAll("#app-shell-sidebar button[data-app-action-sidebar-section-toggle][aria-expanded]")]
    .find(element => named(element, /^Projects$/i) && shown(element));
  if (pointFor) {
    if (pointFor === "section") section?.scrollIntoView({ block: "nearest", behavior: "instant" });
    return point({ more, product, chatGPT, section }[pointFor]);
  }
  const destination = (elements, name) => elements.some(element => element.getAttribute("data-sidebar-destination") === `builtin:${name}` ||
    (element.closest('[data-explore-row="destination"]') && element.id.endsWith(`-builtin:${name}`)));
  const selected = element => Boolean(element?.matches('[aria-checked="true"], [aria-selected="true"], [aria-current="page"], [data-state="checked"]'));
  return {
    more: moreControls.length > 0, product: Boolean(product), menuOpen: rows.length > 0 ||
      [more, product].some(element => element?.getAttribute("aria-expanded") === "true"),
    destinations: rows.some(row => row.hasAttribute("data-sidebar-destination") || row.closest('[data-explore-row="destination"]')),
    menuSchedule: destination(rows, "automations"), menuProjects: destination(rows, "projects"),
    menuCodex: destination(rows, "codex") || Boolean(codex),
    directCodex: destination(controls, "codex") || controls.some(element => element !== product && named(element, /^(?:open )?codex(?:\s*\(opens in (?:a )?new tab\))?$/i)),
    choices: Boolean(chatGPT && codex && chatGPT !== codex),
    codexSelected: selected(codex) && !selected(chatGPT),
    codexActive: Boolean(product && named(product, /^(Codex|Switch to ChatGPT)$/i)) ||
      controls.some(element => element.getAttribute("data-sidebar-destination") === "builtin:codex" && selected(element)) ||
      [...document.querySelectorAll("main h1")].some(element => shown(element) && element.textContent.trim() === "Codex"),
    section: Boolean(section && document.querySelector("#app-shell-sidebar [data-app-action-sidebar-project-create]")),
    expanded: section?.getAttribute("aria-expanded") === "true",
    sectionVisible: Boolean(point(section)),
  };
}

function inspectSidebarNavigation(action, prepare, cleanup) {
  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width >= 6 && rect.height >= 6 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const destination = { projects: "builtin:projects", schedule: "builtin:automations", codex: "builtin:codex" }[action];
  const matches = element => element.getAttribute("data-sidebar-destination") === destination ||
    (element.matches("button") && element.closest('[data-explore-row="destination"]') && element.id.endsWith(`-${destination}`));
  const controls = [...document.querySelectorAll('[data-app-navigation-rail] [data-sidebar-destination], #app-shell-sidebar [data-sidebar-destination], [data-explore-row="destination"] button, [role="menuitem"]')].filter(matches);
  if (prepare) {
    const control = controls.find(element => {
      if (!visible(element) || element.disabled || element.getAttribute("aria-disabled") === "true") return false;
      for (let current = element; current; current = current.parentElement) {
        const style = getComputedStyle(current);
        if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
      }
      const rect = element.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return top === element || element.contains(top);
    });
    const audit = window.__sidebarNavigationAudit = {
      available: Boolean(control), clicks: 0, headingClicks: 0, otherClicks: 0, buttonRing: false,
    };
    const activated = new Set();
    const inspectFrame = () => {
      const focused = document.activeElement;
      if (activated.has(focused) && !focused.closest('[role="menu"], [role="dialog"]')) {
        const style = getComputedStyle(focused);
        if (style.outlineStyle !== "none" || (focused.matches(":focus-visible") && style.boxShadow !== "none")) audit.buttonRing = true;
      }
      audit.frame = requestAnimationFrame(inspectFrame);
    };
    inspectFrame();
    audit.clickListener = event => {
      const target = event.target instanceof Element ? event.target.closest('button,a,[role="button"],[role^="menuitem"],[role="option"]') : null;
      if (!target) return;
      activated.add(target);
      const named = pattern => [target.getAttribute("aria-label"), target.innerText, target.querySelector("svg title")?.textContent]
        .some(text => pattern.test((text || "").trim()));
      if (matches(target) || (action === "codex" && named(/^(?:open )?codex(?:\s*Build, debug, and ship|\s*\(opens in (?:a )?new tab\))?$/i))) audit.clicks++;
      else if (target.hasAttribute("data-app-action-sidebar-section-toggle") && named(/^Projects$/i)) audit.headingClicks++;
      else if (!target.matches('[data-initial-home-action="explore"]') && !named(/^(more|explore)$/i)) audit.otherClicks++;
    };
    document.addEventListener("click", audit.clickListener, true);
  }
  const audit = window.__sidebarNavigationAudit;
  if (cleanup && audit) {
    document.removeEventListener("click", audit.clickListener, true);
    cancelAnimationFrame(audit.frame);
  }
  const surfaceReady = [...document.querySelectorAll("h1")]
    .some(element => visible(element) && element.textContent.trim().toLowerCase() === (action === "schedule" ? "scheduled" : action)) &&
    ![...document.querySelectorAll("#prompt-textarea, [role='textbox'][contenteditable='true']")].some(visible);
  return { available: audit?.available === true, clicks: audit?.clicks || 0, headingClicks: audit?.headingClicks || 0,
    otherClicks: audit?.otherClicks || 0, buttonRing: audit?.buttonRing, surfaceReady };
}

function inspectComposerModes(restore) {
  const choices = [...document.querySelectorAll('button[aria-pressed]')].filter(el =>
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('nav,aside,article,[role="dialog"],[aria-hidden="true"]'));
  const chat = choices.find(el => el.textContent.trim() === "Chat");
  const work = choices.find(el => el.textContent.trim() === "Work");
  const group = chat?.closest('[role="group"]');
  if (!work || !group?.contains(work) || chat.disabled || work.disabled) return null;
  const selected = [chat, work].filter(el => el.getAttribute("aria-pressed") === "true");
  if (selected.length !== 1) return null;
  const active = selected[0] === work;
  if (typeof restore === "boolean" && active !== restore) (restore ? work : chat).click();
  return active;
}

// Observe every painted frame while Alt+Delete runs in a saved chat. Only the
// site's own confirmation may appear, and this audit only ever cancels it.
function inspectDeleteConfirmation(start) {
  const shown = element => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !element.closest('[inert], [aria-hidden="true"]');
  const title = [...document.querySelectorAll("[data-chat-title-menu]")].find(shown);
  if (start) {
    const background = title && getComputedStyle(title).backgroundColor;
    const audit = window.__deleteAudit = { title: Boolean(title), flashed: false, running: true };
    const masked = element => { for (let node = element; node; node = node.parentElement) if (getComputedStyle(node).filter.includes("opacity(0)")) return true; return false; };
    const frame = () => {
      if (!audit.running) return;
      if ([...document.querySelectorAll('[role="menu"], [popover]:has([role="menu"])')].some(menu => menu.checkVisibility() && !masked(menu)) ||
          (title?.isConnected && getComputedStyle(title).backgroundColor !== background)) audit.flashed = true;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  const dialog = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(shown).find(element => element.querySelector('form button[type="submit"]'));
  if (start === false) window.__deleteAudit.running = false;
  return { title: window.__deleteAudit.title, flashed: window.__deleteAudit.flashed, open: Boolean(dialog),
    confirmFocused: Boolean(dialog && document.activeElement?.matches('button[type="submit"]') && dialog.contains(document.activeElement)),
    buttonFocused: !dialog && Boolean(document.activeElement?.matches("button")) };
}

async function auditNavigation(extra, press, waitFor, preserved, primary) {
  const wc = extra.webContents;
  const history = wc.navigationHistory;
  const zoom = wc.getZoomFactor();
  const source = async () => ({ ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === zoom });
  const shortcut = key => press(key, ["control", "alt"], extra);
  const options = (pointFor = null) => wc.executeJavaScript(`(${inspectSidebarOptions})(${JSON.stringify(pointFor)})`);
  const sidebar = (action, prepare = false, cleanup = false) => wc.executeJavaScript(
    `(${inspectSidebarNavigation})(${JSON.stringify(action)}, ${prepare}, ${cleanup})`);
  const until = async (probe, ready, timeout = 5000) => {
    const deadline = Date.now() + timeout;
    let state = await probe();
    while (!ready(state) && Date.now() < deadline) {
      await delay(100);
      state = await probe();
    }
    return state;
  };
  const click = async control => {
    const point = await options(control);
    if (!point) throw new Error("audit-control-blocked");
    const x = Math.round(point.x * zoom), y = Math.round(point.y * zoom);
    for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
  };
  const survey = async control => {
    const mounted = state => control === "more" ? state.destinations : state.choices;
    await click(control);
    try {
      let state = await until(options, mounted);
      // Allow late rows the whole lookup window before declaring an absence.
      if (control === "more") state = await until(options, page => page.menuCodex && page.menuProjects, 3000);
      if (!mounted(state)) throw new Error("audit-menu-unrecognized");
      return state;
    } finally {
      await press("Escape", [], extra);
      if ((await until(options, state => !state.menuOpen)).menuOpen) throw new Error("audit-menu-still-open");
    }
  };
  const checkPage = async predicate => {
    const page = await waitFor(predicate, wc);
    if (!predicate(page)) throw new Error("navigation-surface-missing");
  };
  const record = async (name, variant, outcome) => {
    result.sidebarNavigation.push({ name, variant, ...outcome, source: await source(), primary: await primary() });
  };

  result.stage = "modes";
  const mode = (restore = null) => wc.executeJavaScript(`(${inspectComposerModes})(${restore})`);
  const original = await until(mode, current => current !== null);
  result.modes = { available: original !== null, transitions: [] };
  if (original !== null) {
    try {
      for (const expected of [!original, original]) {
        await press("N", ["alt"], extra);
        const selected = await until(mode, current => current === expected);
        if (selected !== expected) throw new Error("mode-transition-failed");
        result.modes.transitions.push(selected);
      }
    } finally {
      await mode(original);
      if (await until(mode, current => current === original) !== original) throw new Error("mode-restore-failed");
    }
  }

  // Exercise a cold, closed More menu before inspecting its contents manually.
  // The actual Scheduled surface is mandatory, even if discovery missed a row.
  result.stage = "schedule";
  await preserved(wc, true);
  const homeIndex = history.getActiveIndex();
  const initial = await until(options, state => state.more);
  const before = await sidebar("schedule", true);
  if (initial.menuOpen || before.surfaceReady || (!before.available && !initial.more)) throw new Error("schedule-precondition");
  await shortcut("S");
  await checkPage(page => page.scheduled);
  // Check again after the route change can replay hover on More.
  await until(options, state => !state.menuOpen);
  await delay(400);
  const closed = await options();
  const schedule = await sidebar("schedule", false, true);
  await record("schedule", before.available ? "direct" : "more", {
    ...schedule, menuClosed: !closed.menuOpen, advanced: history.getActiveIndex() === homeIndex + 1,
  });

  result.stage = "chat";
  // The link and its exact address stay in the renderer. Require the editor
  // and transcript of this same conversation both before and after Settings.
  const opened = await until(() => wc.executeJavaScript(`(() => {
    const link = [...document.querySelectorAll("#app-shell-sidebar nav a[data-interactive-row-link]")].find(element => {
      if (element.origin !== location.origin || !element.pathname.startsWith("/c/")) return false;
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    if (!link) return false;
    window.__settingsAuditChat = link.href;
    link.click();
    return true;
  })()`, true), Boolean);
  if (!opened) throw new Error("saved-chat-unavailable");
  await checkPage(page => page.savedChat);
  result.stage = "delete";
  const confirmation = start => wc.executeJavaScript(`(${inspectDeleteConfirmation})(${start})`);
  await confirmation(true);
  await press("Delete", ["alt"], extra);
  const offered = await until(confirmation, state => state.open && state.confirmFocused, 15000);
  await press("Escape", [], extra);
  if ((await until(confirmation, state => !state.open)).open) throw new Error("delete-confirmation-still-open");
  await delay(300);
  const cancelled = await confirmation(false);
  await checkPage(page => page.savedChat);
  result.deleteChat = { title: offered.title, opened: offered.open, confirmFocused: offered.confirmFocused,
    flashed: cancelled.flashed, buttonFocused: cancelled.buttonFocused, chatKept: true };
  result.stage = "settings";
  await shortcut(",");
  await checkPage(page => page.settingsReady);
  result.stage = "back";
  const length = history.length();
  if (history.getActiveIndex() !== homeIndex + 3) throw new Error("unexpected-history");
  await wc.executeJavaScript(`(() => {
    window.__backAuditClicks = 0;
    window.__backAuditListener = () => window.__backAuditClicks++;
    document.addEventListener("click", window.__backAuditListener, true);
  })()`);
  try {
    for (const [view, ready] of [["chat", page => page.savedChat], ["schedule", page => page.scheduled],
      ["home", page => page.home && page.readiness.ready]]) {
      const index = history.getActiveIndex();
      await shortcut("H");
      const page = await waitFor(ready, wc);
      result.back.push({ view, rendered: ready(page), steps: index - history.getActiveIndex(),
        forward: history.canGoForward(), lengthPreserved: history.length() === length,
        clicks: await wc.executeJavaScript("window.__backAuditClicks"), source: await source(), primary: await primary() });
      if (!ready(page) || history.getActiveIndex() !== index - 1) throw new Error("back-failed");
    }
  } finally {
    await wc.executeJavaScript(`document.removeEventListener("click", window.__backAuditListener, true);
      delete window.__backAuditListener; delete window.__backAuditClicks; delete window.__settingsAuditChat;`);
  }

  result.stage = "projects";
  const home = await until(options, state => !initial.more || state.more);
  const more = home.more ? await survey("more") : null;
  if (!before.available && !more?.menuSchedule) throw new Error("scheduled-entry-missing");
  const projects = await sidebar("projects", true);
  const variant = projects.available ? "direct" : more?.menuProjects ? "more" : "section";
  if (projects.surfaceReady || (variant === "section" && !home.section)) throw new Error("projects-precondition");
  const scroll = '#app-shell-sidebar [data-app-action-sidebar-scroll]';
  const top = await wc.executeJavaScript(`document.querySelector("${scroll}")?.scrollTop`);
  try {
    const transitions = [];
    if (variant === "section") {
      for (const expanded of [!home.expanded, home.expanded]) {
        await press("P", ["alt"], extra);
        const state = await until(options, page => page.sectionVisible && page.expanded === expanded && !page.menuOpen);
        await wc.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        transitions.push({ expanded: state.expanded, visible: state.sectionVisible, closed: !state.menuOpen });
      }
    } else {
      await press("P", ["alt"], extra);
      await until(() => sidebar("projects"), state => state.surfaceReady, 50000);
    }
    const after = await until(options, state => !state.menuOpen);
    await record("projects", variant, { ...await sidebar("projects", false, true), menuClosed: !after.menuOpen,
      wasExpanded: home.expanded, transitions });
  } finally {
    const current = await options();
    if (home.section && current.section && current.expanded !== home.expanded) {
      await click("section");
      const restored = await until(options, state => state.section && state.expanded === home.expanded);
      if (!restored.section || restored.expanded !== home.expanded) throw new Error("projects-restore-failed");
    }
  }
  if (variant !== "section") {
    await press("O", ["control", "shift"], extra);
    await checkPage(page => page.home && page.readiness.ready);
  }
  if (Number.isFinite(top)) await wc.executeJavaScript(`document.querySelector("${scroll}")?.scrollTo({ top: ${top}, behavior: "instant" })`);

  result.stage = "codex";
  const start = await options();
  if (start.menuOpen || start.codexActive || start.more !== Boolean(more)) throw new Error("codex-precondition");
  if (start.product && (await survey("product")).codexSelected) throw new Error("codex-already-selected");
  const placement = start.product ? "product" : start.directCodex ? "direct" : more?.menuCodex ? "more" : "unavailable";
  await preserved(wc, true);
  await sidebar("codex", true);
  try {
    await shortcut("X");
    if (placement === "unavailable") await delay(3500);
    const after = await until(options, state => !state.menuOpen && (placement === "unavailable" || state.codexActive));
    const outcome = await sidebar("codex", false, true);
    const switched = after.codexActive || (start.product && !after.menuOpen && (await survey("product")).codexSelected);
    await record("codex", placement, { ...outcome, switched, menuClosed: !after.menuOpen,
      direct: start.directCodex, product: start.product, inMore: Boolean(more?.menuCodex) });
    if (start.product && switched) {
      await press("C", ["alt"], extra);
      await checkPage(page => page.composer && !page.temporary);
      const chat = await until(options, state => !state.menuOpen && !state.codexActive);
      result.returnedToChat = chat.product && !chat.menuOpen && !chat.codexActive && !(await survey("product")).codexSelected;
    }
  } finally {
    // Return through the site's own product choice, never a task or a URL.
    if (start.product) {
      const active = await options();
      if (!active.menuOpen) await click("product");
      const menu = await until(options, state => state.choices);
      if (!menu.choices) throw new Error("product-restore-unavailable");
      if (active.codexActive || menu.codexSelected) await click("chatGPT");
      else await press("Escape", [], extra);
      const restored = await until(options, state => !state.menuOpen && !state.codexActive && state.product);
      if (restored.menuOpen || restored.codexActive || !restored.product) throw new Error("product-restore-failed");
      if (menu.codexSelected && (await survey("product")).codexSelected) throw new Error("product-still-selected");
    }
  }
  delete result.stage;
}

let primaryWindow;
const additionalWindows = [];
app.on("browser-window-created", (_event, window) => {
  if (primaryWindow) { additionalWindows.push(window); return; }
  primaryWindow = window;
  const wc = window.webContents;
  const began = Date.now();
  wc.on("did-navigate-in-page", (_event, url) => {
    const pathname = new URL(url).pathname;
    result.routeEvents.push({ ms: Date.now() - began, category: pathname === "/" ? "home" : pathname.startsWith("/settings") ? "settings" : "other" });
  });
  const inspect = (target = wc) => target.executeJavaScript(`({
    ...(${inspectPage})(${JSON.stringify(COMPOSER_SELECTOR)}),
    readiness: (${inspectLiveReadiness})(${JSON.stringify(COMPOSER_SELECTOR)})
  })`, true);
  const waitFor = async (predicate, target = wc) => {
    const deadline = Date.now() + 50000;
    while (Date.now() < deadline) {
      try { const state = await inspect(target); if (predicate(state)) return state; } catch {}
      await delay(250);
    }
    return inspect(target);
  };
  const press = async (key, modifiers = ["control"], target = window) => {
    target.focus();
    target.webContents.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
    if (!modifiers.some(modifier => ["control", "alt", "meta"].includes(modifier))) target.webContents.sendInputEvent({ type: "char", keyCode: key, modifiers });
    target.webContents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    await delay(200);
  };
  const preserved = (target, remember = false) => target.executeJavaScript(`(${inspectPreservation})(${JSON.stringify(COMPOSER_SELECTOR)}, ${remember})`);
  const focusComposer = () => wc.executeJavaScript(`(() => {
    const editor = [...document.querySelectorAll(${JSON.stringify(COMPOSER_SELECTOR)})].find(element => element.getBoundingClientRect().height > 0);
    if (editor) editor.focus();
  })()`, true);
  (async () => {
    try {
      const initial = await waitFor(state => state.readiness.ready);
      if (!initial.readiness.ready) {
        result.error = initial.readiness.challenge ? "site-challenge" : initial.readiness.signInRequired ? "sign-in-required" : "composer-unavailable";
        finish(3); return;
      }
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(5); return; }
      const settingsMenu = Menu.getApplicationMenu().getMenuItemById("chatgpt-settings");
      result.menu = Boolean(settingsMenu?.enabled && settingsMenu.accelerator === "Control+Alt+,");
      for (const mode of ["shortcut", "menu"]) {
        if (mode === "menu") {
          // Site New Chat is setup only, independent of the Back check below.
          await press("O", ["control", "shift"]);
          const ready = await waitFor(state => state.home && state.composer);
          if (!ready.home || !ready.composer) { result.error = "new-chat-reset-unavailable"; finish(3); return; }
        }
        await wc.executeJavaScript(`(() => {
          window.__settingsAuditDocument = true;
          const editor = [...document.querySelectorAll(${JSON.stringify(COMPOSER_SELECTOR)})].find(element => element.getBoundingClientRect().height > 0);
          editor.focus();
        })()`, true);
        const zoom = wc.getZoomFactor();
        const font = await wc.executeJavaScript("getComputedStyle(document.body).fontFamily");
        window.focus();
        if (mode === "shortcut") {
          // Explicit test input, independent of production shortcut parsing.
          wc.sendInputEvent({ type: "keyDown", keyCode: ",", modifiers: ["control", "alt"] });
          wc.sendInputEvent({ type: "keyUp", keyCode: ",", modifiers: ["control", "alt"] });
        } else {
          require("electron").Menu.getApplicationMenu().getMenuItemById("chatgpt-settings").click();
        }
        const state = await waitFor(state => state.settingsReady);
        result.checks.push({ mode, ...state, zoomPreserved: wc.getZoomFactor() === zoom,
          fontPreserved: await wc.executeJavaScript(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(font)}`) });
        if (!state.settingsReady) { result.error = "settings-not-rendered"; finish(4); return; }
      }
      const zoom = wc.getZoomFactor();
      const font = await wc.executeJavaScript("getComputedStyle(document.body).fontFamily");
      const checkAction = async (name, key, temporary) => {
        await focusComposer();
        await press(key, ["control", "alt"]);
        const state = await waitFor(page => page.home && page.composer && page.temporary === temporary && (temporary ? page.offControl : page.onControl));
        const passed = state.home && state.composer && state.temporary === temporary && (temporary ? state.offControl : state.onControl);
        result.actions.push({ name, ...state, passed, zoomPreserved: wc.getZoomFactor() === zoom,
          fontPreserved: await wc.executeJavaScript(`getComputedStyle(document.body).fontFamily === ${JSON.stringify(font)}`) });
        if (!passed) throw new Error("action-not-rendered");
        await delay(200);
      };
      await checkAction("temporary-from-settings", "T", true);
      await checkAction("temporary-off-after-settings", "T", false);
      await checkAction("temporary-on", "T", true);
      await checkAction("temporary-off", "T", false);

      for (const mode of ["f", "F"]) {
        await press(",", ["control", "alt"]);
        if (!(await waitFor(page => page.settingsReady)).settingsReady) throw new Error("settings-not-rendered");
        const available = await wc.executeJavaScript(`(() => {
          const button = document.querySelector("#app-shell-sidebar nav button[role='link']");
          if (!button || !button.getBoundingClientRect().height) return false;
          window.__returnHintClicks = 0;
          button.addEventListener("click", () => window.__returnHintClicks++, {once:true});
          return true;
        })()`);
        if (!available) {
          result.hintReturns.push({ mode, available: false });
          await press("O", ["control", "shift"]); // Audit reset only, never presented as the Home binding.
          await waitFor(page => page.home && page.composer);
          continue;
        }
        await press("Escape", []);
        await press(mode, mode === "F" ? ["shift"] : []);
        const code = await wc.executeJavaScript(`(() => {
          const rect = document.querySelector("#app-shell-sidebar nav button[role='link']").getBoundingClientRect();
          const marker = [...document.querySelectorAll("[data-specshell-hints] > div")].find(el => el.style.display !== "none" && Math.abs(parseFloat(el.style.left) - (rect.left + 4)) < 3 && Math.abs(parseFloat(el.style.top) - (rect.top + 4)) < 3);
          return marker?.getAttribute("data-hint-code") || null;
        })()`);
        if (!code) throw new Error("return-hint-unavailable");
        for (const key of code) await press(key, []);
        const state = await waitFor(page => page.home && page.composer);
        const clicks = await wc.executeJavaScript("window.__returnHintClicks");
        result.hintReturns.push({ mode, available: true, home: state.home, composer: state.composer, sameDocument: state.sameDocument, clicks, codeLength: code.length });
        if (!state.home || !state.composer || clicks !== 1) throw new Error("return-hint-failed");
      }

      if (!(await inspect()).readiness.ready) throw new Error("primary-composer-unavailable");
      await preserved(wc, true);
      const primaryZoom = wc.getZoomFactor();
      const newWindowMenu = Menu.getApplicationMenu().getMenuItemById("new-window");
      result.newWindowMenu = Boolean(newWindowMenu?.enabled && newWindowMenu.label === "New Window" && newWindowMenu.accelerator === "Control+Alt+N");
      if (!result.newWindowMenu) throw new Error("new-window-menu-unavailable");
      await focusComposer();
      await press("N", ["control", "alt"]);
      const creationDeadline = Date.now() + 5000;
      while (!additionalWindows.length && Date.now() < creationDeadline) await delay(100);
      const extra = additionalWindows[0];
      if (!extra) throw new Error("new-window-unavailable");
      const extraWC = extra.webContents;
      const extraState = await waitFor(page => page.readiness.ready || page.readiness.signInRequired, extraWC);
      const preferences = extraWC.getLastWebPreferences();
      const primaryAgent = wc.getUserAgent();
      result.newWindow = {
        created: additionalWindows.length, total: BrowserWindow.getAllWindows().length,
        focused: extra.isFocused(), home: extraState.home, readiness: extraState.readiness,
        sharedSession: extraWC.session === wc.session && wc.session === session.defaultSession,
        primary: { ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === primaryZoom },
        security: {
          contextIsolation: preferences.contextIsolation === true, nodeIntegration: preferences.nodeIntegration === true,
          sandbox: preferences.sandbox === true,
          ...await extraWC.executeJavaScript("({ processHidden: typeof process === 'undefined', requireHidden: typeof require === 'undefined' })"),
          debuggerDetached: !extraWC.debugger.isAttached(),
        },
        identity: {
          appFallbackMatches: app.userAgentFallback === primaryAgent,
          windowMatches: extraWC.getUserAgent() === primaryAgent,
          sessionMatches: extraWC.session.getUserAgent() === primaryAgent,
          navigatorMatches: await extraWC.executeJavaScript(`navigator.userAgent === ${JSON.stringify(primaryAgent)}`),
        },
      };
      if (!extraState.readiness.ready || !extraState.home || additionalWindows.length !== 1 ||
          BrowserWindow.getAllWindows().length !== 2 || !result.newWindow.sharedSession ||
          !result.newWindow.focused || !Object.values(result.newWindow.primary).every(Boolean) ||
          !Object.values(result.newWindow.identity).every(Boolean) || !result.newWindow.security.contextIsolation ||
          result.newWindow.security.nodeIntegration || !result.newWindow.security.sandbox ||
          !result.newWindow.security.processHidden || !result.newWindow.security.requireHidden ||
          !result.newWindow.security.debuggerDetached) throw new Error("new-window-state-failed");

      await auditNavigation(extra, press, waitFor, preserved,
        async () => ({ ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === primaryZoom }));

      const closed = new Promise(resolve => extra.once("closed", () => resolve(true)));
      extra.close();
      const extraClosed = await Promise.race([closed, delay(5000).then(() => false)]);
      result.windowClose = {
        extraClosed, extraDestroyed: extra.isDestroyed(), remaining: BrowserWindow.getAllWindows().length,
        primaryAuthenticated: !window.isDestroyed() && (await inspect()).readiness.ready,
        primary: { ...await preserved(wc), zoomPreserved: wc.getZoomFactor() === primaryZoom },
      };
      if (!extraClosed || !extra.isDestroyed() || result.windowClose.remaining !== 1 ||
          !result.windowClose.primaryAuthenticated || !Object.values(result.windowClose.primary).every(Boolean)) throw new Error("extra-window-close-failed");
      result.userAgent = await identity.verify(wc);
      if (!result.userAgent.verified) { result.error = "user-agent-identity-mismatch"; finish(5); return; }
      // Exercise the real Quit path rather than forcing app.exit() on success.
      app.once("will-quit", () => {
        result.shutdown = { primaryDestroyed: window.isDestroyed(), remaining: BrowserWindow.getAllWindows().length };
        clearTimeout(timeout);
        finished = true;
        fs.writeFileSync(output, JSON.stringify(result));
      });
      await press("Q");
    } catch { result.error = "audit-failed"; finish(1); }
  })();
});
require(path.resolve(__dirname, "../../main.js"));
