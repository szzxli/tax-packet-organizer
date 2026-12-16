#!/usr/bin/env node
// 闸门：tools/ 里任何支持 --live 的浏览器脚本，每次导航都必须带 probe=1。
// 背景：2026-12-15 两次上线后跑线验，无 probe 的载入把新身份和 open 写进了线上 events，
// 竞品分析当天的「真 0」被算成 5 条 direct。--live 只许看不许记。
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tools = path.join(root, "tools");
const files = fs.readdirSync(tools).filter((f) => /^test_.*\.mjs$/.test(f) && f !== "test_live_probe.mjs");

let checked = 0;
for (const f of files) {
  const src = fs.readFileSync(path.join(tools, f), "utf8");
  if (!src.includes("--live") || !src.includes("Page.navigate")) continue;
  checked++;
  assert.ok(/function liveUrl\(/.test(src), f + " 用了 --live 却没有统一的 probe 闸门 liveUrl()");
  const lines = src.split("\n");
  lines.forEach((ln, i) => {
    if (!ln.includes("Page.navigate")) return;
    // 允许把 URL 存进变量后再导航：该变量赋值行必须带 probe=1
    if (ln.includes("LIVE")) {
      assert.ok(ln.includes("probe=1"), f + ":" + (i + 1) + " --live 导航没有 probe=1");
      assert.ok(ln.includes("liveUrl("), f + ":" + (i + 1) + " --live 导航绕过了 liveUrl()");
    } else {
      const varName = (ln.match(/\{\s*url:\s*([A-Za-z_$][\w$]*)\s*\}/) || [])[1];
      assert.ok(ln.includes("liveUrl("), f + ":" + (i + 1) + " 导航绕过了 liveUrl()");
      if (varName) {
        const assign = lines.filter((l) => l.includes("const " + varName + " =") || l.includes("let " + varName + " ="));
        assert.ok(assign.some((l) => l.includes("probe=1")), f + ":" + (i + 1) + " 变量 " + varName + " 的 LIVE 分支没有 probe=1");
      }
    }
  });
  // liveUrl 运行时行为：无 probe 的线上地址必须抛错，带 probe=1 放行
  const fnSrc = src.match(/function liveUrl\(u\) \{[\s\S]*?\n\}/);
  assert.ok(fnSrc, f + " 解析不到 liveUrl");
  const ctx = { LIVE: "https://tax.ucplan.org/formal.html" };
  vm.runInNewContext(fnSrc[0] + ";this.liveUrl=liveUrl;", ctx);
  assert.throws(() => ctx.liveUrl("https://tax.ucplan.org/formal.html?lang=zh"), /probe=1/, f + " 的 liveUrl 没拦住无 probe 的线上导航");
  assert.equal(ctx.liveUrl("https://tax.ucplan.org/formal.html?lang=zh&probe=1"), "https://tax.ucplan.org/formal.html?lang=zh&probe=1");
}
assert.ok(checked >= 2, "至少应覆盖 test_demo / test_i18n_visible，实际 " + checked);
console.log("live_nav_probe: " + checked + " 个 --live 脚本全部带 probe=1 闸门");
