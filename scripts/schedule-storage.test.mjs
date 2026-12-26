// Real browser check: node --test scripts/schedule-storage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

test("schedule art survives quota pressure and reloads", { timeout: 30000 }, async () => {
  const html = readFileSync(new URL("../public/schedule-maker.html", import.meta.url));
  const browser = process.env.CHROME_PATH || [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ].find(existsSync);
  assert.ok(browser, "Set CHROME_PATH to a Chromium browser");
  let report;
  const result = new Promise(resolve => { report = resolve; });
  const server = createServer(async (req, res) => {
    if (req.url === "/result") {
      let body = "";
      for await (const chunk of req) body += chunk;
      res.end("ok");
      report(JSON.parse(body));
    } else {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(req.url.startsWith("/schedule-maker.html")
        ? (req.url.includes("no-idb") ? html.toString().replace('<script type="module">', '<script type="module">Object.defineProperty(window, "indexedDB", { value: undefined });') : html)
        : `<!doctype html><body><script>
        (${async function () {
          const check = (ok, message) => { if (!ok) throw Error(message); };
          const until = async predicate => {
            for (let i = 0; i < 200; i++) {
              if (predicate()) return;
              await new Promise(resolve => setTimeout(resolve, 25));
            }
            throw Error(`Timed out: ${frame.src}; arts=${frame.contentDocument.querySelectorAll("#arts img").length}; status=${frame.contentDocument.querySelector("#save-status")?.textContent}`);
          };
          let frame;
          const open = async (query = "") => {
            frame?.remove();
            frame = document.createElement("iframe");
            frame.src = "/schedule-maker.html" + query;
            document.body.append(frame);
            await until(() => frame.contentDocument.querySelector("#artimg"));
            await until(() => !frame.contentDocument.querySelector("#save-status")?.textContent.startsWith("Saving"));
            return frame.contentDocument;
          };
          try {
            const art = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="16"><rect width="12" height="16" fill="red"/></svg>');
            localStorage.setItem("cipherSchedule", JSON.stringify({ art: 1, customs: [{ d: art, w: 12, h: 16 }], handle: "Legacy art" }));
            let doc = await open();
            check(doc.querySelector("#artimg").getAttribute("href") === art, "Legacy art did not load");
            // Upload an image larger than localStorage's entire quota.
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="32"><!--' + "x".repeat(6 * 1024 * 1024) + '--><rect width="24" height="32" fill="blue"/></svg>';
            const transfer = new DataTransfer();
            transfer.items.add(new File([svg], "large-art.svg", { type: "image/svg+xml" }));
            doc.querySelector("#artfile").files = transfer.files;
            doc.querySelector("#artfile").dispatchEvent(new Event("change"));
            await until(() => doc.querySelectorAll("#arts img").length === 3);
            // Wait for any IndexedDB transaction before leaving the page.
            await new Promise(resolve => setTimeout(resolve, 500));
            doc = await open();
            check(doc.querySelectorAll("#arts img").length === 3, "Custom art disappeared after quota overflow and reload");
            check(doc.querySelector("#artimg").getAttribute("href").length > 6 * 1024 * 1024, "Selected art was lost");
            check(doc.querySelector("#handle").value === "Legacy art", "Schedule fields were lost");
            doc.querySelector("#delart").click();
            await new Promise(resolve => setTimeout(resolve, 500));
            doc = await open();
            check(doc.querySelectorAll("#arts img").length === 2, "Removed art came back after reload");
            // A failed fallback save must report the error and preserve the old copy.
            localStorage.setItem("cipherSchedule", JSON.stringify({ art: 1, customs: [{ d: art, w: 12, h: 16 }] }));
            doc = await open("?no-idb");
            const fallbackUpload = new DataTransfer();
            fallbackUpload.items.add(new File([svg], "large-art.svg", { type: "image/svg+xml" }));
            doc.querySelector("#artfile").files = fallbackUpload.files;
            doc.querySelector("#artfile").dispatchEvent(new Event("change"));
            await until(() => doc.querySelectorAll("#arts img").length === 3);
            check(doc.querySelector("#save-status").textContent.includes("Could not save"), "Storage failure was hidden");
            check(JSON.parse(localStorage.getItem("cipherSchedule")).customs[0].d === art, "Failed save destroyed the previous art");
            await fetch("/result", { method: "POST", body: JSON.stringify({ ok: true }) });
          } catch (error) {
            await fetch("/result", { method: "POST", body: JSON.stringify({ error: error.message }) });
          }
        }})();
      </script>`);
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const profile = mkdtempSync(path.join(tmpdir(), "cm-schedule-test-"));
  const child = spawn(browser, ["--headless", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, `http://127.0.0.1:${server.address().port}`], { stdio: "ignore", windowsHide: true });
  let timer;
  try {
    const outcome = await Promise.race([result, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Browser check timed out")), 25000); })]);
    assert.equal(outcome.error, undefined);
    assert.equal(outcome.ok, true);
  } finally {
    clearTimeout(timer);
    child.kill();
    server.closeAllConnections();
    server.close();
  }
});
