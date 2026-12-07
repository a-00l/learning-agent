/**
 * Day16：任务表状态推进。不调模型。
 *
 *   npm run demo:day16
 */
import { taskFromPlan, applyRound, outcomeFromToolResult, renderTaskCard, taskProgressLine } from "./task.js";
import { toolError, toolJson } from "./tools/workspace.js";

const task0 = taskFromPlan("改 hello.js，然后用 node 跑一下", [
  { id: "1", goal: "读 hello.js", hint: "read_file" },
  { id: "2", goal: "改输出", hint: "write_file" },
  { id: "3", goal: "用 node 确认", hint: "run_terminal" },
]);

function show(title: string, task: typeof task0, note?: string) {
  console.log(`\n${title}`);
  if (note) console.log(`  ${note}`);
  console.log(`  ${taskProgressLine(task)}`);
}

let task = task0;
show("开场", task);

let effect = applyRound(task, [
  outcomeFromToolResult("read_file", toolJson({ ok: true, content: "console.log('hi')" })),
]);
task = effect.task;
show("第 1 步读成功", task, effect.note);

effect = applyRound(task, [
  outcomeFromToolResult("read_file", toolJson({ ok: true, content: "still old" })),
]);
task = effect.task;
show("第 2 步却又去读文件", task, effect.note);

effect = applyRound(task, [
  outcomeFromToolResult("write_file", toolError("用户拒绝了操作: 写入 hello.js")),
]);
task = effect.task;
show("第 2 步被用户拒绝", task, effect.note);

const retry = taskFromPlan("跑一下", [
  { id: "1", goal: "用 node 确认", hint: "run_terminal" },
]);
let again = applyRound(retry, [
  outcomeFromToolResult("run_terminal", toolError("命令不在白名单: rm")),
]);
show("命令失败第 1 次", again.task, again.note);
again = applyRound(again.task, [
  outcomeFromToolResult("run_terminal", toolError("命令超时（15s）")),
]);
show("命令失败第 2 次", again.task, again.note);

console.log("\n渲染给模型的步骤卡：\n");
console.log(renderTaskCard(task));
