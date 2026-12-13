/*
 * specShell
 * Developer: specArchitect
 * Author: alter.daemon (https://github.com/alterdaemon)
 * License: Apache-2.0; see NOTICE for upstream attribution.
 */

// Decide before the site's New Chat handler runs. A configured specShell
// binding already takes precedence in Electron's before-input-event.
const originArg = process.argv.findLast(arg => arg.startsWith("--specshell-origin="));
if (process.isMainFrame && originArg === `--specshell-origin=${location.origin}`) {
  window.addEventListener("keydown", event => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing || !event.altKey ||
        event.ctrlKey || event.shiftKey || event.metaKey || event.key.toLowerCase() !== "n") return;

    const visible = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest('[inert], [aria-hidden="true"]');
    if ([...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')].some(visible)) return;
    const groups = [...document.querySelectorAll('[role="group"][aria-label="Composer mode"]')]
      .filter(el => visible(el) && !el.closest("nav, aside, article, [data-message-author-role], [contenteditable], [role=menu]"));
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
}
