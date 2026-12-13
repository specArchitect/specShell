const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { startFixtureServer } = require("../helpers/fixture-server");
const { createProfile, launchApp, clickMenuItem, getZoomFactor, trackExternalOpens, readExternalOpens } = require("../helpers/launch-app");

test.describe.configure({ mode: "serial" });
let app, page, profile, fixture;
const overlay = "[data-specshell-hints='true']";
async function press(key, { repeat = false, modifiers = /^[qxcps]$/i.test(key) ? ["alt"] : ["control"] } = {}) {
  return app.evaluate(({ BrowserWindow }, { key, repeat, modifiers }) => new Promise(resolve => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    wc.once("before-input-event", event => resolve(event.defaultPrevented));
    wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers: repeat ? [...modifiers, "isAutoRepeat"] : modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
  }), { key, repeat, modifiers });
}
async function restartWithShortcuts(shortcuts) {
  await app.close();
  fs.writeFileSync(profile.settingsPath, JSON.stringify({ ...profile.readSettings(), shortcuts }));
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
  await page.waitForURL(fixture.url);
  await trackExternalOpens(app);
}
function modeledInput(input) {
  return app.evaluate(({ BrowserWindow }, input) => {
    const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    BrowserWindow.getAllWindows()[0].webContents.emit("before-input-event", event, { type: "keyDown", alt: false, control: false, shift: false, meta: false, ...input });
    return event.defaultPrevented;
  }, input);
}
async function route(path) {
  await page.evaluate(path => {
    document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-action-blocker], [data-action-decoy]').forEach(el => { if (el.id !== "navigation-menu") el.remove(); });
    window.__requireConfirmation = false;
    window.__transitionDelay = 0;
    window.__temporaryUnavailable = false;
    window.__temporaryDisabled = false;
    window.__surface = "chat";
    window.__pins = { home: true, codex: true, projects: true, schedule: true };
    window.__menuFormat = "explore";
    window.__menuDelay = 0;
    document.getElementById("navigation-menu").hidden = true;
    for (const id of ["home", "codex", "projects", "projects-heading", "schedule"]) {
      const control = document.querySelector(`#${id}`);
      control.hidden = false;
      control.disabled = false;
      control.removeAttribute("aria-disabled");
    }
    document.querySelector("#projects-heading").setAttribute("aria-expanded", "false");
    document.querySelector("#projects-list").hidden = true;
    document.querySelector("#busy-controls").replaceChildren();
    history.pushState(history.state, "", path);
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    window.__actionCounts = { home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 };
    window.__actionDocument = true;
    window.__ringPainted = false;
  }, path);
}
const counts = () => page.evaluate(() => window.__actionCounts);
async function navigationFinished() {
  await expect(page.locator("#navigation-menu")).toBeHidden();
  await expect.poll(() => page.locator("#navigation-menu").evaluate(el => getComputedStyle(el).filter)).toBe("none");
  if (await page.locator("#product").count()) await page.waitForFunction(() => window.__focusReturned);
  await expectNoButtonRing();
}
async function expectNoButtonRing() {
  expect(await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
    resolve(window.__ringPainted || document.activeElement.matches("button"));
  })))).toBe(false);
}
async function addSidebarDecoys() {
  await page.locator("main").evaluate(el => {
    const navigation = document.createElement("nav");
    navigation.innerHTML = '<button role="button" data-app-action-sidebar-section-toggle>Projects</button><button data-sidebar-destination="builtin:automations">Schedule</button><button>New project</button><button>Create scheduled task</button>';
    for (const button of navigation.querySelectorAll("button")) button.onclick = () => { window.__actionCounts.decoy++; };
    el.append(navigation);
    const section = document.createElement("button");
    section.setAttribute("data-app-action-sidebar-section-toggle", "");
    section.setAttribute("data-action-decoy", "");
    section.textContent = "Projects archive";
    section.onclick = () => { window.__actionCounts.decoy++; };
    document.querySelector("#app-shell-sidebar nav").prepend(section);
    const savedItems = document.createElement("div");
    savedItems.setAttribute("data-action-decoy", "");
    savedItems.setAttribute("role", "group");
    savedItems.setAttribute("aria-label", "Saved projects and chats");
    savedItems.innerHTML = '<a href="/c/saved-projects">Projects</a><button type="button">Projects</button><a href="/c/saved-schedule">Schedule</a><button type="button">Schedule</button>';
    for (const control of savedItems.querySelectorAll("a, button")) control.onclick = event => {
      event.preventDefault();
      window.__actionCounts.decoy++;
    };
    document.querySelector("#app-shell-sidebar nav").prepend(savedItems);
  });
}

test.beforeAll(async () => {
  fixture = await startFixtureServer("chat-actions-fixture.html");
  profile = createProfile({ css: "body { font-family: monospace !important; font-size: 19px !important; }", settings: JSON.stringify({ zoomFactor: 1.25, vimiumNavigationEnabled: false, trustedNavigationHosts: ["localhost"] }) });
  app = await launchApp(profile, fixture.url);
  page = await app.firstWindow();
  await page.waitForURL(fixture.url);
  await trackExternalOpens(app);
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); profile?.remove(); });
test.beforeEach(async () => {
  // Let the preceding action observe a completed confirmation before the next
  // test replaces its document state with an unrelated route.
  await page.waitForTimeout(150);
  await route("/");
});

test("Alt+N reaches site New Chat first, then toggles Chat → Work → Chat while typing", async () => {
  await route("/c/fixture");
  await page.evaluate(() => window.__enableModes());
  try {
    const pressN = () => press("N", { modifiers: ["alt"] });
    await pressN();
    const active = page.locator('[aria-label="Composer mode"] [aria-pressed="true"]');
    await expect(active).toHaveText("Chat");
    await page.locator("textarea").fill("Keep this draft");
    for (const mode of ["Work", "Chat"]) {
      await pressN();
      await expect(active).toHaveText(mode);
      await expect(page.locator("h1")).toHaveText(mode === "Work" ? "Work" : "Home");
      await expect(page.locator("textarea")).toHaveValue("Keep this draft");
      await expect(page.locator("textarea")).toBeFocused();
      await expectNoButtonRing();
    }
    expect(await page.evaluate(() => window.__modes)).toEqual({ newChat: 1, switched: 2 });
    expect(await counts()).toMatchObject({ newChat: 1, submitted: 0, codex: 0 });
  } finally { await page.evaluate(() => delete window.__modes); }
});

test("Alt+N follows manual selection, ignores repeats and preserves Vimium, Tab and confirmation focus", async () => {
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.waitForFunction(() => window.__specShellVimiumNavigation.isEnabled());
    await page.evaluate(() => window.__enableModes());
    const chat = page.getByRole("button", { name: "Chat", exact: true });
    const work = page.getByRole("button", { name: "Work", exact: true });
    await work.click();
    await expect(work).toHaveAttribute("aria-pressed", "true");
    await page.locator("textarea").focus();
    await page.evaluate(() => { window.__ringPainted = false; });
    await press("N", { modifiers: ["alt"] });
    await expect(chat).toHaveAttribute("aria-pressed", "true");
    await press("N", { modifiers: ["alt"], repeat: true });
    await press("N", { modifiers: ["alt", "shift"] });
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", {
      key: "n", altKey: true, isComposing: true, bubbles: true,
    })));
    await expectNoButtonRing();
    expect(await page.evaluate(() => window.__modes)).toEqual({ newChat: 0, switched: 2 });
    await page.keyboard.press("Escape");
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    const code = await chat.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return [...document.querySelectorAll("[data-hint-code]")].find(marker =>
        Math.abs(parseFloat(marker.style.left) - rect.left - 4) < 3 &&
        Math.abs(parseFloat(marker.style.top) - rect.top - 4) < 3)?.dataset.hintCode;
    });
    expect(code).toBeTruthy();
    await page.keyboard.type(code);
    await expect(chat).toBeFocused();
    await expect(chat).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    await expect(work).toBeFocused();
    await expect(work).toHaveCSS("outline-style", "solid");
    await page.locator("textarea").fill("Unsaved");
    await page.evaluate(() => { window.__requireConfirmation = true; });
    await press("N", { modifiers: ["alt"] });
    await expect(page.locator("#cancel")).toBeFocused();
    await page.locator("#cancel").click();
    await expect(chat).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("textarea")).toHaveValue("Unsaved");
  } finally {
    await page.evaluate(() => delete window.__modes);
    await clickMenuItem(app, "Vimium-Style Navigation", { checked: false });
  }
});

test("Alt+N stays with the site when the switch is hidden, unusable, ambiguous or unrelated", async () => {
  try {
    for (const variant of ["hidden", "locked", "disabled", "covered", "ambiguous", "sidebar", "dialog"]) {
      await page.evaluate(variant => {
        window.__enableModes();
        const group = document.querySelector('[aria-label="Composer mode"]');
        const work = group.lastElementChild;
        if (variant === "hidden") group.style.display = "none";
        if (variant === "locked") work.insertAdjacentHTML("beforeend", '<span class="sr-only">Requires upgrade</span>');
        if (variant === "disabled") work.disabled = true;
        if (variant === "covered") work.style.pointerEvents = "none";
        if (variant === "ambiguous") work.setAttribute("aria-pressed", "true");
        if (variant === "sidebar") {
          const nav = document.createElement("nav");
          group.replaceWith(nav);
          nav.append(group);
        }
        if (variant === "dialog") document.querySelector("main").insertAdjacentHTML("beforeend", '<div role="dialog">Blocking dialog</div>');
      }, variant);
      await press("N", { modifiers: ["alt"] });
      await expect.poll(() => page.evaluate(() => window.__modes), { message: variant }).toEqual({ newChat: 1, switched: 0 });
    }
    await page.goto(fixture.altUrl);
    await page.evaluate(() => window.__enableModes());
    await press("N", { modifiers: ["alt"] });
    await expect.poll(() => page.evaluate(() => window.__modes)).toEqual({ newChat: 1, switched: 0 });
  } finally { await page.goto(fixture.url); }
});

test("Alt+Q with no previous entry preserves a draft", async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.navigationHistory.clear());
  await page.locator("textarea").fill("Unsent fixture draft");
  await press("Q");
  await page.waitForTimeout(200);
  await expect(page.locator("textarea")).toHaveValue("Unsent fixture draft");
  expect(await counts()).toMatchObject({ home: 0, newChat: 0, temporary: 0, pageKeys: 0 });
});

test("Alt+Q goes back one history entry at a time and preserves Forward", async () => {
  await route("/schedules");
  await route("/c/fixture");
  await route("/settings/account");
  for (const [path, title] of [["c/fixture", "Conversation"], ["schedules", "Schedules"], ["", "Home"]]) {
    await page.locator("main input, main textarea").focus();
    await press("Q");
    await expect(page).toHaveURL(fixture.url + path);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  }
  await page.goForward();
  await expect(page).toHaveURL(fixture.url + "schedules");
  expect(await counts()).toMatchObject({ home: 0, newChat: 0, codex: 0, back: 0, pageKeys: 0, submitted: 0 });
});

test("Alt+Q respects a blocking dialog and same-URL history on the home screen", async () => {
  await route("/c/previous");
  await route("/");
  await page.evaluate(() => {
    history.pushState({ sameURL: true }, "", "/");
    document.body.insertAdjacentHTML("beforeend", '<div role="alertdialog">Confirm</div>');
  });
  await press("Q");
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => history.state.sameURL)).toBe(true);
  await page.getByRole("alertdialog").evaluate(el => el.remove());
  await press("Q");
  await page.waitForFunction(() => !history.state?.sameURL);
  expect(page.url()).toBe(fixture.url);
  await press("Q");
  await expect(page).toHaveURL(fixture.url + "c/previous");
  expect(await counts()).toMatchObject({ home: 0, newChat: 0, back: 0 });
});

test("Alt+X activates only Codex while typing", async () => {
  await page.locator("textarea").fill("Retain until the site's own action handles it");
  await press("X");
  await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ codex: 1, home: 0, newChat: 0, submitted: 0 });
  expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  expect(await getZoomFactor(app)).toBe(1.25);
  await press("Q");
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
});

test("Alt+X uses the supplied builtin:codex destination even without a text label", async () => {
  await page.locator("#codex span").evaluate(el => { el.textContent = ""; });
  try {
    await press("X");
    await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ codex: 1, newChat: 0, home: 0 });
  } finally { await page.locator("#codex span").evaluate(el => { el.textContent = "Codex"; }); }
});

test("the supplied Codex control is not lost when the site wraps its rail in main", async () => {
  await page.locator("#codex").evaluate(el => document.querySelector("main").prepend(el));
  try {
    await press("X");
    await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ codex: 1, newChat: 0 });
  } finally {
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__specShellVimiumNavigation));
  }
});

for (const state of ["available", "missing", "selected", "ignored"]) test(`Alt+X hides the product menu when Codex is ${state}`, async () => {
  await page.evaluate(state => window.__installSwitcher(state), state);
  try {
    await press("X");
    await page.waitForFunction(() => window.__switchFrames > 0 && !document.querySelector("[data-specshell-nav-trigger]"));
    await navigationFinished();
    expect(await page.evaluate(() => window.__switchFlash)).toBe(false);
    if (state === "available") {
      const product = page.locator("#product");
      await expect(product).toHaveCSS("outline-style", "none");
      await expect(product).toHaveCSS("box-shadow", "none");
      await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
      await press("X");
      await page.waitForTimeout(150);
      await expect(page.locator("#product")).toHaveText("Codex");
      await press("C");
      await expect(page.locator("#product")).toHaveText("ChatGPT");
      await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
      await navigationFinished();
      expect(await page.evaluate(() => window.__switchFrames > 0 && !window.__switchFlash)).toBe(true);
      await expect(product).toHaveCSS("outline-style", "none");
      await expect(product).toHaveCSS("box-shadow", "none");
      await page.locator("#new-chat").focus();
      await page.keyboard.press("Tab");
      await expect(product).toBeFocused();
      await expect(product).toHaveCSS("outline-style", "solid");
      expect(await counts()).toMatchObject({ chatgpt: 1, pageKeys: 0 });
    } else await expect(page.locator("textarea")).toBeVisible();
    expect(await counts()).toMatchObject({ codex: Number(state === "available"), home: 0, newChat: 0, decoy: 0, submitted: 0 });
  } finally {
    await page.locator("#product").evaluate(el => el.remove());
    await page.locator("#navigation-menu").evaluate(el => el.replaceChildren());
  }
});

test("Alt+C selects even a checked ChatGPT row from Settings and Scheduled", async () => {
  await page.evaluate(() => window.__installSwitcher("available"));
  try {
    for (const path of ["/settings/account", "/schedules"]) {
      await route(path);
      await page.locator("main input").focus();
      await press("C");
      await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
      await navigationFinished();
      expect(await page.evaluate(() => window.__switchFrames > 0 && !window.__switchFlash)).toBe(true);
      expect(await counts()).toMatchObject({ chatgpt: 1, home: 0, codex: 0, back: 0, newChat: 0, submitted: 0 });
    }
  } finally {
    await page.locator("#product").evaluate(el => el.remove());
    await page.locator("#navigation-menu").evaluate(el => el.replaceChildren());
  }
});

test("Alt+C and Alt+X ignore a static wordmark and an unrelated open menu", async () => {
  await page.evaluate(() => {
    document.getElementById("codex").hidden = true;
    document.querySelector("#app-shell-sidebar").insertAdjacentHTML("afterbegin", '<svg data-action-decoy><title>ChatGPT</title></svg>');
    const menu = document.getElementById("navigation-menu");
    menu.innerHTML = '<button role="menuitem">ChatGPT</button><button role="menuitem">Codex</button>';
    menu.hidden = false;
    menu.onclick = document.querySelector("[data-action-decoy]").onclick = () => window.__actionCounts.decoy++;
  });
  try {
    await press("C");
    await page.waitForTimeout(150);
    await press("X");
    await page.waitForTimeout(150);
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await counts()).toMatchObject({ codex: 0, newChat: 0, decoy: 0 });
  } finally {
    await page.locator("#navigation-menu").evaluate(el => { el.onclick = null; el.hidden = true; el.replaceChildren(); });
  }
});

test("the Projects heading remains a working manual section toggle rather than the navigation target", async () => {
  await page.locator("#projects-heading").click();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#projects-list")).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 1 });
  await page.locator("#projects-heading").click();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#projects-list")).toBeHidden();
  expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 2 });
});

for (const path of ["/", "/settings/account"]) test(`Alt+P invokes only Projects navigation while typing at ${path} without reloading or toggling the heading`, async () => {
  await route(path);
  await addSidebarDecoys();
  const editor = page.locator("main input, main textarea");
  await editor.fill("Keep this unsent fixture draft");
  let documents = 0;
  const request = req => { if (req.resourceType() === "document") documents++; };
  page.on("request", request);
  try {
    await press("P");
    await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
    await expect.poll(counts).toMatchObject({ projects: 1, projectsHeading: 0, schedule: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 });
    await press("P", { repeat: true });
    await page.waitForTimeout(150);
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#projects-list")).toBeHidden();
    expect(await counts()).toMatchObject({ projects: 1, projectsHeading: 0, pageKeys: 0, decoy: 0 });
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(documents).toBe(0);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect(page.locator("body")).toHaveCSS("font-size", "19px");
    expect(await readExternalOpens(app)).toEqual([]);
  } finally { page.off("request", request); }
});

for (const path of ["/", "/settings/account", "/projects"]) test(`Alt+S invokes only the actual Schedule action while typing at ${path} without a reload`, async () => {
  await route(path);
  await addSidebarDecoys();
  await page.locator("main input, main textarea").fill("The website owns this draft transition");
  const originalUrl = page.url();
  let documents = 0;
  const request = req => { if (req.resourceType() === "document") documents++; };
  page.on("request", request);
  try {
    await press("S");
    await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ schedule: 1, projects: 0, projectsHeading: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 });
    await press("S", { repeat: true });
    await page.waitForTimeout(150);
    expect(await counts()).toMatchObject({ schedule: 1, projectsHeading: 0, pageKeys: 0, decoy: 0 });
    // This site's action changes its surface without changing the route.
    expect(page.url()).toBe(originalUrl);
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(documents).toBe(0);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
    await expect(page.locator("body")).toHaveCSS("font-size", "19px");
    expect(await readExternalOpens(app)).toEqual([]);
  } finally { page.off("request", request); }
});

for (const format of ["explore", "compact"]) for (const [key, name, heading] of [["X", "codex", "Codex"], ["P", "projects", "Projects"], ["S", "schedule", "Schedules"]]) {
  test(`Alt+${key} activates unpinned ${name} from the ${format} menu without changing pins or toggling Projects`, async () => {
    await route("/c/fixture");
    await page.evaluate(name => window.__setPinned(name, false), name);
    await page.evaluate(format => { window.__menuFormat = format; window.__menuDelay = format === "compact" ? 150 : 0; }, format);
    const pins = await page.evaluate(() => ({ ...window.__pins }));
    await page.locator("textarea").fill("Unsent fixture draft");
    await press(key);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(await counts()).toMatchObject({ [name]: 1, projectsHeading: 0, submitted: 0, decoy: 0 });
    expect(await page.evaluate(() => window.__pins)).toEqual(pins);
    await navigationFinished();
    expect(await page.evaluate(() => window.__menuFlashed)).toBe(false);
    if (format === "compact") expect(await page.evaluate(() => window.__menuMaskObserved)).toBe(true);
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    await press(key, { repeat: true });
    expect(await counts()).toMatchObject({ [name]: 1, projectsHeading: 0 });
  });
}

for (const opened of [false, true]) test(`Alt+S finds the separate sidebar More menu, initially open: ${opened}`, async () => {
  await page.evaluate(() => {
    window.__setPinned("schedule", false);
    window.__menuFormat = "compact";
    window.__menuDelay = 100;
    document.querySelector("#app-shell-sidebar nav").prepend(document.querySelector("#more"));
  });
  try {
    if (opened) {
      await page.locator("#more").click();
      await expect(page.getByRole("menuitem")).toBeVisible();
      await page.evaluate(() => { window.__ringPainted = false; });
    }
    await press("S");
    await expect(page.getByRole("heading", { name: "Schedules" })).toBeVisible();
    await navigationFinished();
    expect(await counts()).toMatchObject({ schedule: 1, decoy: 0 });
    expect(await page.evaluate(() => window.__pins.schedule)).toBe(false);
    if (!opened) {
      expect(await page.evaluate(() => window.__menuFlashed)).toBe(false);
      expect(await page.locator("#more").evaluate(el => el.matches(":hover"))).toBe(false);
    }
  } finally { await page.locator("#more").evaluate(el => document.querySelector("#new-chat").before(el)); }
});

for (const [key, id] of [["P", "projects"], ["S", "schedule"]]) {
  for (const state of ["absent", "hidden", "disabled", "aria-disabled", "covered", "dialog"]) test(`Alt+${key} preserves the view and draft when its sidebar control is ${state}, ignoring exact-name sidebar and main-content decoys`, async () => {
    await route("/c/fixture");
    await addSidebarDecoys();
    await page.locator("textarea").fill("Do not discard or submit this draft");
    const originalUrl = page.url();
    const control = await page.locator(`#${id}`).elementHandle();
    try {
      await control.evaluate((el, state) => {
        if (state === "absent") el.remove();
        else if (state === "hidden") el.hidden = true;
        else if (state === "disabled") el.disabled = true;
        else if (state === "aria-disabled") el.setAttribute("aria-disabled", "true");
        else {
          const blocker = document.createElement("div");
          blocker.setAttribute("data-action-blocker", "");
          if (state === "dialog") {
            blocker.setAttribute("role", "alertdialog");
            blocker.innerHTML = "<h2>Unrelated website dialog</h2><button>Continue</button>";
            blocker.querySelector("button").onclick = () => { window.__actionCounts.decoy++; };
          } else {
            const rect = el.getBoundingClientRect();
            Object.assign(blocker.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, zIndex: "20", background: "white" });
          }
          document.body.append(blocker);
        }
      }, state);
      await press(key);
      await page.waitForTimeout(150);
      await navigationFinished();
      expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 0, schedule: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0, decoy: 0 });
      await expect(page.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
      await expect(page.locator("textarea")).toHaveValue("Do not discard or submit this draft");
      await expect(page.getByRole("region", { name: "Projects", exact: true })).toBeHidden();
      await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
      expect(page.url()).toBe(originalUrl);
      expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
      expect(await readExternalOpens(app)).toEqual([]);
    } finally {
      await control.evaluate(el => {
        if (!el.isConnected) {
          if (el.id === "projects") document.querySelector("#new-chat").before(el);
          else document.querySelector("#app-shell-sidebar nav").append(el);
        }
        el.hidden = false;
        el.disabled = false;
        el.removeAttribute("aria-disabled");
        document.querySelectorAll("[data-action-blocker]").forEach(blocker => blocker.remove());
      });
      await control.dispose();
    }
  });
}

test("Alt+P expands and collapses the clipped Projects list once per press", async () => {
  await route("/c/fixture");
  await page.locator("textarea").fill("Unsent draft");
  await page.evaluate(() => {
    document.querySelector("#projects").hidden = true;
    window.__setPinned("schedule", false);
    window.__menuFormat = "compact";
    const nav = document.querySelector("#app-shell-sidebar nav");
    nav.style.cssText = "max-height:100px;overflow:auto";
    const group = document.createElement("div");
    group.style.marginTop = "400px";
    group.append(document.querySelector("#projects-heading"));
    group.insertAdjacentHTML("beforeend", '<button aria-haspopup="menu">Options</button><button data-app-action-sidebar-project-create>New project</button>');
    for (const el of group.querySelectorAll("button:not(#projects-heading)")) el.onclick = () => window.__actionCounts.decoy++;
    nav.insertBefore(group, document.querySelector("#projects-list"));
  });
  try {
    const heading = page.locator("#projects-heading");
    await expect(heading).not.toBeInViewport();
    for (const expanded of [true, false]) {
      await press("P");
      await expect(heading).toHaveAttribute("aria-expanded", String(expanded));
      await expect(heading).toBeInViewport();
      await press("P", { repeat: true });
      await expect(page.locator("#projects-list")).toBeVisible({ visible: expanded });
      await expectNoButtonRing();
      await page.locator("textarea").focus();
    }
    expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 2, schedule: 0, decoy: 0, submitted: 0 });
    await expect(page.locator("textarea")).toHaveValue("Unsent draft");
    await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
    await page.waitForFunction(() => window.__specShellVimiumNavigation.isEnabled());
    await page.keyboard.press("Escape");
    await expect(page.locator("textarea")).not.toBeFocused();
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    const code = await heading.evaluate(button => {
      const rect = button.getBoundingClientRect();
      return [...document.querySelectorAll("[data-hint-code]")].find(marker =>
        Math.abs(parseFloat(marker.style.left) - rect.left - 4) < 3 &&
        Math.abs(parseFloat(marker.style.top) - rect.top - 4) < 3)?.dataset.hintCode;
    });
    expect(code).toBeTruthy();
    await page.keyboard.type(code);
    await expect(heading).toBeFocused();
    await expect(heading).toHaveCSS("outline-style", "solid");
  } finally {
    await clickMenuItem(app, "Vimium-Style Navigation", { checked: false });
    await page.reload();
    await page.waitForFunction(() => window.__specShellVimiumNavigation);
  }
});

for (const expanded of [false, true]) test(`Alt+P ignores an unverified ${expanded ? "expanded" : "collapsed"} Projects heading`, async () => {
  await route("/c/fixture");
  if (expanded) {
    await page.locator("#projects-heading").click();
    await page.evaluate(() => { window.__actionCounts.projectsHeading = 0; });
  }
  await page.locator("textarea").fill("Keep this draft when Projects navigation is absent");
  // The manual setup click above is allowed to show focus.
  await page.evaluate(() => { window.__ringPainted = false; });
  const originalUrl = page.url();
  const control = await page.locator("#projects").elementHandle();
  try {
    await control.evaluate(el => el.remove());
    await press("P");
    await page.waitForTimeout(150);
    await navigationFinished();
    expect(await counts()).toMatchObject({ projects: 0, projectsHeading: 0, home: 0, codex: 0, schedule: 0, newChat: 0, temporary: 0, back: 0, pageKeys: 0, submitted: 0 });
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", String(expanded));
    if (expanded) await expect(page.locator("#projects-list")).toBeVisible();
    else await expect(page.locator("#projects-list")).toBeHidden();
    await expect(page.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
    await expect(page.locator("textarea")).toHaveValue("Keep this draft when Projects navigation is absent");
    expect(page.url()).toBe(originalUrl);
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  } finally {
    await control.evaluate(el => document.querySelector("#new-chat").before(el));
    await control.dispose();
  }
});

for (const [key, id] of [["Q", "home"], ["X", "codex"]]) test(`${key} never substitutes New Chat or a main-content decoy for a missing navigation control`, async () => {
  await page.locator(`#${id}`).evaluate(el => { el.hidden = true; });
  await page.locator("main").evaluate((el, id) => {
    const decoy = document.createElement("button");
    decoy.setAttribute("aria-label", id === "home" ? "Home" : "Codex");
    decoy.onclick = () => { window.__actionCounts.newChat++; };
    el.append(decoy);
  }, id);
  await press(key);
  await page.waitForTimeout(150);
  expect(await counts()).toMatchObject({ home: 0, codex: 0, newChat: 0 });
  await navigationFinished();
});

test("Codex keeps the existing external-window policy", async () => {
  await page.locator("#codex").evaluate(el => {
    el.onclick = () => { window.open("https://example.test/codex", "_blank"); };
  });
  try {
    await press("X");
    await expect.poll(() => readExternalOpens(app)).toContain("https://example.test/codex");
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    // Reload the isolated fixture to restore the site's normal action.
    await page.reload();
    await page.waitForFunction(() => Boolean(window.__specShellVimiumNavigation));
    await trackExternalOpens(app);
  }
});

test("Ctrl+B and Alt+B remain website keys", async () => {
  await route("/settings/account");
  await press("B");
  await press("B", { modifiers: ["alt"] });
  expect(await counts()).toMatchObject({ home: 0, codex: 0, newChat: 0, pageKeys: 2 });
});

test("Ctrl+T enables and disables real temporary UI while typing with Vimium disabled", async () => {
  await page.locator("textarea").focus();
  await press("T");
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn off temporary chat", exact: true })).toBeVisible();
  await page.locator("textarea").focus();
  await press("T");
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ temporary: 2, home: 0, pageKeys: 0, submitted: 0 });
  expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  expect(await getZoomFactor(app)).toBe(1.25);
  await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  expect(await readExternalOpens(app)).toEqual([]);
});

for (const path of ["/settings/account", "/projects", "/tasks"]) test(`Ctrl+T opens temporary home from ${path}`, async () => {
  await route(path);
  await press("T");
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ home: 0, newChat: 1, temporary: 1, back: 0 });
});

for (const key of ["Q", "X", "C", "P", "S", "T"]) test(`${key} ignores auto-repeat and additional modifiers`, async () => {
  await route("/settings/account");
  const base = key === "T" ? "control" : "alt";
  const extra = key === "T" ? "alt" : "control";
  // Ctrl/Meta+Alt+Q belong to the existing quit handler, not to navigation.
  // The pure recognition test covers rejection without triggering that action.
  const combinations = key === "Q" ? [[base, "shift"]] : [[base, "shift"], [base, extra], [base, "meta"]];
  for (const modifiers of combinations) await press(key, { modifiers });
  await press(key, { repeat: true });
  await page.waitForTimeout(200);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0, temporary: 0, pageKeys: combinations.length });
});

test("overlapping and repeated temporary input cannot toggle twice", async () => {
  await page.evaluate(() => { window.__transitionDelay = 300; });
  await press("T");
  await press("T");
  await press("T", { repeat: true });
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
  await page.waitForTimeout(250);
  expect(await counts()).toMatchObject({ temporary: 1, home: 0 });
});

test("new shortcuts also work with Vimium and an active hint overlay", async () => {
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    await press("T");
    await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
    await page.waitForTimeout(150);
    await route("/settings/account");
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    await press("Q");
    await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

for (const [key, action] of [["P", "projects"], ["S", "schedule"]]) test(`Alt+${key} works while typing and with active hints when Vimium is enabled`, async () => {
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.locator("textarea").fill("Unsent fixture draft");
    await press(key);
    if (action === "schedule") await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    await expect.poll(counts).toMatchObject({ [action]: 1, projectsHeading: 0, home: 0, newChat: 0, submitted: 0, pageKeys: 0 });
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#projects-list")).toBeHidden();
    await route("/");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("f");
    await expect(page.locator(overlay)).toBeVisible();
    await press(key);
    if (action === "schedule") await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
    await expect.poll(counts).toMatchObject({ [action]: 1, projectsHeading: 0, home: 0, newChat: 0, submitted: 0, pageKeys: 0 });
    await expect(page.locator(overlay)).toHaveCount(0);
    await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#projects-list")).toBeHidden();
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

for (const key of ["X", "T"]) test(`${key} preserves website confirmation and cancellation`, async () => {
  await route(key === "T" ? "/?temporary-chat=true" : "/c/fixture");
  await page.locator("textarea").fill("Do not discard");
  await page.evaluate(() => { window.__requireConfirmation = true; });
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(page.locator("#cancel")).toBeFocused();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("textarea")).toHaveValue("Do not discard");
  await page.waitForTimeout(200);
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: key === "X" ? "Codex" : "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ submitted: 0, back: 0 });
  await expect.poll(() => page.evaluate(() => window.__specShellActionConfirmation === undefined)).toBe(true);
});

for (const [key, action] of [["P", "projects"], ["S", "schedule"]]) test(`Alt+${key} preserves its website confirmation and cancellation without unrelated actions`, async () => {
  await route("/c/fixture");
  await page.locator("textarea").fill("Do not discard");
  await page.evaluate(() => { window.__requireConfirmation = true; });
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(page.locator("#cancel")).toBeFocused();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("textarea")).toHaveValue("Do not discard");
  await expect(page.getByRole("heading", { name: "Conversation", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Projects", exact: true })).toBeHidden();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
  expect(await counts()).toMatchObject({ [action]: 1, projectsHeading: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, submitted: 0, pageKeys: 0 });
  await page.waitForTimeout(200);
  await page.locator("textarea").focus();
  await press(key);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  if (action === "schedule") await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
  await expect(page.locator("#projects-heading")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#projects-list")).toBeHidden();
  expect(await counts()).toMatchObject({ [action]: 2, projectsHeading: 0, home: 0, codex: 0, newChat: 0, temporary: 0, back: 0, submitted: 0, pageKeys: 0 });
  expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
  expect(await getZoomFactor(app)).toBe(1.25);
  await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  await expect.poll(() => page.evaluate(() => window.__specShellActionConfirmation === undefined)).toBe(true);
});

test("temporary shortcut continues after confirming the preliminary Home action", async () => {
  await route("/settings/account");
  await page.evaluate(() => { window.__requireConfirmation = true; });
  await press("T");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Temporary chat", exact: true })).toBeVisible();
});

for (const setting of ["__temporaryUnavailable", "__temporaryDisabled"]) test(`unavailable mode control does not fake success: ${setting}`, async () => {
  await page.evaluate(setting => { window[setting] = true; dispatchEvent(new PopStateEvent("popstate")); }, setting);
  await page.locator("textarea").fill("Retain this draft");
  await press("T");
  await page.waitForTimeout(200);
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  await expect(page.locator("textarea")).toHaveValue("Retain this draft");
  expect(await counts()).toMatchObject({ temporary: 0, home: 0 });
});

test("page shortcuts are neither registered globally nor intercepted on another origin", async () => {
  expect(await app.evaluate(({ globalShortcut }) => ["Alt+Q", "Alt+X", "Alt+C", "Alt+P", "Alt+S", "Control+T"].map(key => globalShortcut.isRegistered(key)))).toEqual([false, false, false, false, false, false]);
  await page.goto(fixture.altUrl);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.focus();
    window.webContents.focus();
  });
  await page.waitForFunction(() => document.hasFocus());
  for (const [index, key] of ["Q", "X", "C", "P", "S", "T"].entries()) {
    const prevented = await app.evaluate(({ BrowserWindow }, key) => new Promise(resolve => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.once("before-input-event", event => resolve(event.defaultPrevented));
      const modifiers = key === "T" ? ["control"] : ["alt"];
      wc.sendInputEvent({ type: "keyDown", keyCode: key, modifiers });
      wc.sendInputEvent({ type: "keyUp", keyCode: key, modifiers });
    }), key);
    expect(prevented).toBe(false);
    // Native input is asynchronous; acknowledge each renderer key before
    // sending the next chord rather than only observing before-input-event.
    await expect.poll(counts).toMatchObject({ pageKeys: index + 1 });
  }
  await expect.poll(counts).toMatchObject({ home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0, temporary: 0, pageKeys: 6 });
  await page.goto(fixture.url);
  await page.locator("textarea").fill("Stay here");
  await press("Q");
  await page.waitForTimeout(150);
  expect(page.url()).toBe(fixture.url);
  await expect(page.locator("textarea")).toHaveValue("Stay here");
  expect(await readExternalOpens(app)).toEqual([]);
});

for (const [path, mode, count] of [["/settings/account", "f", 27], ["/projects", "F", 53], ["/tasks", "f", 53]]) test(`busy ${path} return hint activates exactly once with ${mode}`, async () => {
  await route(path);
  await clickMenuItem(app, "Vimium-Style Navigation", { checked: true });
  try {
    await page.evaluate(count => {
      for (let i = 0; i < count - 1; i++) {
        const button = document.createElement("button");
        button.textContent = `Item ${i}`;
        document.querySelector("#busy-controls").append(button);
      }
    }, count);
    await page.keyboard.press(mode);
    await expect(page.locator(overlay)).toBeVisible();
    const code = await page.evaluate(() => {
      const r = document.querySelector("#back").getBoundingClientRect();
      return [...document.querySelectorAll("[data-specshell-hints] > div")].find(el => Math.abs(parseFloat(el.style.left) - r.left - 4) < 3 && Math.abs(parseFloat(el.style.top) - r.top - 4) < 3)?.getAttribute("data-hint-code");
    });
    expect(code).toHaveLength(2);
    await page.keyboard.type(code);
    await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
    await expect(page.locator(overlay)).toHaveCount(0);
    expect(await counts()).toMatchObject({ back: 1, submitted: 0 });
  } finally { await clickMenuItem(app, "Vimium-Style Navigation", { checked: false }); }
});

test("all remapped page actions replace their old keys, remain local and consume repeats", async () => {
  const actions = [
    ["home", "1", "Q", ["alt"], "Home"],
    ["codex", "2", "X", ["alt"], "Codex"],
    ["projects", "3", "P", ["alt"], "Projects"],
    ["schedule", "4", "S", ["alt"], "Schedules"],
    ["temporary", "5", "T", ["control"], "Temporary chat"],
    ["chatgpt", "6", "C", ["alt"], "Home"],
  ];
  const shortcuts = Object.fromEntries(actions.map(([action, key]) => [action, `Control+Alt+${key}`]));
  await restartWithShortcuts(shortcuts);
  expect(await app.evaluate(({ globalShortcut }, keys) => keys.map(key => globalShortcut.isRegistered(key)), Object.values(shortcuts))).toEqual([false, false, false, false, false, false]);
  let documents = 0;
  page.on("request", request => { if (request.resourceType() === "document") documents++; });
  for (const [action, key, oldKey, oldModifiers, heading] of actions) {
    await route(action === "home" || action === "chatgpt" ? "/projects" : "/");
    if (action === "chatgpt") await page.evaluate(() => window.__installSwitcher("available"));
    if (["codex", "projects", "schedule", "temporary"].includes(action)) {
      await page.locator(`#${action}`).evaluate(button => {
        button.addEventListener("click", () => button.focus(), { once: true, capture: true });
        if (button.id === "temporary") window.__transitionDelay = 80;
      });
    }
    await page.locator("main input, main textarea").focus();
    expect(await press(oldKey, { modifiers: oldModifiers })).toBe(false);
    await expect.poll(counts).toMatchObject({ pageKeys: 1 });
    expect(await press(key, { modifiers: ["control", "alt", "shift"] })).toBe(false);
    expect(await modeledInput({ key, control: true, alt: true, isComposing: true })).toBe(false);
    expect(await press(key, { modifiers: ["control", "alt"], repeat: true })).toBe(true);
    expect(await counts()).toMatchObject({ home: 0, codex: 0, projects: 0, schedule: 0, temporary: 0 });
    expect(await press(key, { modifiers: ["control", "alt"] })).toBe(true);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    if (action === "chatgpt") await navigationFinished();
    else await expectNoButtonRing();
    expect(await press(key, { modifiers: ["control", "alt"], repeat: true })).toBe(true);
    await page.waitForTimeout(150);
    expect(await counts()).toEqual({
      home: 0, codex: 0, projects: 0, projectsHeading: 0, schedule: 0, newChat: 0,
      temporary: 0, back: 0, pageKeys: 1, submitted: 0, decoy: 0, [action]: action === "home" ? 0 : 1,
    });
    expect(await page.evaluate(() => window.__actionDocument)).toBe(true);
    expect(await getZoomFactor(app)).toBe(1.25);
    await expect(page.locator("body")).toHaveCSS("font-family", "monospace");
  }
  expect(documents).toBe(0);
  expect(await readExternalOpens(app)).toEqual([]);
  await page.goto(fixture.altUrl);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.focus(); win.webContents.focus();
  });
  await page.waitForFunction(() => document.hasFocus());
  for (const [, key] of actions) expect(await press(key, { modifiers: ["control", "alt"] })).toBe(false);
  expect(await counts()).toMatchObject({ home: 0, codex: 0, projects: 0, schedule: 0, temporary: 0, submitted: 0 });
  await page.goto(fixture.url);
});

test("an explicit specShell Alt+N remap takes priority over both site actions", async () => {
  await restartWithShortcuts({ projects: "Alt+N" });
  await page.evaluate(() => window.__enableModes());
  expect(await press("N", { modifiers: ["alt"] })).toBe(true);
  await expect(page.locator("h1")).toHaveText("Projects");
  expect(await page.evaluate(() => window.__modes)).toEqual({ newChat: 0, switched: 0 });
});

test("a valid Back/Projects swap assigns each former key to its new action", async () => {
  await restartWithShortcuts({ home: "Alt+P", projects: "Alt+Q" });
  expect(profile.readSettings().shortcuts).toMatchObject({ home: "Alt+P", projects: "Alt+Q" });
  await route("/");
  expect(await press("Q")).toBe(true);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 1, home: 0, projectsHeading: 0 });
  expect(await press("P")).toBe(true);
  await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 1, home: 0, newChat: 0, pageKeys: 0 });
});

test("an implicit shifted-punctuation page binding consumes native input and repeats", async () => {
  await restartWithShortcuts({ projects: "Alt+!" });
  await route("/");
  expect(await press("1", { modifiers: ["alt", "shift"] })).toBe(true);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await press("1", { modifiers: ["alt", "shift"], repeat: true })).toBe(true);
  await page.waitForTimeout(150);
  expect(await counts()).toMatchObject({ projects: 1, projectsHeading: 0, pageKeys: 0 });
});

for (const [binding, input] of [
  ["Control+Shift+,", { key: ",", code: "Comma", control: true, shift: true }],
  ["Control+;", { key: ";", code: "Comma", control: true }],
]) test(`modeled layout: exact Projects ${binding} precedes default Settings comma compatibility`, async () => {
  await restartWithShortcuts({ projects: binding });
  await route("/");
  expect(await modeledInput(input)).toBe(true);
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 1, projectsHeading: 0, home: 0, pageKeys: 0 });
  await route("/");
  expect(await press(",")).toBe(true);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await route("/");
  expect(await modeledInput({ key: ":", code: "Comma", control: true })).toBe(true);
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  expect(await counts()).toMatchObject({ projects: 0, home: 0, newChat: 0, temporary: 0 });
});
