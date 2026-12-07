/**
 * Day15：规划模式（E1）
 *
 * - ReAct：现有 loop 边做边想
 * - Plan-and-Execute：先出步骤卡，再交给 loop 执行
 * - 反思：同一工具连续失败后换策略
 * - 何时规划：短问句直接干，多步任务先规划
 */
import { chat } from "./llm.js";
import type { Message } from "./types.js";

export const PLAN_MARKER = "[plan]";
export const REFLECT_MARKER = "[reflect]";

export type PlanMode = "react" | "plan";
export type PlanSetting = "off" | "on" | "auto";

export type PlanStep = {
  id: string;
  goal: string;
  hint?: string;
};

export type TaskPlan = {
  mode: "plan";
  reason: string;
  steps: PlanStep[];
};

export type ModeChoice = {
  mode: PlanMode;
  reason: string;
};

export type ReflectAction = "retry" | "switch";

export type ReflectDecision = {
  action: ReflectAction;
  note: string;
};

const PLAN_SYSTEM = [
  "你是任务规划器，不调用工具，不执行。",
  "把用户任务拆成 2～6 个可执行步骤，只输出 JSON：",
  '{"steps":[{"id":"1","goal":"这一步要达成什么","hint":"read_file|grep|write_file|run_terminal|ask_user"}]}',
  "hint 可省略。不要 markdown 解说。",
].join("\n");

export function planSetting(raw = process.env.PLAN): PlanSetting {
  const v = (raw ?? "0").trim().toLowerCase();
  if (v === "1" || v === "on" || v === "true" || v === "yes" || v === "plan") {
    return "on";
  }
  if (v === "auto") return "auto";
  return "off";
}

/** E1.4：按开关和任务形状选择 ReAct 或先规划 */
export function chooseMode(userText: string, setting: PlanSetting): ModeChoice {
  if (setting === "off") {
    return { mode: "react", reason: "PLAN 关闭，沿用边做边想" };
  }
  if (setting === "on") {
    return { mode: "plan", reason: "PLAN 打开，先出步骤再执行" };
  }

  const text = userText.trim();
  const links =
    text.match(/然后|接着|之后|并且|同时|以及|最后|第一步|第二步/g) ?? [];
  const numbered = text.match(/(?:^|\n)\s*\d+[\.、]/g) ?? [];
  if (links.length >= 1 || numbered.length >= 2) {
    return {
      mode: "plan",
      reason: `多步信号：连接词 ${links.length} 个，编号 ${numbered.length} 条`,
    };
  }
  return { mode: "react", reason: "单步或问句，边做边想" };
}

export function parsePlanSteps(text: string): PlanStep[] {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = (fenced?.[1] ?? text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const data = JSON.parse(raw.slice(start, end + 1)) as { steps?: unknown };
    if (!Array.isArray(data.steps)) return [];
    const steps: PlanStep[] = [];
    for (const item of data.steps) {
      if (!item || typeof item !== "object") continue;
      const goal = String((item as { goal?: unknown }).goal ?? "").trim();
      if (!goal) continue;
      const id = String((item as { id?: unknown }).id ?? steps.length + 1);
      const hint = String((item as { hint?: unknown }).hint ?? "").trim();
      steps.push(hint ? { id, goal, hint } : { id, goal });
    }
    return steps.slice(0, 8);
  } catch {
    return [];
  }
}

export async function draftPlan(userText: string): Promise<TaskPlan> {
  const turn = await chat(
    [
      { role: "system", content: PLAN_SYSTEM },
      { role: "user", content: userText },
    ],
    [],
  );
  const steps = parsePlanSteps(turn.content ?? "");
  if (!steps.length) {
    return {
      mode: "plan",
      reason: "规划结果不是合法步骤，降级为单步",
      steps: [{ id: "1", goal: userText.trim() || "完成用户任务" }],
    };
  }
  return { mode: "plan", reason: "模型先规划", steps };
}

export function renderPlanCard(plan: TaskPlan): string {
  const lines = plan.steps.map((s) => {
    const hint = s.hint ? `（倾向 ${s.hint}）` : "";
    return `${s.id}. ${s.goal}${hint}`;
  });
  return [
    `${PLAN_MARKER} 按下列步骤执行。做完一步再做下一步；某步失败就换工具或缩小范围，不要用同一参数原样重试。`,
    ...lines,
  ].join("\n");
}

export function upsertPlanMessage(messages: Message[], card: string): Message[] {
  if (!card.trim()) return messages.map((m) => ({ ...m }));
  const planMsg: Message = { role: "user", content: card };
  const out: Message[] = messages.map((m) => ({
    ...m,
    tool_calls: m.tool_calls?.map((c) => ({
      ...c,
      function: { ...c.function },
    })),
  }));
  const idx = out.findIndex(
    (m) =>
      m.role === "user" &&
      typeof m.content === "string" &&
      m.content.startsWith(PLAN_MARKER),
  );
  if (idx >= 0) {
    out[idx] = planMsg;
    return out;
  }
  let lastUser = -1;
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser >= 0) out.splice(lastUser, 0, planMsg);
  else if (out[0]?.role === "system") out.splice(1, 0, planMsg);
  else out.unshift(planMsg);
  return out;
}

export function extractPlanCard(messages: Message[]): string {
  for (const m of messages) {
    if (
      m.role === "user" &&
      typeof m.content === "string" &&
      m.content.startsWith(PLAN_MARKER)
    ) {
      return m.content;
    }
  }
  return "";
}

/** 工具返回 ok:false 时决定「再试一次」还是「换策略」 */
export function reflectOnFailure(input: {
  tool: string;
  result: string;
  failStreak: number;
}): ReflectDecision | null {
  let failed = false;
  let error = "";
  try {
    const data = JSON.parse(input.result) as { ok?: unknown; error?: unknown };
    failed = data.ok === false;
    error = typeof data.error === "string" ? data.error : "";
  } catch {
    return null;
  }
  if (!failed) return null;
  const why = error ? `原因：${error}` : "没有可读原因";
  if (input.failStreak >= 2) {
    return {
      action: "switch",
      note: `${REFLECT_MARKER} 工具 ${input.tool} 已连续失败 ${input.failStreak} 次。${why}。停止用同一参数重试：换工具、缩小路径，或 ask_user。`,
    };
  }
  return {
    action: "retry",
    note: `${REFLECT_MARKER} 工具 ${input.tool} 失败。${why}。先改参数再试一次。`,
  };
}

export function nextFailStreak(
  streaks: Map<string, number>,
  tool: string,
  failed: boolean,
): number {
  if (!failed) {
    streaks.set(tool, 0);
    return 0;
  }
  const n = (streaks.get(tool) ?? 0) + 1;
  streaks.set(tool, n);
  return n;
}

export function toolResultFailed(result: string): boolean {
  try {
    const data = JSON.parse(result) as { ok?: unknown };
    return data.ok === false;
  } catch {
    return false;
  }
}
