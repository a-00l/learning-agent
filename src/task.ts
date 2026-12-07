/**
 * Day16：长任务状态机（E2）
 *
 * 程序持有任务表；给模型看的仍是由这张表渲染出的 [plan] 文字。
 * 教学规则：本轮工具都成功，且调用过该步 hint，这一步就算完成。
 * 不核对文件内容或命令输出。
 */
import { PLAN_MARKER } from "./plan.js";
import type { PlanStep } from "./plan.js";

export const MAX_STEP_ATTEMPTS = 2;

export type StepStatus = "pending" | "running" | "done" | "failed" | "skipped";
export type TaskStatus = "running" | "done" | "failed" | "cancelled";

export type TaskStep = {
  id: string;
  goal: string;
  hint?: string;
  status: StepStatus;
  attempts: number;
  error: string;
};

export type TaskRun = {
  goal: string;
  status: TaskStatus;
  steps: TaskStep[];
};

export type ToolOutcome = {
  name: string;
  ok: boolean;
  error: string;
  fatal: boolean;
};

const FATAL_RE = /路径越界|用户拒绝了操作/;

export function taskFromPlan(goal: string, steps: PlanStep[]): TaskRun {
  const task: TaskRun = {
    goal,
    status: steps.length ? "running" : "done",
    steps: steps.map((s) => ({
      id: s.id,
      goal: s.goal,
      hint: s.hint,
      status: "pending",
      attempts: 0,
      error: "",
    })),
  };
  const first = task.steps[0];
  if (first) first.status = "running";
  return task;
}

export function outcomeFromToolResult(name: string, result: string): ToolOutcome {
  let ok = false;
  let error = "";
  try {
    const data = JSON.parse(result) as { ok?: unknown; error?: unknown };
    ok = data.ok !== false;
    error = typeof data.error === "string" ? data.error : "";
  } catch {
    error = "结果不是 JSON";
  }
  return {
    name,
    ok,
    error,
    fatal: !ok && FATAL_RE.test(error),
  };
}

export function renderTaskCard(task: TaskRun): string {
  const lines = task.steps.map((s) => {
    const hint = s.hint ? `（倾向 ${s.hint}）` : "";
    const err = s.error ? ` 原因：${s.error}` : "";
    return `${s.id}. [${s.status}] ${s.goal}${hint}${err}`;
  });
  return [
    `${PLAN_MARKER} 只做 [running] 的一步，[done] 不要重做。工具成功才会勾掉这一步。`,
    ...lines,
  ].join("\n");
}

export function taskProgressLine(task: TaskRun): string {
  const total = task.steps.length;
  const done = task.steps.filter((s) => s.status === "done").length;
  const cur = task.steps.find((s) => s.status === "running");
  const head = cur
    ? `${done + 1}/${total} running ${cur.goal}`
    : `${done}/${total} ${task.status}`;
  const body = task.steps.map((s) => `${s.id}:${s.status}`).join(" ");
  return `${head} | ${body}`;
}

export function continueNudge(task: TaskRun): string {
  const cur = task.steps.find((s) => s.status === "running");
  if (!cur) return "[task] 步骤尚未全部完成，请继续。";
  const hint = cur.hint ? `请调用 ${cur.hint}。` : "请调用工具完成这一步。";
  return `[task] 步骤 ${cur.id} 仍是 running：${cur.goal}。${hint}不要在这一步未完成时结束。`;
}

function cloneTask(task: TaskRun): TaskRun {
  return {
    goal: task.goal,
    status: task.status,
    steps: task.steps.map((s) => ({ ...s })),
  };
}

/** 根据本轮工具结果推进当前步骤。致命错误或重试耗尽则整单失败。 */
export function applyRound(
  task: TaskRun,
  outcomes: ToolOutcome[],
): { task: TaskRun; note: string } {
  const next = cloneTask(task);
  const step = next.steps.find((s) => s.status === "running");
  if (!step || next.status !== "running") {
    return { task: next, note: "无进行中的步骤" };
  }
  if (!outcomes.length) {
    return { task: next, note: `步骤 ${step.id} 本轮没有工具调用` };
  }

  const fatal = outcomes.find((o) => o.fatal);
  if (fatal) {
    step.attempts += 1;
    step.error = fatal.error || `${fatal.name} 致命失败`;
    step.status = "failed";
    next.status = "failed";
    return { task: next, note: `步骤 ${step.id} 致命失败：${step.error}` };
  }

  const bad = outcomes.find((o) => !o.ok);
  if (bad) {
    step.attempts += 1;
    step.error = bad.error || `${bad.name} 失败`;
    if (step.attempts >= MAX_STEP_ATTEMPTS) {
      step.status = "failed";
      next.status = "failed";
      return {
        task: next,
        note: `步骤 ${step.id} 重试耗尽（${step.attempts}/${MAX_STEP_ATTEMPTS}）：${step.error}`,
      };
    }
    return {
      task: next,
      note: `步骤 ${step.id} 可重试 ${step.attempts}/${MAX_STEP_ATTEMPTS}：${step.error}`,
    };
  }

  const matched = step.hint
    ? outcomes.some((o) => o.ok && o.name === step.hint)
    : outcomes.some((o) => o.ok);
  if (!matched) {
    return {
      task: next,
      note: `步骤 ${step.id} 未完成：本轮没有成功调用 ${step.hint}`,
    };
  }

  step.status = "done";
  step.error = "";
  const upcoming = next.steps.find((s) => s.status === "pending");
  if (upcoming) {
    upcoming.status = "running";
    return {
      task: next,
      note: `步骤 ${step.id} 完成，下一步 ${upcoming.id} ${upcoming.goal}`,
    };
  }
  next.status = "done";
  return { task: next, note: "全部步骤完成" };
}

export function cancelTask(task: TaskRun): TaskRun {
  const next = cloneTask(task);
  next.status = "cancelled";
  return next;
}

export function failTask(task: TaskRun, error: string): TaskRun {
  const next = cloneTask(task);
  next.status = "failed";
  const step = next.steps.find((s) => s.status === "running");
  if (step) {
    step.status = "failed";
    step.error = error;
  }
  return next;
}
