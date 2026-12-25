const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const { createProfile, launchApp, clickMenuItem } = require("../helpers/launch-app");

let app, page, profile, fixture;

// Trusted native input: the page never sees a scripted shortcut.
const press = (key, modifiers = ["alt"], { repeat = false } = {}) => app.evaluate(({ BrowserWindow }, { key, modifiers, repeat }) => {
  const wc = BrowserWindow.getAllWindows()[0].webContents;
  wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: repeat ? [...modifiers, "isAutoRepeat"] : modifiers });
  if (/^[a-z]$/i.test(key) && !modifiers.length) wc.sendInputEvent({ type: "char", keyCode: key });
  if (!repeat) wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
}, { key, modifiers, repeat });
const chat = () => page.evaluate(() => ({ ...window.__chat, watch: undefined, confirm: undefined }));
const siteKeys = () => page.evaluate(() => window.__siteDeleteKeys);
const dialog = () => page.locator("[data-confirm-delete]");
const editor = () => page.locator("#prompt-textarea");

async function openChat(options = {}, path = `/c/${options.id || "fixture"}`) {
  await page.evaluate(({ options, path }) => {
    document.querySelectorAll("[data-chat-model], [data-blocker]").forEach(el => el.remove());
    window.__requireConfirmation = false;
    window.__surface = "chat";
    history.pushState(history.state, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
    window.__chat = undefined;
    window.__siteDeleteKeys = 0;
    window.__ringPainted = false;
    if (options) { window.__installChat(options); window.__chat.watch(); }
  }, { options, path });
}
async function settled() {
  await expect(page.locator('[role="menu"]:not(#navigation-menu)').filter({ visible: true })).toHaveCount(0);
  await page.waitForTimeout(150);
}
async function expectInvisible() {
  const state = await chat();
  expect(state.flash, "the chat menu or its button became visible").toBe(false);
  expect(await page.evaluate(() => window.__ringPainted), "a button focus ring was painted").toBe(false);
}

test.beforeAll(async () => {
  fixture = await startFixtureServer("chat-actions-fixture.html");
  profile = createProfile({ settings: JSON.stringify({ vimiumNavigationEnabled: false, trustedNavigationHosts: ["localhost"] }) });
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
  await page.waitForURL(fixture.url);
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); profile?.remove(); });
test.afterEach(async () => { await settled(); });

for (const kind of ["work", "chat"]) for (const menu of ["radix", "popover"]) {
  test(`Alt+Delete confirms a ${kind} conversation through its ${menu} menu without showing it`, async () => {
    await openChat({ kind, menu });
    await editor().fill("Keep this draft");
    await press("Delete");
    await expect(dialog()).toBeVisible();
    await expect(dialog().locator('[type="submit"]')).toBeFocused();
    await settled();
    await expectInvisible();
    expect(await chat()).toMatchObject({ opened: 1, picked: ["Delete"], deleted: [], source: "menu" });
    expect((await chat()).frames, "the frame check must have observed the hidden menu").toBeGreaterThan(0);
    // One action: neither the site's own handler nor the editor also ran.
    expect(await siteKeys()).toBe(0);
    await expect(editor()).toHaveValue("Keep this draft");

    await press("Escape", []);
    await expect(dialog()).toHaveCount(0);
    await expect(editor()).toBeFocused();
    await settled();
    await expectInvisible();
    expect((await chat()).deleted).toEqual([]);

    await press("Delete");
    await expect(dialog().locator('[type="submit"]')).toBeFocused();
    await press("Enter", []);
    await page.keyboard.press("Enter").catch(() => {});
    await expect(dialog()).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    expect((await chat()).deleted).toEqual(["fixture"]);
  });
}

test("without a focused editor, cancelling leaves no focused button", async () => {
  await openChat({ kind: "work" });
  await page.evaluate(() => document.activeElement?.blur());
  await press("Delete");
  await expect(dialog()).toBeVisible();
  await settled();
  await press("Escape", []);
  await expect(dialog()).toHaveCount(0);
  await settled();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await expectInvisible();
  // Deliberate keyboard navigation can still focus the title and shows it.
  await page.locator("#new-chat").focus();
  await page.locator("[data-chat-title-menu]").focus();
  await expect(page.locator("[data-chat-title-menu]")).toBeFocused();
  await expect(page.locator("[data-chat-title-menu]")).toHaveCSS("outline-style", "solid");
});

for (const kind of ["work", "chat"]) test(`a key pressed while a ${kind} chat loads opens the confirmation once it is ready`, async () => {
  await openChat({ kind, loadAfter: 900 });
  await editor().focus();
  await press("Delete");
  await page.waitForTimeout(400);
  await expect(dialog()).toHaveCount(0);
  expect((await chat()).opened, "nothing may open while Delete is unavailable").toBe(0);
  await expect(dialog()).toBeVisible();
  await expect(dialog().locator('[type="submit"]')).toBeFocused();
  await settled();
  await expectInvisible();
  expect(await chat()).toMatchObject({ opened: 1, picked: ["Delete"], deleted: [] });
  await press("Escape", []);
  await expect(dialog()).toHaveCount(0);
});

test("typing or leaving the chat cancels a pending request", async () => {
  await openChat({ kind: "work", loadAfter: 700 });
  await editor().focus();
  await press("Delete");
  await press("h", []);
  await expect(editor()).toHaveValue("h");
  await page.waitForTimeout(1200);
  await expect(dialog()).toHaveCount(0);
  expect(await chat()).toMatchObject({ opened: 0, picked: [] });

  await openChat({ kind: "work", loadAfter: 700, id: "first" });
  await press("Delete");
  await openChat({ kind: "work", id: "second" });
  await page.waitForTimeout(1200);
  await expect(dialog()).toHaveCount(0);
  expect(await chat()).toMatchObject({ id: "second", opened: 0, picked: [], deleted: [] });
});

test("the previous chat is never offered while the address already names the next one", async () => {
  await openChat({ kind: "work", id: "old" });
  // The site changes the address before it replaces the old header and messages.
  await page.evaluate(() => history.pushState(history.state, "", "/c/new"));
  await press("Delete");
  await page.waitForTimeout(500);
  await expect(dialog()).toHaveCount(0);
  expect(await chat()).toMatchObject({ id: "old", opened: 0, picked: [] });
  await page.evaluate(() => { window.__installChat({ kind: "work", id: "new" }); window.__chat.watch(); });
  await expect(dialog()).toBeVisible();
  await expect(dialog()).toContainText("Delete chat new?");
  expect(await chat()).toMatchObject({ id: "new", picked: ["Delete"], deleted: [] });
  await press("Escape", []);
  await expect(dialog()).toHaveCount(0);
});

test("a new chat keeps working when its temporary address is replaced", async () => {
  await openChat(null, "/");
  await page.evaluate(() => {
    history.replaceState(history.state, "", "/c/new-chat:local");
    dispatchEvent(new PopStateEvent("popstate"));
    window.__installChat({ kind: "work", id: "new-chat:local", deletable: false });
    window.__chat.watch();
    history.replaceState(history.state, "", "/c/final");
    // Measured on the site: Delete can follow the first reply by several seconds.
    setTimeout(() => { window.__chat.deletable = true; }, 7000);
  });
  await editor().focus();
  await press("Delete");
  await expect(dialog()).toBeVisible({ timeout: 10000 });
  await settled();
  await expectInvisible();
  expect(await chat()).toMatchObject({ picked: ["Delete"], deleted: [] });
  await press("Escape", []);
  await expect(dialog()).toHaveCount(0);
  await expect(editor()).toBeFocused();
});

for (const key of ["a", "r", "p"]) test(`typing ${key} can never reach the hidden menu's letter shortcuts`, async () => {
  await openChat({ kind: "work", deletable: false });
  await editor().focus();
  await press("Delete");
  await page.waitForFunction(() => window.__chat.opened > 0 && document.querySelector('[data-chat-title-menu][aria-expanded="true"]'));
  await press(key, []);
  await settled();
  expect((await chat()).picked).toEqual([]);
  await expectInvisible();
  await expect(editor()).toBeFocused();
});

test("a chat without Delete is left alone after bounded attempts", async () => {
  test.setTimeout(45000);
  await openChat({ kind: "work", deletable: false });
  await editor().fill("Draft");
  await press("Delete");
  await page.waitForTimeout(16500);
  const { opened } = await chat();
  expect(opened, "the key must outlast a slow new chat").toBeGreaterThan(5);
  await page.waitForTimeout(3000);
  expect(await chat()).toMatchObject({ opened, picked: [], deleted: [] });
  await settled();
  await expectInvisible();
  await expect(dialog()).toHaveCount(0);
  await expect(editor()).toHaveValue("Draft");
});

test("Delete is found by its danger style in other languages and never guessed", async () => {
  for (const [danger, picked] of [[["Delete"], 1], [["Delete", "Archive"], 0]]) {
    await openChat({ kind: "work" });
    await page.evaluate(danger => {
      window.__labels = new MutationObserver(() => {
        for (const row of document.querySelectorAll('#chat-menu [role="menuitem"]')) {
          if (!row.dataset.name) row.dataset.name = row.textContent;
          if (row.textContent === "Delete") row.firstChild.textContent = "Usuń";
          if (danger.includes(row.dataset.name)) row.classList.add("text-danger");
        }
      });
      window.__labels.observe(document.body, { childList: true, subtree: true });
    }, danger);
    await press("Delete");
    if (picked) {
      await expect(dialog()).toBeVisible();
      await press("Escape", []);
      await expect(dialog()).toHaveCount(0);
    } else {
      await page.waitForFunction(() => window.__chat.opened > 0);
      await page.waitForTimeout(1300);
      await press("Escape", []);
      await expect(dialog()).toHaveCount(0);
    }
    expect((await chat()).picked).toEqual(picked ? ["Delete"] : []);
    await page.evaluate(() => window.__labels.disconnect());
    await settled();
  }
});

test("a held key opens one confirmation", async () => {
  await openChat({ kind: "work" });
  await press("Delete");
  for (let i = 0; i < 4; i++) await press("Delete", ["alt"], { repeat: true });
  await expect(dialog()).toBeVisible();
  await settled();
  expect(await chat()).toMatchObject({ opened: 1, picked: ["Delete"], deleted: [] });
  await press("Escape", []);
  await expect(dialog()).toHaveCount(0);
});

for (const kind of ["work", "chat"]) test(`Ctrl+Delete still deletes the next word in a ${kind} conversation`, async () => {
  await openChat({ kind });
  await editor().fill("one two three");
  await editor().evaluate(el => el.setSelectionRange(0, 0));
  await press("Delete", ["control"]);
  await expect(editor()).toHaveValue(/^\s?two three$/);
  await page.waitForTimeout(300);
  await expect(dialog()).toHaveCount(0);
  expect(await chat()).toMatchObject({ opened: 0, picked: [], deleted: [] });
});

test("other keys do nothing, and the action needs an open chat without a blocking dialog", async () => {
  await openChat({ kind: "work" });
  await editor().focus();
  for (const modifiers of [[], ["control"], ["control", "shift"], ["control", "alt"], ["alt", "shift"], ["alt", "meta"], ["shift"]]) await press("Delete", modifiers);
  await page.waitForTimeout(300);
  await expect(dialog()).toHaveCount(0);
  expect(await chat()).toMatchObject({ opened: 0, picked: [] });

  for (const path of ["/", "/settings/keyboard-shortcuts", "/projects"]) {
    await openChat(null, path);
    const field = page.locator("#view input, #view textarea").first();
    await field.fill("one two");
    await field.evaluate(el => el.setSelectionRange(0, 0));
    await press("Delete");
    await page.waitForTimeout(200);
    await expect(field).toHaveValue("one two");
    await expect(dialog()).toHaveCount(0);
  }

  await openChat({ kind: "work" });
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div data-blocker role="dialog" aria-modal="true" style="position:fixed;inset:80px;background:white">Site dialog</div>'));
  await press("Delete");
  await page.waitForTimeout(300);
  expect(await chat()).toMatchObject({ opened: 0, picked: [] });

  // A non-modal panel must not disable the action for the chats that show one.
  await page.evaluate(() => { document.querySelector("[data-blocker]").removeAttribute("aria-modal"); });
  await press("Delete");
  await expect(dialog()).toBeVisible();
  await press("Escape", []);
  await expect(dialog()).toHaveCount(0);
});

test("Vimium hints clear and the action works from command mode", async () => {
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await openChat({ kind: "work" });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("f");
    await expect(page.locator("[data-specshell-hints='true']")).toBeVisible();
    await press("Delete");
    await expect(dialog()).toBeVisible();
    await expect(page.locator("[data-specshell-hints='true']")).toHaveCount(0);
    await settled();
    await expectInvisible();
    await press("Escape", []);
    await expect(dialog()).toHaveCount(0);
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

test("another origin never triggers the action", async () => {
  await page.goto(fixture.altUrl + "c/fixture");
  await page.evaluate(() => { window.__surface = "chat"; dispatchEvent(new PopStateEvent("popstate")); window.__installChat({ kind: "work" }); });
  await page.locator("#prompt-textarea").focus();
  await press("Delete");
  await expect.poll(siteKeys).toBe(1);
  await page.waitForTimeout(300);
  expect(await chat()).toMatchObject({ opened: 0, picked: [] });
  await page.goto(fixture.url);
});

async function restart(shortcuts) {
  await app.close();
  fs.writeFileSync(profile.settingsPath, JSON.stringify({ ...profile.readSettings(), shortcuts }));
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
  await page.waitForURL(fixture.url);
}

test("the action is remappable, stays local and releases its old key", async () => {
  await restart({ deleteChat: "Control+Alt+D" });
  try {
    expect(profile.readSettings().shortcuts.deleteChat).toBe("Control+Alt+D");
    expect(await app.evaluate(({ globalShortcut }) => ["Alt+Delete", "Control+Alt+D"].map(key => globalShortcut.isRegistered(key)))).toEqual([false, false]);
    await openChat({ kind: "work" });
    await press("Delete");
    await expect.poll(siteKeys, { message: "the released key belongs to the page" }).toBe(1);
    await press("D", ["control", "alt"]);
    await expect(dialog()).toBeVisible();
    await settled();
    await expectInvisible();
    await press("Escape", []);
    await expect(dialog()).toHaveCount(0);
  } finally { await restart({}); }
  expect(profile.readSettings().shortcuts.deleteChat).toBe("Alt+Delete");
});

test("an older Alt+Delete assignment keeps its action after the upgrade", async () => {
  await restart({ projects: "Alt+Delete" });
  try {
    expect(profile.readSettings().shortcuts.deleteChat).toBeUndefined();
    await openChat({ kind: "work" });
    await press("Delete");
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await expect(dialog()).toHaveCount(0);
  } finally { await restart({}); }
});
