#!/usr/bin/env node
// Check (not raised as a finding; see the simple-premise write-up): the page
// the server sends to a browser in Simple carries the Advanced menu, so every
// full page load paints the long menu before the short one.
//
//   node sp-advanced-menu-painted-first.cjs <instance> <dashboard-url>
//
// Fresh desktop profile in Simple. Fetches one menu page with the browser's
// own cookies, running no scripts, and compares the menu in that HTML with the
// menu the browser settles on.
// Exit 1 while the HTML's menu differs from the settled menu. Exit 0 when the
// server sends the menu the person keeps.
const c = require("./sp-check.cjs");

c.run("sp-advanced-menu-painted-first.cjs", async ({ instance, base }) => {
  const prof = await c.fresh("desktop", instance, base);
  const { page, context } = prof;
  const m = await c.mode(page);
  const simple = await c.menu(page, base);
  const target = simple.find((x) => x.path !== "/") ?? simple[0];
  const r = await context.request.get(`${base}${target.path}`, { headers: { accept: "text/html", referer: `${base}/` }, maxRedirects: 0 });
  const html = await r.text();
  const links = (html.match(/<a[^>]*class="app-nav-link[^"]*"/g) ?? []).length;
  const control = (/<button[^>]*class="nav-mode-toggle"[^>]*>([\s\S]*?)<\/button>/.exec(html) ?? [])[1];
  const banner = html.includes("bridge-offline-dismiss");
  await prof.close();
  const saw = [
    `settled in the browser: "${m.control}", ${m.items} menu links; HTML the server sent for "${target.label}" (status ${r.status()}): ${links} menu links, control "${(control ?? "").replace(/<[^>]+>/g, "").trim()}", "Bridge offline" banner in it: ${banner}`,
  ];
  if (m.control !== "Simple") return { saw, couldNotRun: "the fresh profile did not start in Simple" };
  if (r.status() !== 200) return { saw, couldNotRun: "the page could not be fetched with the browser's cookies" };
  return { saw, present: links !== m.items };
});
