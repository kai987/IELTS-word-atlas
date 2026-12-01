import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { baseURL, newPage } from "./browser-fixtures.mjs";

const atlas = JSON.parse(await readFile(new URL("../public/atlas/index.json", import.meta.url), "utf8"));
const [first, second] = atlas.words.map(([id]) => id);
const progressKey = "word-atlas:v2:" + atlas.id;

async function seedProgress(page, fields) {
  const progress = {
    version: 2, datasetId: atlas.id, cards: {}, bookmarks: [], days: {},
    mistakes: [], typing: [], session: null, ...fields,
  };
  await page.addInitScript(({ key, data }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(data));
  }, { key: progressKey, data: progress });
}

async function readProgress(page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), progressKey);
}

test("a rejected backup preserves existing progress on reload, and an exported backup restores it", async () => {
  const { page, errors } = await newPage();
  await seedProgress(page, {
    bookmarks: [first],
    typing: [{ at: 1, mode: "sentence", items: 10, wpm: 405, accuracy: 99 }],
  });
  await page.goto(baseURL + "#/me");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "バックアップをエクスポート" }).click();
  const backup = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
  const progress = await readProgress(page);
  assert.equal(backup.progress.typing[0].wpm, 405);
  const upload = (data) => page.locator('input[type="file"]').setInputFiles({
    name: "backup.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
  });
  await upload({ ...backup, progress: { datasetId: atlas.id } });
  await page.getByText(/完全なバックアップファイルを選んでください/).waitFor();
  await page.reload();
  await page.locator(".page.me").waitFor();
  assert.deepEqual(await readProgress(page), progress);
  // An intentionally empty collection is valid. Restore the original and verify both writes.
  await upload({ ...backup, progress: { ...backup.progress, bookmarks: [] } });
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).bookmarks.length === 0, progressKey);
  await upload(backup);
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).bookmarks.length === 1, progressKey);
  assert.deepEqual(await readProgress(page), progress);
  assert.deepEqual(errors, []);
});

for (const [locale, index, entryFiles] of [
  ["ja-JP", 0, "**/atlas/ja/entries/*.json"], ["zh-CN", 1, "**/atlas/entries/*.json"],
]) {
  test(locale + " learning card waits for its entry and retries the same step", async () => {
    const { page, errors } = await newPage({ locale });
    const session = {
      id: "sample", started: Date.now(), index, steps: [
        { id: first, kind: "intro" }, { id: first, kind: "meaning", options: [first, second] },
      ], graded: {}, newIds: [first], reviewIds: [],
    };
    await seedProgress(page, { session });
    await page.route(entryFiles, route => route.fulfill({ status: 503, body: "" }));
    await page.goto(baseURL + "#/learn");
    await page.locator(".learn-stage [role=alert]").waitFor();
    async function tryShortcuts() {
      for (const key of ["1", "Enter", "Space"]) await page.keyboard.press(key);
      assert.equal(await page.locator(".learn-count").textContent(), (index + 1) + "/2");
      assert.deepEqual((await readProgress(page)).session, session);
    }
    await tryShortcuts();
    await page.unroute(entryFiles);
    let release;
    const waiting = new Promise(resolve => { release = resolve; });
    await page.route(entryFiles, async route => {
      await waiting;
      await route.continue();
    });
    try {
      await page.locator(".learn-stage button").click();
      await page.locator(".learn-stage [role=status]").waitFor();
      await tryShortcuts();
    } finally {
      release();
    }
    if (index === 0) {
      await page.locator(".intro .btn-primary").click();
      await page.locator(".quiz").waitFor();
    }
    await page.locator(".quiz .option").first().click();
    await page.locator(".quiz.is-right").waitFor();
    assert.deepEqual(errors, []);
  });
}

test("IME confirmation and candidate keys leave the search open until ordinary Enter", async () => {
  const { page, errors } = await newPage();
  await page.goto(baseURL + "#/atlas");
  await page.locator(".search-pill").click();
  const input = page.locator(".palette-input input");
  await input.fill("環境");
  const selected = page.locator(".palette-list [aria-selected=true]");
  const firstId = await selected.getAttribute("id");
  for (const key of ["ArrowDown", "ArrowUp", "Escape", "Enter"]) {
    await input.dispatchEvent("keydown", { key, bubbles: true, isComposing: true });
    assert.equal(await selected.getAttribute("id"), firstId);
  }
  await input.dispatchEvent("keydown", { key: "Enter", bubbles: true, keyCode: 229 });
  assert.equal(await selected.getAttribute("id"), firstId);
  await input.press("ArrowDown");
  const nextId = await selected.getAttribute("id");
  assert.notEqual(nextId, firstId);
  await input.press("Enter");
  await page.locator(".sheet .entry").waitFor();
  assert.equal(new URLSearchParams(page.url().split("?")[1]).get("w"), nextId.slice(4));
  assert.deepEqual(errors, []);
});

test("practice can draw the last of 400 path words and the last of 100 bookmarks", async () => {
  const { page, errors } = await newPage();
  await seedProgress(page, { bookmarks: atlas.words.slice(0, 100).map(([id]) => id) });
  await page.goto(baseURL + "#/practice");
  // These fixed seeds place the final eligible word first in each shuffled round.
  for (const [source, seed, last] of [
    ["学習ルート", "2026-11-01T00:00:00.664Z", 399],
    ["お気に入り", "2026-11-01T00:00:00.543Z", 99],
  ]) {
    await page.clock.setFixedTime(new Date(seed));
    await page.getByRole("button", { name: source, exact: true }).click();
    await page.getByRole("button", { name: "練習を始める" }).click();
    assert.equal(await page.locator(".typing-text").textContent(), atlas.words[last][1]);
    assert.match(await page.locator(".typing-help").innerText(), /1\/10問目/);
    await page.getByRole("button", { name: "終了", exact: true }).click();
  }
  assert.deepEqual(errors, []);
});
