#!/usr/bin/env node
// 验收：导出在真 Chrome 里跑一遍——免费可导、文件名规范、CPA 签字栏、SSN 不进导出。
// 用本地静态服务加载 formal.html（api.js 的 API_BASE 为空 → 纯本机模式），不碰线上。
// 跑法：node tools/test_export_e2e.mjs        （TPO_SHOT=1 时另存 1280 / 390 两张截图到临时目录）
// 线上复验：TPO_URL=https://tax.ucplan.org node tools/test_export_e2e.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean).find((p) => fs.existsSync(p));
assert.ok(CHROME, "找不到 Chrome：导出验收必须真跑浏览器");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { ".html": "text/html;charset=utf-8", ".js": "text/javascript;charset=utf-8", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm" };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split("?")[0]);
      const file = path.join(root, url === "/" ? "formal.html" : url);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end("not found"); return;
      }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.waiting = new Map();
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.waiting.has(msg.id)) {
        const { resolve, reject } = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    });
  }
  open() {
    return new Promise((res, rej) => {
      this.ws.addEventListener("open", res);
      this.ws.addEventListener("error", rej);
    });
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function withChrome(fn) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tpo-export-"));
  const proc = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore"] });
  try {
    const portFile = path.join(profile, "DevToolsActivePort");
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(50);
    assert.ok(fs.existsSync(portFile), "Chrome 没起来");
    const port = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      try {
        const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
        target = list.find((t) => t.type === "page");
      } catch {}
      if (!target) await sleep(100);
    }
    assert.ok(target && target.webSocketDebuggerUrl, "拿不到页面调试地址");
    const cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.open();
    try { return await fn(cdp); } finally { cdp.close(); }
  } finally {
    try { proc.kill("SIGKILL"); } catch {}
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}

const evalJs = (cdp, expression) => cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });

const PACKET = {
  changes: {}, changesDir: {}, changesCollapsed: true, mergedV2: true,
  lastYear: [], sheets: [], transcript: null, exports: [], uncertain: [], cpaReview: null,
  orders: [], priorCpa: { name: "", contact: "", note: "" }, payPacks: 1,
  selectedOrderId: null, supportRequests: [], prioritySupport: false,
  checklist: [
    { id: "w2a", form: "W-2", kind: "wages", title: "工资", payer: "Acme Corp 123-45-6789", request: "今年W-2",
      status: "uploaded", reason: "见 987-65-4321 复印件", fileName: "W2_Acme.pdf", isNew: true, transcriptNote: "",
      costs: [], figure: { cat: "工资", cents: 5200000, source: "W-2 Box 1" }, voucherChecked: true, formAmountCents: 5200000 },
    { id: "int1", form: "1099-INT", kind: "interest", title: "利息", payer: "Bank B", request: "今年1099-INT",
      status: "not-started", reason: "还没收到", fileName: "", isNew: false, transcriptNote: "",
      costs: [], figure: null, voucherChecked: false, formAmountCents: null },
  ],
};

const SEED = `(() => {
  localStorage.clear();
  localStorage.setItem("tpo_lang_pick", "zh");
  localStorage.setItem("tpo_export_name", "李军");
  localStorage.setItem("tpo_packet_guest", ${JSON.stringify(JSON.stringify(PACKET))});
  sessionStorage.setItem("tpo_entry", "1");
  return "seeded";
})()`;

const STUB = `(() => {
  window.__dl = []; window.__printTitle = null; window.__blobs = [];
  HTMLAnchorElement.prototype.click = function () { window.__dl.push(this.download); };
  const ocu = URL.createObjectURL;
  URL.createObjectURL = function (b) { window.__blobs.push(b); return "blob:test/" + window.__blobs.length; };
  window.print = function () { window.__printTitle = document.title; };
  return "stubbed";
})()`;

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log("ok   " + name); }
  catch (e) { fail++; console.log("FAIL " + name + "\n     " + e.message); }
}

const SHOT_DIR = process.env.TPO_SHOT ? fs.mkdtempSync(path.join(os.tmpdir(), "tpo-shot-")) : null;

const got = await withChrome(async (cdp) => {
  // TPO_URL 指向线上时不再起本地服务，其余检查完全一致。
  const LIVE = process.env.TPO_URL || "";
  const { srv, port } = LIVE ? { srv: { close() {} }, port: 0 } : await serve();
  const base = LIVE || "http://127.0.0.1:" + port;
  try {
    await cdp.send("Page.enable");
    // ?probe=1 只管住 track.js／formal.html 的 track()；页面里还有一条不经 track 的
    // 事件队列（evPush 写 D1、flowHit 写 abacus 漏斗），线上版未做 probe 判断。
    // 线上复验时从网络层拦掉这两类上报，保证自测不计进到达与漏斗。
    if (LIVE) {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const f = window.fetch;
          window.fetch = function (u) {
            const s = typeof u === "string" ? u : (u && u.url) || "";
            if (s.indexOf("/api/events") >= 0 || s.indexOf("abacus.jasoncameron.dev") >= 0) {
              return Promise.resolve(new Response("{}", { status: 200 }));
            }
            return f.apply(this, arguments);
          };
        })();`,
      });
    }
    await cdp.send("Page.navigate", { url: base + "/formal.html" + (LIVE ? "?probe=1" : "") });
    await sleep(1200);
    // 先在页面同源上下文里种数据，再重载：robots.txt 这类纯文本文档里 localStorage 是禁用的。
    await evalJs(cdp, SEED);
    await cdp.send("Page.reload");
    await sleep(1500);
    await evalJs(cdp, STUB);
    await evalJs(cdp, "navigateToSection('s6')");
    await sleep(200);

    const before = JSON.parse((await evalJs(cdp, `JSON.stringify({
      hasPass: hasPass(), authed: !document.getElementById("authView").classList.contains("hidden"),
      base: exportBaseName(), preview: document.getElementById("exportNamePreview").textContent,
      freeBox: !!document.getElementById("freeExportNotice"), boundary: !!document.getElementById("boundaryNotice"),
      inputVal: document.getElementById("exportName").value
    })`)).result.value);

    await evalJs(cdp, "document.getElementById('btnExportCsv').click()");
    await sleep(120);
    const csvText = (await evalJs(cdp, "window.__blobs[0].text()")).result.value;

    await evalJs(cdp, "document.getElementById('btnExportJson').click()");
    await sleep(120);
    const jsonText = (await evalJs(cdp, "window.__blobs[1].text()")).result.value;

    await evalJs(cdp, "document.getElementById('btnPrint').click()");
    await sleep(120);
    const pdf = JSON.parse((await evalJs(cdp, `JSON.stringify({
      title: window.__printTitle,
      dls: window.__dl,
      area: document.getElementById("printArea").innerText
    })`)).result.value);

    if (SHOT_DIR) {
      await evalJs(cdp, "showPage(1);setOrganizeStep(3,false);navigateToSection('s6')");
      await sleep(600);
      for (const [w, h, name] of [[1280, 900, "wide"], [390, 844, "narrow"]]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
        await evalJs(cdp, "document.getElementById('exportHead').scrollIntoView({block:'start'});'ok'");
        await sleep(500);
        const rect = JSON.parse((await evalJs(cdp, `(()=>{const r=document.getElementById('exportHead').closest('.card').getBoundingClientRect();return JSON.stringify({x:Math.max(0,r.x+scrollX),y:Math.max(0,r.y+scrollY),width:r.width,height:Math.min(r.height,2400)});})()`)).result.value);
        const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } });
        fs.writeFileSync(path.join(SHOT_DIR, name + ".png"), Buffer.from(shot.data, "base64"));
      }
    }
    return { before, csvText, jsonText, pdf };
  } finally {
    srv.close();
  }
});

console.log("# screenshot dir: " + (SHOT_DIR || "(off)"));
console.log(JSON.stringify({ before: got.before, pdfTitle: got.pdf.title, dls: got.pdf.dls }, null, 1));

check("免登录、无季票也能导：hasPass() 为 false", () => {
  assert.equal(got.before.hasPass, false);
  assert.equal(got.before.authed, false, "弹了登录框");
});

check("导出卡顶部有免费声明与产品边界", () => {
  assert.ok(got.before.freeBox, "缺 freeExportNotice");
  assert.ok(got.before.boundary, "缺 boundaryNotice");
});

check("姓名写进文件名：2026_税务整理_李军", () => {
  assert.equal(got.before.inputVal, "李军");
  assert.equal(got.before.base, "2026_税务整理_李军");
  assert.equal(got.before.preview, "2026_税务整理_李军.pdf");
});

check("点 CSV / JSON 各出一个下载名，顺序与内容都对", () => {
  assert.deepEqual(got.pdf.dls, ["2026_税务整理_李军.csv", "2026_税务整理_李军.json"]);
});

check("CSV 下载名 = 2026_税务整理_李军.csv", () => {
  assert.ok(got.pdf.dls.includes("2026_税务整理_李军.csv"), "实际：" + JSON.stringify(got.pdf.dls));
});

check("JSON 下载名 = 2026_税务整理_李军.json", () => {
  assert.ok(got.pdf.dls.includes("2026_税务整理_李军.json"), "实际：" + JSON.stringify(got.pdf.dls));
});

check("PDF 打印标题 = 2026_税务整理_李军（另存为的默认文件名）", () => {
  assert.equal(got.pdf.title, "2026_税务整理_李军");
});

check("CSV 里没有社保号，但有确认数字", () => {
  assert.ok(!/\d{3}-\d{2}-\d{4}/.test(got.csvText), "CSV 里有社保号");
  assert.ok(got.csvText.includes("52,000.00"), "CSV 里丢了确认数字");
});

check("PDF 正文没有社保号，且有 CPA 复核签字栏与边界声明", () => {
  assert.ok(!/\d{3}-\d{2}-\d{4}/.test(got.pdf.area), "PDF 正文里有社保号");
  assert.ok(got.pdf.area.includes("CPA 复核签字"), "缺 CPA 复核签字栏");
  assert.ok(got.pdf.area.includes("只做资料归类：不做报税、不计税、不提供税务建议"), "缺边界声明");
  assert.ok(got.pdf.area.includes("复核人 / 事务所"), "签字栏缺字段");
});

check("JSON 带边界、签字块、导出名；社保号已抹", () => {
  const j = JSON.parse(got.jsonText);
  assert.equal(j.export_file_name, "2026_税务整理_李军.json");
  assert.ok(j.boundary && j.boundary.includes("不做报税"), "缺 boundary");
  assert.ok(j.cpa_review_block && j.cpa_review_block.checks, "缺 cpa_review_block");
  assert.ok(!/\d{3}-\d{2}-\d{4}/.test(got.jsonText), "JSON 里有社保号");
});

check("文件名里不出现姓名以外的用户数据（付款方、社保号）", () => {
  for (const n of got.pdf.dls) assert.ok(!/Acme|\d{3}-\d{2}/.test(n), "文件名混进了清单数据：" + n);
});

check("建议文件名不带社保号数字串（带不带横线都不行）", () => {
  for (const [label, text] of [["CSV", got.csvText], ["JSON", got.jsonText], ["PDF", got.pdf.area]]) {
    assert.ok(!/123-45-6789|123456789|987-65-4321|987654321/.test(text), label + " 里漏了社保号");
  }
});

console.log("\n" + pass + " passed, " + fail + " failed");
if (fail) process.exit(1);
