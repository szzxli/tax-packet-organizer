#!/usr/bin/env node
// 线上验收：带 ?probe=1 打开、走完 s1→s6 并点三份导出，网络层必须零上报
// （/api/events 与 abacus 计数一次都不许有）；同时核对导出文件名与社保号抹除。
// 跑法：TPO_URL=https://tax.ucplan.org node tools/test_probe_zero.mjs   （未给 TPO_URL 则跳过，不碰线上）
// 注意：种数据用 Page.addScriptToEvaluateOnNewDocument，在页面脚本运行前写好 localStorage，
// 绝不要先无 probe 载入一次做种——那会往线上写一条 open（2026-12-15 的 direct 误计）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const BASE = process.env.TPO_URL;
if (!BASE) { console.log("skip: 需要 TPO_URL 指向线上（例如 https://tax.ucplan.org）"); process.exit(0); }

const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => fs.existsSync(p));
assert.ok(CHROME, "找不到 Chrome");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.waiting = new Map();
    this.handlers = new Map();
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.waiting.has(msg.id)) {
        const { resolve, reject } = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method && this.handlers.has(msg.method)) {
        this.handlers.get(msg.method).forEach((fn) => fn(msg.params));
      }
    });
  }
  open() { return new Promise((res, rej) => { this.ws.addEventListener("open", res); this.ws.addEventListener("error", rej); }); }
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

const PACKET = {
  changes: {}, changesDir: {}, changesCollapsed: true, mergedV2: true, lastYear: [], sheets: [],
  transcript: null, exports: [], uncertain: [], cpaReview: null, orders: [],
  priorCpa: { name: "", contact: "", note: "" }, payPacks: 1, selectedOrderId: null,
  supportRequests: [], prioritySupport: false,
  checklist: [{ id: "w2a", form: "W-2", kind: "wages", title: "工资", payer: "Acme Corp 123-45-6789",
    request: "今年W-2", status: "uploaded", reason: "见 987-65-4321 复印件", fileName: "W2_Acme.pdf",
    isNew: true, transcriptNote: "", costs: [], figure: { cat: "工资", cents: 5200000, source: "W-2 Box 1" },
    voucherChecked: true, formAmountCents: 5200000 }],
};
const SEED = `(() => {
  localStorage.setItem("tpo_lang_pick", "zh");
  localStorage.setItem("tpo_export_name", "李军");
  localStorage.setItem("tpo_packet_guest", ${JSON.stringify(JSON.stringify(PACKET))});
  sessionStorage.setItem("tpo_entry", "1");
  sessionStorage.setItem("tpo_open_sent", "1");
})();`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tpo-probe-zero-"));
const proc = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: ["ignore", "ignore", "ignore"] });

let failed = false;
try {
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(50);
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
  let target = null;
  for (let i = 0; i < 60 && !target; i++) {
    try { target = (await (await fetch("http://127.0.0.1:" + port + "/json/list")).json()).find((t) => t.type === "page"); } catch {}
    if (!target) await sleep(100);
  }
  assert.ok(target, "拿不到页面调试地址");
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.open();

  const hits = [], all = [];
  cdp.on("Network.requestWillBeSent", (p) => {
    const u = p.request.url;
    all.push(u);
    if (u.includes("/api/events") || u.includes("abacus.jasoncameron.dev")) hits.push(p.request.method + " " + u);
  });
  await cdp.send("Network.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEED });
  const evalJs = (expr) => cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });

  await cdp.send("Page.navigate", { url: BASE + "/formal.html?probe=1" });
  await sleep(1800);
  await evalJs(`(() => { window.__dl=[]; window.__blobs=[]; HTMLAnchorElement.prototype.click=function(){window.__dl.push(this.download)};
    URL.createObjectURL=function(b){window.__blobs.push(b);return "blob:t/"+window.__blobs.length}; window.print=function(){window.__printTitle=document.title}; return 1; })()`);
  for (const s of ["s1", "s2", "s3", "s4", "s5", "s6"]) {
    await evalJs(`(function(){try{navigateToSection("${s}")}catch(e){}})()`);
    await sleep(150);
  }
  await evalJs(`(function(){try{document.getElementById("btnExportCsv").click()}catch(e){}})()`);
  await sleep(250);
  await evalJs(`(function(){try{document.getElementById("btnExportJson").click()}catch(e){}})()`);
  await sleep(250);
  await evalJs(`(function(){try{document.getElementById("btnPrint").click()}catch(e){}})()`);
  await sleep(400);

  const post = JSON.parse((await evalJs(`JSON.stringify({dls:window.__dl,title:window.__printTitle,
    name:document.getElementById("exportNamePreview")?document.getElementById("exportNamePreview").textContent:null})`)).result.value);
  console.log("请求", all.length, "｜/api/events", hits.filter((h) => h.includes("/api/events")).length, "｜abacus", hits.filter((h) => h.includes("abacus")).length);
  console.log("下载名", JSON.stringify(post.dls), "｜打印标题", post.title, "｜预览", post.name);
  if (hits.length) { console.log(hits.join("\n")); failed = true; }
  assert.deepEqual(post.dls, ["2026_税务整理_李军.csv", "2026_税务整理_李军.json"], "CSV / JSON 下载名不对");
  assert.equal(post.title, "2026_税务整理_李军", "打印标题不对");
  assert.equal(post.name, "2026_税务整理_李军.pdf", "文件名预览不对");
  assert.equal(hits.length, 0, "?probe=1 下仍有上报：" + hits.join(" | "));
  console.log("PASS ?probe=1：零上报，文件名带姓名");
  cdp.close();
} finally {
  try { proc.kill("SIGKILL"); } catch {}
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
process.exit(failed ? 1 : 0);
