/**
 * A dependency-free Chrome DevTools Protocol client.
 *
 * Node ships a global WebSocket, so the QA harness can drive a real headless
 * Chrome without puppeteer/playwright in the dependency tree.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].filter(Boolean);

export function findChrome() {
  for (const path of CHROME_CANDIDATES) if (existsSync(path)) return path;
  throw new Error("No Chrome/Chromium found. Set CHROME_PATH.");
}

/** Wait until a URL answers (or a timeout expires). */
export async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export async function launchChrome({ port = 9333, headless = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "emaki-chrome-"));
  const args = [
    headless ? "--headless=new" : "",
    "--disable-gpu",
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--window-size=1280,800",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "about:blank"
  ].filter(Boolean);
  const proc = spawn(findChrome(), args, { stdio: "ignore" });
  await waitForHttp(`http://127.0.0.1:${port}/json/version`, 20000);
  return {
    proc,
    port,
    async close() {
      proc.kill("SIGKILL");
    }
  };
}

export class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
  }

  static async connect(port) {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`);
    const info = await res.json();
    const client = new Cdp(info.webSocketDebuggerUrl);
    await client.open();
    return client;
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (e) => reject(e));
      this.ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
          return;
        }
        for (const listener of this.listeners) listener(msg);
      });
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Open a fresh tab and return a session bound to it. */
  async newPage() {
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, sessionId, targetId);
    await page.enable();
    return page;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

export class Page {
  constructor(cdp, sessionId, targetId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.consoleErrors = [];
    this.networkErrors = [];
    this.cdp.on((msg) => {
      if (msg.sessionId !== this.sessionId) return;
      if (msg.method === "Network.responseReceived") {
        const { status, url } = msg.params.response;
        if (status >= 400) this.networkErrors.push(status + " " + url);
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        this.consoleErrors.push(d.exception?.description ?? d.text ?? "exception");
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        this.consoleErrors.push(
          msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ")
        );
      } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
        this.consoleErrors.push(msg.params.entry.text);
      }
    });
  }

  send(method, params) {
    return this.cdp.send(method, params, this.sessionId);
  }

  async enable() {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Log.enable");
    await this.send("Network.enable");
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    });
  }

  async goto(url, timeoutMs = 20000) {
    await this.send("Page.navigate", { url });
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ready = await this.evaluate("document.readyState").catch(() => null);
      if (ready === "complete") return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("page did not finish loading: " + url);
  }

  /** Evaluate in the page; returns a JSON value. */
  async evaluate(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text + " :: " + expression.slice(0, 120));
    }
    return res.result?.value;
  }

  /** Poll an expression until it is truthy. */
  async waitFor(expression, { timeoutMs = 20000, intervalMs = 120, label } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression)) return true;
      } catch {
        /* page not ready */
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error("timed out waiting for " + (label ?? expression));
  }

  async screenshot() {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  }

  async close() {
    await this.cdp.send("Target.closeTarget", { targetId: this.targetId }).catch(() => {});
  }
}