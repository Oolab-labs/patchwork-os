#!/usr/bin/env node
// June items on the sign-in page: J-03 (form has no card or surface), J-04
// ("Sign in" text smaller than the label), J-05 (the error is not announced).
//
//   node june-01-login.cjs <instance> <dashboard-url>
//
// Makes exactly one wrong guess at the password. Changes nothing on the install.
const J = require("./june-lib.cjs");
const { lib } = J;

(async () => {
  const { instance, base } = J.args("june-01-login.cjs");
  const c = J.collector(instance, "june-01-login");

  const measure = (page) =>
    page.evaluate(() => {
      const form = document.querySelector("form");
      const main = document.querySelector("main");
      const chain = [];
      for (let n = form; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        chain.push({
          tag: n.tagName.toLowerCase(),
          cls: n.className || "",
          background: cs.backgroundColor,
          border: `${cs.borderTopWidth} ${cs.borderTopStyle}`,
          boxShadow: cs.boxShadow,
          radius: cs.borderTopLeftRadius,
          width: Math.round(n.getBoundingClientRect().width),
        });
      }
      const btn = document.querySelector("form button[type='submit']");
      const label = document.querySelector("form label");
      const input = document.querySelector("form input[type='password']");
      const err = document.querySelector("form p");
      return {
        theme: document.documentElement.getAttribute("data-theme"),
        pageBackground: getComputedStyle(document.body).backgroundColor,
        mainBackground: main ? getComputedStyle(main).backgroundColor : null,
        chain,
        button: btn && { text: btn.innerText, fontSize: getComputedStyle(btn).fontSize, disabled: btn.disabled },
        label: label && { text: label.childNodes[0].textContent.trim(), fontSize: getComputedStyle(label).fontSize },
        input: input && { fontSize: getComputedStyle(input).fontSize, border: getComputedStyle(input).borderTopWidth, background: getComputedStyle(input).backgroundColor },
        error: err && { text: err.innerText, role: err.getAttribute("role"), ariaLive: err.getAttribute("aria-live"), fontSize: getComputedStyle(err).fontSize },
        text: document.body.innerText,
      };
    });

  const surface = (m) =>
    m.chain.filter(
      (n) =>
        n.tag !== "form" &&
        n.tag !== "main" &&
        (parseFloat(n.border) > 0 || n.boxShadow !== "none" || (n.background !== "rgba(0, 0, 0, 0)" && n.background !== m.mainBackground)),
    );

  // 1. A newcomer's browser, desktop, the theme it gets by itself.
  const p = await lib.openProfile("desktop");
  await p.page.goto(base, { waitUntil: "domcontentloaded" });
  await p.page.waitForSelector("form button[type='submit']");
  await lib.settle(p.page, 600);
  await lib.snap(p.page, p.record, c.dir, "01-login-as-arrived", "opened the dashboard address in a fresh browser");
  const dark = await measure(p.page);

  // 2. One wrong guess.
  await p.page.getByLabel("Dashboard password").fill("not-the-password");
  const typed = await measure(p.page);
  await p.page.getByRole("button", { name: "Sign in" }).click();
  await p.page.waitForSelector("form p", { timeout: 10000 });
  await lib.snap(p.page, p.record, c.dir, "02-login-wrong-password", "typed a wrong password and pressed Sign in");
  const wrong = await measure(p.page);

  // 3. Sign in, choose the paper theme with the top-bar control, then let the
  //    session end (cookies removed: there is no sign-out control) and come back.
  await p.page.getByLabel("Dashboard password").fill(lib.dashboardPassword(instance));
  await Promise.all([
    p.page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 15000 }),
    p.page.getByRole("button", { name: "Sign in" }).click(),
  ]);
  await J.menuSettled(p.page);
  await lib.settle(p.page, 800);
  const themeNow = await J.setTheme(p.page, "paper").catch(() => null);
  let light = null;
  if (themeNow && themeNow !== "dark") {
    await p.context.clearCookies();
    await p.page.goto(base, { waitUntil: "domcontentloaded" });
    await p.page.waitForSelector("form button[type='submit']");
    await lib.settle(p.page, 600);
    await lib.snap(p.page, p.record, c.dir, "03-login-light-theme", "session ended (cookies removed), came back with the paper theme chosen");
    light = await measure(p.page);
  }
  await p.close();

  // 4. Phone size, as arrived.
  const ph = await lib.openProfile("phone");
  await ph.page.goto(base, { waitUntil: "domcontentloaded" });
  await ph.page.waitForSelector("form button[type='submit']");
  await lib.settle(ph.page, 600);
  await lib.snap(ph.page, ph.record, c.dir, "01-login-as-arrived", "opened the dashboard address in a fresh phone-size browser");
  const phone = await measure(ph.page);
  await ph.close();

  // J-03
  const s = surface(dark);
  const sl = light ? surface(light) : null;
  c.item(
    "J-03",
    s.length === 0 ? "still present" : "fixed",
    s.length === 0
      ? `Sign-in form sits directly on the page: no element between the form and the page has a border, a shadow or a background of its own (dark: page ${dark.mainBackground}${light ? `; ${light.theme}: page ${light.mainBackground}, surfaces ${sl.length}` : "; light theme not reached"}). Words on the page: "${dark.text.replace(/\n+/g, " / ")}"`
      : `A surface now wraps the form: ${JSON.stringify(s[0])}`,
    { dark: { chain: dark.chain, mainBackground: dark.mainBackground }, light: light && { theme: light.theme, chain: light.chain, mainBackground: light.mainBackground }, phoneChain: phone.chain },
  );

  // J-04
  const bpx = parseFloat(typed.button.fontSize);
  const lpx = parseFloat(typed.label.fontSize);
  c.item(
    "J-04",
    bpx >= 14 ? "fixed" : "still present",
    `"${typed.button.text}" is drawn at ${typed.button.fontSize}; the label "${typed.label.text}" above it at ${typed.label.fontSize}; the field at ${typed.input.fontSize}.`,
    { button: typed.button, label: typed.label, input: typed.input, phoneButton: phone.button },
  );

  // J-05
  const e = wrong.error;
  c.item(
    "J-05",
    e && e.role === "alert" ? "fixed" : "still present",
    e
      ? `After a wrong password the page adds "${e.text}" in a paragraph with role="${e.role}" aria-live="${e.ariaLive}" (${e.fontSize}).`
      : "No error paragraph appeared after a wrong password.",
    { error: e },
  );

  c.save({ measurements: { dark, typed, wrong, light, phone } });
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
