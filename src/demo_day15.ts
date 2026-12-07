/**
 * Day15：何时规划 + 失败后怎么改策略。默认不调模型。
 *
 *   npm run demo:day15
 *   npm run demo:day15 -- --live "先 grep hello，然后改文件，最后 node 跑一下"
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  chooseMode,
  draftPlan,
  reflectOnFailure,
  renderPlanCard,
  type PlanSetting,
} from "./plan.js";
import { toolError } from "./tools/workspace.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadDotEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
}

loadDotEnv(path.join(root, ".env"));

const samples: Array<{ setting: PlanSetting; text: string }> = [
  { setting: "auto", text: "package.json 里有哪些依赖？" },
  { setting: "auto", text: "读一下 AGENTS.md" },
  {
    setting: "auto",
    text: "把 hello.js 的输出改成 hello mini-cursor，然后用 node 跑一下确认",
  },
  {
    setting: "auto",
    text: "1. 搜索 write_file\n2. 读 sandbox.ts\n3. 总结审批点",
  },
  { setting: "off", text: "先搜索再改文件" },
  { setting: "on", text: "package.json 里有哪些依赖？" },
];

console.log("Day15 · 何时规划（不调模型）\n");
for (const s of samples) {
  const choice = chooseMode(s.text, s.setting);
  const preview = s.text.replace(/\s+/g, " ").slice(0, 42);
  console.log(`  [${s.setting} → ${choice.mode}] ${preview}`);
  console.log(`    ${choice.reason}`);
}

console.log("\nDay15 · 失败后的反思（不调模型）\n");
const denied = toolError("命令不在白名单: rm");
const once = reflectOnFailure({ tool: "run_terminal", result: denied, failStreak: 1 });
const twice = reflectOnFailure({
  tool: "run_terminal",
  result: denied,
  failStreak: 2,
});
console.log(`  第 1 次 → ${once?.action}: ${once?.note}`);
console.log(`  第 2 次 → ${twice?.action}: ${twice?.note}`);

const liveIdx = process.argv.indexOf("--live");
if (liveIdx >= 0) {
  const task =
    process.argv[liveIdx + 1] ||
    "先 grep hello，然后把输出改成 hello mini-cursor，最后用 node 跑一下";
  console.log("\nDay15 · 现场规划（一次无工具 LLM 调用）\n");
  console.log(`  任务: ${task}`);
  const plan = await draftPlan(task);
  console.log(`  ${plan.reason}`);
  console.log(renderPlanCard(plan));
}
