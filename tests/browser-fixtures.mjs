import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { after, before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

// Run browser regressions against the production build at its configured Pages subpath.
let browser;
let server;
export let baseURL;
let serverOutput = "";
const contexts = new Set();

before(async () => {
  const html = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  const entry = html.match(/<script\b[^>]*\bsrc="([^"]*\/assets\/[^"]+)"/);
  assert.ok(entry, "Build the production site before running browser tests");
  const entryPath = new URL(entry[1], "http://localhost").pathname;
  const base = entryPath.slice(0, entryPath.lastIndexOf("/assets/") + 1);
  const port = process.env.TYPOGRAPHY_PORT || "5193";
  baseURL = `http://127.0.0.1:${port}${base}`;
  server = spawn(process.execPath, [
    "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1",
    "--port", port, "--strictPort", "--base", base,
  ], { cwd: new URL("..", import.meta.url), stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [server.stdout, server.stderr]) {
    stream.on("data", (data) => { serverOutput = (serverOutput + data).slice(-6000); });
  }
  let ready = false;
  for (let attempt = 0; attempt < 100 && server.exitCode === null; attempt++) {
    try { ready = (await fetch(baseURL)).ok; } catch { /* preview is starting */ }
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, `Production preview did not start:\n${serverOutput}`);
  browser = await chromium.launch();
}, { timeout: 25_000 });

after(async () => {
  await Promise.all([...contexts].map((context) => context.close()));
  await browser?.close();
  server?.kill("SIGTERM");
});

export async function newPage({ width = 1280, locale = "ja-JP" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    locale,
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  contexts.add(context);
  // Only settings are seeded; locale resolution still uses the browser preference.
  await context.addInitScript(() => {
    localStorage.setItem("word-atlas:settings", JSON.stringify({
      onboarded: true, splash: false, ambience: "off", autoplay: false,
      sfx: false, theme: "dark",
    }));
    localStorage.setItem("word-atlas:guide:atlas-view:v1", "1");
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return { page, errors };
}
