/*
 * specShell
 * Developer: specArchitect
 * Author: alter.daemon (https://github.com/alterdaemon)
 * License: Apache-2.0; see NOTICE for upstream attribution.
 */

const { ipcRenderer, webFrame } = require("electron");

// Run before the site's own key handlers. A configured specShell binding
// already takes precedence in Electron's before-input-event.
const originArg = process.argv.findLast(arg => arg.startsWith("--specshell-origin="));
if (process.isMainFrame && originArg === `--specshell-origin=${location.origin}`) {
  const visible = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('[inert], [aria-hidden="true"]');
  const shown = selector => [...document.querySelectorAll(selector)].filter(visible);

  window.addEventListener("keydown", event => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || !event.altKey ||
        event.ctrlKey || event.shiftKey || event.metaKey || event.key.toLowerCase() !== "n") return;

    if (shown('dialog[open], [role="dialog"], [role="alertdialog"]').length) return;
    const groups = shown('[role="group"][aria-label="Composer mode"]')
      .filter(el => !el.closest("nav, aside, article, [data-message-author-role], [contenteditable], [role=menu]"));
    if (groups.length !== 1) return;
    const buttons = [...groups[0].querySelectorAll('button[type="button"][aria-pressed]')];
    if (buttons.length !== 2 || !buttons.every(button => {
      if (!visible(button) || button.matches(':disabled, [aria-disabled="true"]')) return false;
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    })) return;

    // Include screen-reader text: "Work Requires upgrade" isn't a mode switch.
    const [chat, work] = buttons;
    if (chat.textContent.trim() !== "Chat" || work.textContent.trim() !== "Work" ||
        !buttons.some(button => button.ariaPressed === "true")) return;
    const target = buttons.find(button => button.ariaPressed === "false");
    if (!target) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const editor = document.activeElement;
    target.click();
    if (document.activeElement === target) {
      if (editor?.matches("textarea, [contenteditable=true]") && editor.isConnected) editor.focus({ preventScroll: true });
      else target.blur();
    }
  }, true);

  // ChatGPT's own Delete chat key does nothing in Work chats or before a chat
  // has loaded. The open chat's title menu offers Delete in every chat, so use
  // that entry and leave the decision to the site's confirmation.
  const CHAT = /\/c\/([^/]+)$/;
  const TITLE = "[data-chat-title-menu]";
  const CHAT_ID = "data-chatgpt-conversation-selection-target";
  const TRANSCRIPT = `main [${CHAT_ID}]`;
  let deletion = null;
  const nextFrame = () => new Promise(requestAnimationFrame);

  // The address changes before the site replaces the previous chat on screen.
  // Remember what was showing, so the key can never act on the wrong chat.
  let path = location.pathname, leaving = new WeakMap();
  window.navigation.addEventListener("currententrychange", event => {
    if (path === location.pathname) return;
    // A new chat's temporary address is replaced in place by its final one.
    if (event.navigationType !== "replace" || !CHAT.test(location.pathname)) {
      const previous = shown(`${TITLE}, ${TRANSCRIPT}`).filter(el => CHAT.test(path) || leaving.has(el));
      leaving = new WeakMap(previous.map(el => [el, el.matches(TITLE) ? el.textContent : null]));
    }
    path = location.pathname;
  });
  const openTitle = () => {
    const titles = shown(TITLE), transcripts = shown(TRANSCRIPT);
    const id = location.pathname.match(CHAT)?.[1];
    // A chat created in this window keeps a local id until it is reopened.
    const current = transcripts.some(el => el.getAttribute(CHAT_ID) === id) ||
      (transcripts.length === 1 && !leaving.has(transcripts[0]));
    return current && titles.length === 1 && leaving.get(titles[0]) !== titles[0].textContent && titles[0];
  };

  const deleteChat = async () => {
    const run = deletion = { stopped: false, menu: () => null };
    const chat = location.pathname, previous = document.activeElement;
    // Bounded, action-time waits only. Leaving the chat or other input stops them.
    const active = () => !run.stopped && location.pathname === chat;
    const until = async (probe, ms) => {
      for (const end = performance.now() + ms; active() && performance.now() < end; await nextFrame()) {
        const found = probe();
        if (found) return found;
      }
    };
    const focusGuard = new AbortController();
    let popup, dialog, mask;
    try {
      const trigger = await until(openTitle, 10000);
      if (!trigger) return;
      run.menu = () => trigger.ariaExpanded === "true" ? document.getElementById(trigger.getAttribute("aria-controls")) : null;

      // The site focuses the title after its menu closes or the confirmation is
      // cancelled. Return to the editor instead, until the user's next input.
      if (previous !== trigger) trigger.addEventListener("focus", () => {
        if (dialog && !dialog.isConnected) focusGuard.abort();
        if (previous?.matches("input, textarea, [contenteditable=true]") && previous.isConnected) previous.focus({ preventScroll: true });
        else trigger.blur();
      }, { signal: focusGuard.signal });
      for (const type of ["keydown", "pointerdown"]) window.addEventListener(type, event => {
        if (!event.isTrusted || dialog?.isConnected) return;
        if (dialog) focusGuard.abort();
        else if (type === "pointerdown") run.stopped = true;
      }, { capture: true, signal: focusGuard.signal });

      // Hide only menus, in both the Radix and the native popover variant.
      mask = webFrame.insertCSS(`
        ${TITLE} { background-color: ${getComputedStyle(trigger).backgroundColor} !important; transition: none !important; }
        [role="menu"], :is([data-radix-popper-content-wrapper], [popover]):has([role="menu"]) {
          filter: opacity(0) !important; animation: none !important; transition: none !important;
        }
      `);

      // Delete is missing until the chat has loaded, when its messages appear. A
      // new chat offers it some seconds after its first reply, so keep checking.
      let loaded = false, entry;
      for (const end = performance.now() + 15000; !entry && performance.now() < end;) {
        await until(() => !loaded && (loaded = shown("[data-chatgpt-search-message-ids], [data-testid^='conversation-turn-'], [data-message-author-role]").length > 0), loaded ? 700 : 3000);
        if (!active()) return;
        if (!run.menu()) {
          const rect = trigger.getBoundingClientRect();
          const init = { bubbles: true, cancelable: true, composed: true, button: 0, pointerType: "mouse", isPrimary: true,
            clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
          trigger.dispatchEvent(new PointerEvent("pointerdown", init));
          trigger.dispatchEvent(new MouseEvent("mousedown", init)); // Also clears Vimium hints.
          if (trigger.matches("[popovertarget], [commandfor]")) trigger.click();
        }
        // Allow slow rows, but a complete menu without Delete needs reopening.
        let complete = 0;
        await until(() => {
          popup = run.menu() || popup;
          const rows = popup ? [...popup.querySelectorAll('[role="menuitem"]')].filter(row => !row.matches('[aria-disabled="true"], [data-disabled]')) : [];
          const styled = rows.filter(row => row.matches('[class*="danger"]'));
          entry = rows.find(row => row.textContent.trim() === "Delete") || (styled.length === 1 ? styled[0] : null);
          if (rows.length) complete ||= performance.now();
          return entry || (complete && performance.now() - complete > 300);
        }, 5000);
        if (!entry) await closeMenu(run, popup);
      }
      if (!entry || !active()) return;

      entry.click();
      dialog = await until(() => shown('[role="dialog"], [role="alertdialog"]').find(el => el.querySelector('button[type="submit"]')), 3000);
      // Match the site's own shortcut: Enter confirms and Escape cancels.
      if (await until(() => dialog?.contains(document.activeElement), 500)) dialog.querySelector('button[type="submit"]').focus();
    } finally {
      if (!dialog) await closeMenu(run, popup);
      for (let frames = 0; frames < 60 && popup?.checkVisibility(); frames++) await nextFrame();
      if (mask) webFrame.removeInsertedCSS(mask);
      if (!dialog) setTimeout(() => focusGuard.abort(), 500);
      deletion = null;
    }
  };

  async function closeMenu(run, popup) {
    run.menu()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, composed: true }));
    for (let frames = 0; frames < 60 && (run.menu() || popup?.checkVisibility()); frames++) await nextFrame();
  }

  window.addEventListener("keydown", event => {
    if (!deletion || !event.isTrusted || ["Alt", "AltGraph", "Control", "Meta", "Shift"].includes(event.key)) return;
    // The hidden menu has single-letter shortcuts, including Archive. Typing
    // stops the action and must never reach that menu.
    deletion.stopped = true;
    if (deletion.menu()) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);

  ipcRenderer.on("specshell:delete-chat", () => {
    if (!deletion && CHAT.test(location.pathname) &&
        !shown('dialog:modal, [aria-modal="true"], [role="alertdialog"]').length) deleteChat();
  });
}
