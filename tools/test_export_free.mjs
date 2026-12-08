#!/usr/bin/env node
// 验收：导出免费无墙、文件名规范、CPA 签字栏、导出不含 SSN。
// 直接抽 formal.html 里的真实代码执行，测的就是上线那份代码。
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "formal.html"), "utf8");

function slice(startMark, endMark) {
  const a0 = html.indexOf(startMark);
  const b = html.indexOf(endMark, a0 + startMark.length);
  assert.ok(a0 >= 0 && b > a0, `抽不到 ${startMark} … ${endMark}`);
  return html.slice(a0, b);
}

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log("ok   " + name);
  } catch (e) {
    fail++;
    console.log("FAIL " + name + "\n     " + e.message);
  }
}

const nameBlock = slice("// EXPORT_NAME_START", "// EXPORT_NAME_END");
const scrubBlock = slice("// EXPORT_SCRUB_START", "// EXPORT_SCRUB_END");

function sandbox(lang, stored) {
  const store = Object.assign({}, stored || {});
  const sb = {
    LANG: lang,
    OUTLOOK_TAX_YEAR: 2026,
    semTaxYear: () => 2026,
    tr: (zh, en, es) => (lang === "en" ? en : lang === "es" ? es : zh),
    esc: (s) => String(s == null ? "" : s),
    $: () => null,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
      removeItem: (k) => {
        delete store[k];
      },
    },
    EXPORT_SSN_RE: undefined,
  };
  vm.createContext(sb);
  vm.runInContext(scrubBlock, sb);
  vm.runInContext(nameBlock, sb);
  sb.__store = store;
  return sb;
}

// ---------- 文件名 ----------
check("zh：2026 + 税务整理 + 姓名 → 2026_税务整理_李军.pdf", () => {
  const sb = sandbox("zh", { tpo_export_name: "李军" });
  assert.equal(sb.exportFileName("pdf"), "2026_税务整理_李军.pdf");
});

check("en / es：文档段跟着语言走，姓名原样保留", () => {
  assert.equal(sandbox("en", { tpo_export_name: "Jun Li" }).exportFileName("csv"), "2026_Tax-Packet_Jun-Li.csv");
  assert.equal(sandbox("es", { tpo_export_name: "Jun Li" }).exportFileName("json"), "2026_Paquete-Fiscal_Jun-Li.json");
});

check("姓名留空 → 2026_税务整理.pdf，不留多余下划线", () => {
  const sb = sandbox("zh", {});
  assert.equal(sb.exportFileName("pdf"), "2026_税务整理.pdf");
});

check("姓名里的路径符号与空格被清掉，落不到别的目录", () => {
  const sb = sandbox("zh", { tpo_export_name: "../../etc:pass wd*?" });
  const n = sb.exportFileName("pdf");
  assert.ok(!/[\\/:*?"<>|]/.test(n), "文件名还有路径符号：" + n);
  assert.ok(!n.includes(".."), "文件名还有 ..：" + n);
  assert.ok(/^2026_税务整理_.+\.pdf$/.test(n), "结构不对：" + n);
});

check("姓名超长截到 24 字符，文件名不会顶到系统上限", () => {
  const sb = sandbox("zh", { tpo_export_name: "A".repeat(80) });
  const base = sb.exportBaseName();
  assert.ok(base.split("_").pop().length <= 24, "姓名段太长：" + base);
});

check("三种格式取同一个基名", () => {
  const sb = sandbox("zh", { tpo_export_name: "李军" });
  const base = sb.exportBaseName();
  for (const ext of ["pdf", "csv", "json"]) assert.equal(sb.exportFileName(ext), base + "." + ext);
});

// ---------- SSN ----------
check("导出文本里的社保号被抹掉（带横线 / 空格）", () => {
  const sb = sandbox("zh");
  assert.equal(sb.exScrub("W2 123-45-6789.pdf"), "W2 ***-**-****.pdf");
  assert.equal(sb.exScrub("SSN 123 45 6789"), "SSN ***-**-****");
});

check("金额、日期、付款方不会被误抹", () => {
  const sb = sandbox("zh");
  for (const s of ["$12,345.67", "2026-12-08", "Employer A", "123-4567", "123456789"]) {
    assert.equal(sb.exScrub(s), s, "误伤：" + s);
  }
});

check("浅层对象与数组里的字符串一起抹（JSON 导出用）", () => {
  const sb = sandbox("zh", { tpo_export_name: "李军" });
  const out = sb.exScrubDeep({ a: ["123-45-6789"], b: { c: "ok" }, n: 3 });
  assert.equal(out.a[0], "***-**-****");
  assert.equal(out.b.c, "ok");
  assert.equal(out.n, 3);
});

check("姓名只存本机键，不写进 packet", () => {
  const sb = sandbox("zh", {});
  sb.setExportLocalName("李军");
  assert.equal(sb.__store.tpo_export_name, "李军");
  assert.ok(!/packet\.[A-Za-z]*[Nn]ame\s*=\s*exportLocalName/.test(html), "姓名被写进 packet 了");
});

// ---------- 免费无墙（静态接线） ----------
const CUT = (start) => slice(start, "\n$(");
const printFn = CUT('$("btnPrint").onclick=function(){');
const csvFn = CUT('$("btnExportCsv").onclick=function(){');
const jsonFn = CUT('$("btnExportJson").onclick=function(){');

check("三个导出入口里都没有 hasPass / isGuest / showAuth 门禁", () => {
  for (const [name, body] of [["btnPrint", printFn], ["btnExportCsv", csvFn], ["btnExportJson", jsonFn]]) {
    assert.ok(!/hasPass\(\)/.test(body), name + " 里还有 hasPass()");
    assert.ok(!/showAuth\(\)/.test(body), name + " 里还有 showAuth()");
    assert.ok(!/goSub\(\)/.test(body), name + " 里还有 goSub()");
    assert.ok(!/订阅|季票/.test(body.replace(/季票功能/g, "")), name + " 文案里提了订阅");
  }
});

check("免费声明在导出卡显著位置，且在交付前总核对之前", () => {
  const card = html.indexOf('<h2>导出：一份能交出去的清单</h2>');
  const head = html.indexOf('<div id="exportHead"></div>');
  const check = html.indexOf('id="checkPanel"');
  assert.ok(card > 0 && head > card, "导出卡里没有 exportHead");
  assert.match(html, /id='freeExportNotice'/, "渲染代码里没有免费声明块");
  assert.match(html, /id='boundaryNotice'/, "渲染代码里没有产品边界块");
  assert.ok(head < check, "免费声明必须在交付前总核对之前");
});

check("三个导出按钮排在交付前总核对之前（导出不被付费功能夹在中间）", () => {
  const btn = html.indexOf('id="btnPrint"');
  const panel = html.indexOf('id="checkPanel"');
  assert.ok(btn > 0 && panel > btn, "先看到的是付费功能，不是导出按钮");
});

check("导出卡里写明不做报税 / 不计税 / 不给税务建议 / 须 CPA 核实", () => {
  for (const s of ["不做报税", "不计税", "不提供税务建议", "须由 CPA 核实"]) {
    assert.ok(html.includes(s), "缺边界文案：" + s);
  }
});

// ---------- 文件名接到三个导出 ----------
check("CSV / JSON 下载用规范名，PDF 用规范名设 document.title", () => {
  assert.match(csvFn, /a\.download=exportFileName\("csv"\)/);
  assert.match(jsonFn, /a\.download=exportFileName\("json"\)/);
  assert.match(printFn, /var printTitle=exportBaseName\(\)/);
  assert.match(printFn, /document\.title=printTitle/);
});

check("JSON 带边界与 CPA 复核签字块，导出名也在里面", () => {
  assert.match(jsonFn, /export_file_name:exportFileName\("json"\)/);
  assert.match(jsonFn, /boundary:tr\(/);
  assert.match(jsonFn, /cpa_review_block:\{/);
  for (const k of ["figures_match_receipts", "figures_match_forms", "missing_items_known"]) {
    assert.ok(jsonFn.includes(k), "签字块缺勾选项：" + k);
  }
});

check("打印前对整块正文做一次 SSN 清扫", () => {
  assert.match(printFn, /createTreeWalker\(\$\("printArea"\)/);
  assert.match(printFn, /_n\.nodeValue=exScrub\(_n\.nodeValue\)/);
});

check("PDF 封面与末尾都有 CPA 复核签字栏", () => {
  const cover = slice("function coverHtml(){", "function printSignBlockHtml(){");
  assert.match(cover, /CPA 复核签字/);
  assert.match(cover, /复核人 \/ 事务所/);
  assert.match(cover, /签字：/);
  assert.match(printFn, /\+printSignBlockHtml\(\)/, "明细末尾没挂签字块");
  assert.match(html, /function printSignBlockHtml\(\)\{/);
});

check("边界提醒同时出现在 PDF 封面", () => {
  const cover = slice("function coverHtml(){", "function printSignBlockHtml(){");
  assert.match(cover, /cover-boundary/);
  assert.match(cover, /只做资料归类：不做报税、不计税、不提供税务建议/);
});

check("打印标题在 afterprint 后才还原（保存 PDF 的文件名不被提前改掉）", () => {
  assert.match(printFn, /window\.addEventListener\("afterprint",restoreTitle\)/);
  assert.ok(!/setTimeout\(function\(\)\{document\.title=oldTitle;\},0\)/.test(printFn), "还在用 0ms 还原，文件名会抢不回");
});

check("renderAll 挂了 renderExportName（换语言后文件名跟着换）", () => {
  const line = html.match(/function renderAll\(\)\{var fns=\[[^\]]+\]/)[0];
  assert.ok(line.includes("renderExportName"), "renderAll 没挂 renderExportName");
});

console.log("\n" + pass + " passed, " + fail + " failed");
if (fail) process.exit(1);
