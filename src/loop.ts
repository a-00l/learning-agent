import {
  CheckpointStore,
  newCheckpointId,
  type Checkpoint,
} from "./checkpoint.js";
import {
  TaskControl,
  registerControl,
  unregisterControl,
} from "./control.js";
import { estimateMessagesChars, trimMessages } from "./context.js";
import {
  emptyFacts,
  factsEnabled,
  refreshFacts,
  renderFactsCard,
  upsertFactsMessage,
  type TaskFacts,
} from "./facts.js";
import { appendAssistant, appendToolResult, chatStream } from "./llm.js";
import {
  loadMemory,
  memoryEnabled,
  pickForPrompt,
  renderLongTermMemory,
  upsertLongTermMessage,
} from "./memory.js";
import {
  loadIndex,
  ragEnabled,
  renderRagBlock,
  retrieve,
  upsertRagMessage,
} from "./rag.js";
import {
  chooseMode,
  draftPlan,
  extractPlanCard,
  nextFailStreak,
  planSetting,
  reflectOnFailure,
  toolResultFailed,
  upsertPlanMessage,
} from "./plan.js";
import {
  fewShotDemoMessages,
  profileLoadsProjectRules,
  resolvePromptProfile,
} from "./prompts.js";
import { buildSystemPrompt, loadProjectRules } from "./rules.js";
import {
  TOOLS_NEED_APPROVAL,
  approvalSummary,
  type ApproveFn,
} from "./sandbox.js";
import { executeTool, toolDefs } from "./tools/index.js";
import type { AskUserFn } from "./tools/ask_user.js";
import { toolError } from "./tools/workspace.js";
import {
  applyRound,
  cancelTask,
  continueNudge,
  failTask,
  outcomeFromToolResult,
  renderTaskCard,
  taskFromPlan,
  taskProgressLine,
  type TaskRun,
  type ToolOutcome,
} from "./task.js";
import { summarizeText, type TraceRecorder } from "./trace.js";
import type { Message } from "./types.js";

const MAX_STEPS = 10;

export type LoopResult = {
  reply: string;
  steps: number;
  hitStepLimit: boolean;
  rulesLoaded: boolean;
  trimEvents: number;
  checkpointId?: string;
  cancelled?: boolean;
  taskStatus?: TaskRun["status"];
};

export type LoopOptions = {
  onStep?: (info: {
    step: number;
    kind:
      | "llm"
      | "tool"
      | "deny"
      | "trim"
      | "facts"
      | "memory"
      | "rag"
      | "plan"
      | "task"
      | "reflect"
      | "checkpoint"
      | "paused"
      | "inject"
      | "cancelled";
    detail: string;
  }) => void;
  onToken?: (delta: string) => void;
  onApprove?: ApproveFn;
  /** ask_user 工具回调 */
  onAskUser?: AskUserFn;
  trace?: TraceRecorder;
  checkpoint?: {
    store: CheckpointStore;
    resumeId?: string;
  };
  /** Day13：长期记忆 JSON 路径；开启 LONG_TERM_MEMORY=1 时注入 */
  memoryFile?: string;
  /** Day14：RAG 索引路径；开启 RAG=1 时检索注入 */
  ragIndexFile?: string;
  /**
   * 运行中干预。不传则自动按 checkpointId 注册一份。
   * 外部可用 getControl(id) / applyControlAction 操作。
   */
  control?: TaskControl;
};

async function persist(
  store: CheckpointStore,
  cp: Checkpoint,
  onStep?: LoopOptions["onStep"],
): Promise<void> {
  const file = await store.save(cp);
  onStep?.({
    step: cp.steps,
    kind: "checkpoint",
    detail: `已保存 ${cp.id} (${cp.status}) → ${file}`,
  });
}

function flushInjects(
  messages: Message[],
  control: TaskControl | undefined,
  step: number,
  onStep?: LoopOptions["onStep"],
): void {
  if (!control) return;
  const injects = control.drainInjects();
  for (const text of injects) {
    messages.push({
      role: "user",
      content: `[运行中指令] ${text}`,
    });
    onStep?.({
      step,
      kind: "inject",
      detail: `已注入: ${text.slice(0, 120)}`,
    });
  }
}

/**
 * Agent Loop：裁剪 + 流式 + Trace + Checkpoint + 步间干预（pause/resume/cancel/inject）
 */
export async function runAgentLoop(
  workspace: string,
  userText: string,
  options: LoopOptions = {},
): Promise<LoopResult> {
  const { onStep, onApprove, onAskUser, onToken, trace, checkpoint } = options;
  const projectRules = await loadProjectRules(workspace);
  const promptProfile = resolvePromptProfile();
  const system = buildSystemPrompt(workspace, projectRules, {
    profile: promptProfile,
  });
  const rulesLoaded =
    Boolean(projectRules) && profileLoadsProjectRules(promptProfile);

  let messages: Message[];
  let steps = 0;
  let trimEvents = 0;
  let cpId: string | undefined;
  let userGoal = userText;
  let createdAt = new Date().toISOString();
  let facts: TaskFacts = emptyFacts(userText);
  const useFacts = factsEnabled();
  const useLongTerm = memoryEnabled() && Boolean(options.memoryFile);
  const useRag = ragEnabled() && Boolean(options.ragIndexFile);
  /** 本任务开场挑好的长期记忆卡；trim 后需再钉 */
  let longTermCard = "";
  let ragCard = "";
  /** Day15：步骤卡；裁剪后重钉 */
  let planCard = "";
  /** Day16：规划模式下的任务表 */
  let task: TaskRun | null = null;
  const failStreaks = new Map<string, number>();

  if (checkpoint?.resumeId) {
    const loaded = await checkpoint.store.load(checkpoint.resumeId);
    if (
      loaded.status === "done" ||
      loaded.status === "cancelled" ||
      loaded.task?.status === "failed"
    ) {
      return {
        reply: `(该 checkpoint 状态为 ${loaded.task?.status ?? loaded.status}，无需续跑)`,
        steps: loaded.steps,
        hitStepLimit: false,
        rulesLoaded,
        trimEvents: loaded.trimEvents,
        checkpointId: loaded.id,
        cancelled: loaded.status === "cancelled",
      };
    }
    cpId = loaded.id;
    userGoal = loaded.userText;
    steps = loaded.steps;
    trimEvents = loaded.trimEvents;
    createdAt = loaded.createdAt;
    facts = loaded.facts ?? emptyFacts(loaded.userText);
    messages = loaded.messages.map((m) => ({ ...m }));
    task = loaded.task ?? null;
    planCard = task ? renderTaskCard(task) : extractPlanCard(messages);
    if (planCard) messages = upsertPlanMessage(messages, planCard);
    if (messages[0]?.role === "system") {
      messages[0] = { role: "system", content: system };
    } else {
      messages.unshift({ role: "system", content: system });
    }
    onStep?.({
      step: steps,
      kind: "checkpoint",
      detail: `从 ${cpId} 续跑（已完成 ${steps} 轮）`,
    });
  } else {
    // Day10：fewshot 档在真实任务前插入示范对话（含 tool_calls 形状）
    const demos =
      promptProfile === "fewshot" ? fewShotDemoMessages() : [];
    messages = [
      { role: "system", content: system },
      ...demos,
      { role: "user", content: userText },
    ];
    if (useFacts) {
      facts = emptyFacts(userText);
      messages = upsertFactsMessage(messages, renderFactsCard(facts));
    }
    // Day13：跨会话长期记忆 → 开场注入（resume 不重复灌，避免和旧 messages 叠两份）
    if (useLongTerm && options.memoryFile) {
      const store = await loadMemory(options.memoryFile);
      const picked = pickForPrompt(store, { query: userText, limit: 5 });
      longTermCard = renderLongTermMemory(picked);
      if (longTermCard) {
        messages = upsertLongTermMessage(messages, longTermCard);
        onStep?.({
          step: 0,
          kind: "memory",
          detail: `长期记忆注入 ${picked.length} 条 ← ${options.memoryFile}`,
        });
      }
    }
    // Day14：RAG Top-K 注入
    if (useRag && options.ragIndexFile) {
      try {
        const index = await loadIndex(options.ragIndexFile);
        const k = Number(process.env.RAG_TOP_K || 3) || 3;
        const hits = await retrieve(index, userText, k);
        ragCard = renderRagBlock(hits);
        if (ragCard) {
          messages = upsertRagMessage(messages, ragCard);
          onStep?.({
            step: 0,
            kind: "rag",
            detail: `RAG 注入 ${hits.length} 条 score≈${hits[0]?.score.toFixed(3) ?? "-"} ← ${options.ragIndexFile}`,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        onStep?.({
          step: 0,
          kind: "rag",
          detail: `RAG 跳过: ${msg}（可先 npm run rag:index）`,
        });
      }
    }
    const setting = planSetting();
    if (setting !== "off") {
      const choice = chooseMode(userText, setting);
      onStep?.({
        step: 0,
        kind: "plan",
        detail: `模式 ${choice.mode}：${choice.reason}`,
      });
      if (choice.mode === "plan") {
        const plan = await draftPlan(userText);
        task = taskFromPlan(userText, plan.steps);
        planCard = renderTaskCard(task);
        messages = upsertPlanMessage(messages, planCard);
        onStep?.({
          step: 0,
          kind: "plan",
          detail: `已写入 ${plan.steps.length} 步（${plan.reason}）`,
        });
        onStep?.({
          step: 0,
          kind: "task",
          detail: taskProgressLine(task),
        });
      }
    }
    if (checkpoint) {
      cpId = newCheckpointId();
    }
  }

  // 控制通道 id：优先已有 checkpoint id，便于 CLI/SSE 用同一编号干预
  if (checkpoint && !cpId) cpId = newCheckpointId();
  const publicId = options.control?.id ?? cpId ?? newCheckpointId();
  const control = registerControl(
    publicId,
    options.control ?? new TaskControl(publicId),
  );

  const snap = (status: Checkpoint["status"], error?: string): Checkpoint => ({
    id: cpId!,
    status,
    workspace,
    userText: userGoal,
    steps,
    trimEvents,
    messages: messages.map((m) => ({
      ...m,
      tool_calls: m.tool_calls?.map((c) => ({
        ...c,
        function: { ...c.function },
      })),
    })),
    facts: useFacts ? facts : undefined,
    task: task ?? undefined,
    createdAt,
    updatedAt: new Date().toISOString(),
    error,
  });

  const finishCancelled = async (): Promise<LoopResult> => {
    if (task) task = cancelTask(task);
    onStep?.({
      step: steps,
      kind: "cancelled",
      detail: "任务已取消",
    });
    if (checkpoint && cpId) {
      await persist(checkpoint.store, snap("cancelled", "user cancelled"), onStep);
    }
    return {
      reply: "(任务已取消)",
      steps,
      hitStepLimit: false,
      rulesLoaded,
      trimEvents,
      checkpointId: publicId,
      cancelled: true,
      taskStatus: task?.status,
    };
  };

  try {
    // 尽早告知控制 id
    onStep?.({
      step: steps,
      kind: "checkpoint",
      detail: `控制通道 id=${publicId}（pause/resume/cancel/inject）`,
    });

    while (steps < MAX_STEPS) {
      // ★ 步间门口：取消 / 暂停 / 注入
      if (control.isCancelled()) {
        return await finishCancelled();
      }
      const ok = await control.waitIfPaused(() => {
        onStep?.({
          step: steps,
          kind: "paused",
          detail: `已暂停 id=${publicId}，等待 resume/cancel`,
        });
      });
      if (!ok || control.isCancelled()) {
        return await finishCancelled();
      }
      flushInjects(messages, control, steps, onStep);

      steps += 1;

      // Day12：先刷新事实卡，再裁剪；裁剪后把卡重新钉回 system 后
      if (useFacts) {
        facts = await refreshFacts(facts, messages);
        messages = upsertFactsMessage(messages, renderFactsCard(facts));
        onStep?.({
          step: steps,
          kind: "facts",
          detail: `事实卡 notes=[${facts.notes.join("; ")}] paths=[${facts.paths.join(", ")}]`,
        });
      }

      const { messages: trimmed, stats } = await trimMessages(messages);
      if (stats.didTrim) {
        trimEvents += 1;
        const mode = stats.summarized
          ? "摘要"
          : stats.droppedMessages > 0
            ? "丢弃"
            : "截断";
        const detail = `上下文裁剪[${mode}] ${stats.beforeChars}→${stats.afterChars} chars（截断 tool=${stats.truncatedToolMessages}, 丢弃消息=${stats.droppedMessages}, summarized=${stats.summarized}）`;
        onStep?.({ step: steps, kind: "trim", detail });
        trace?.record({
          step: steps,
          kind: "trim",
          detail,
          trim: {
            beforeChars: stats.beforeChars,
            afterChars: stats.afterChars,
            truncatedToolMessages: stats.truncatedToolMessages,
            droppedMessages: stats.droppedMessages,
            summarized: stats.summarized,
          },
        });
        messages.length = 0;
        messages.push(...trimmed);
      }

      if (useFacts) {
        messages = upsertFactsMessage(messages, renderFactsCard(facts));
      }
      if (useLongTerm && longTermCard) {
        messages = upsertLongTermMessage(messages, longTermCard);
      }
      if (useRag && ragCard) {
        messages = upsertRagMessage(messages, ragCard);
      }
      if (task) {
        planCard = renderTaskCard(task);
        onStep?.({
          step: steps,
          kind: "task",
          detail: taskProgressLine(task),
        });
      }
      if (planCard) {
        messages = upsertPlanMessage(messages, planCard);
      }

      const contextChars = estimateMessagesChars(messages);
      const llmDetail = `第 ${steps} 轮调用模型…（上下文约 ${contextChars} chars）`;
      onStep?.({ step: steps, kind: "llm", detail: llmDetail });
      trace?.record({
        step: steps,
        kind: "llm",
        detail: llmDetail,
        contextChars,
      });

      const turn = await chatStream(messages, toolDefs, { onToken });
      appendAssistant(messages, turn);

      if (!turn.tool_calls.length) {
        if (task?.status === "running") {
          const nudge = continueNudge(task);
          messages.push({ role: "user", content: nudge });
          onStep?.({ step: steps, kind: "task", detail: nudge });
          continue;
        }
        const reply = turn.content?.trim() || "(模型没有返回文本)";
        if (checkpoint && cpId) {
          await persist(checkpoint.store, snap("done"), onStep);
        }
        return {
          reply,
          steps,
          hitStepLimit: false,
          rulesLoaded,
          trimEvents,
          checkpointId: publicId,
          taskStatus: task?.status,
        };
      }

      const reflectNotes: string[] = [];
      const outcomes: ToolOutcome[] = [];
      for (const call of turn.tool_calls) {
        if (control.isCancelled()) {
          return await finishCancelled();
        }

        const name = call.function.name;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}") as Record<
            string,
            unknown
          >;
        } catch {
          args = {};
        }

        const logArgs =
          name === "write_file"
            ? {
                path: args.path,
                content: `[${String(args.content ?? "").length} chars]`,
              }
            : name === "ask_user"
              ? { question: args.question }
              : args;

        if (TOOLS_NEED_APPROVAL.has(name) && onApprove) {
          const summary = approvalSummary(name, args);
          const approved = await onApprove({ tool: name, summary, args });
          if (!approved) {
            const denied = toolError(`用户拒绝了操作: ${summary}`);
            const detail = `拒绝 ${name} — ${summary}`;
            onStep?.({ step: steps, kind: "deny", detail });
            trace?.record({
              step: steps,
              kind: "deny",
              detail,
              tool: name,
              argsSummary: logArgs,
            });
            appendToolResult(messages, call.id, name, denied);
            outcomes.push(outcomeFromToolResult(name, denied));
            continue;
          }
        }

        const toolDetail = `执行 ${name}(${JSON.stringify(logArgs)})`;
        onStep?.({ step: steps, kind: "tool", detail: toolDetail });

        const result = await executeTool(workspace, name, args, {
          askUser: onAskUser,
        });
        trace?.record({
          step: steps,
          kind: "tool",
          detail: toolDetail,
          tool: name,
          argsSummary: logArgs,
          resultSummary: summarizeText(result, 500),
        });
        appendToolResult(messages, call.id, name, result);
        outcomes.push(outcomeFromToolResult(name, result));
        const failed = toolResultFailed(result);
        const streak = nextFailStreak(failStreaks, name, failed);
        const decision = reflectOnFailure({
          tool: name,
          result,
          failStreak: streak,
        });
        if (decision?.action === "switch") {
          reflectNotes.push(decision.note);
        }
      }
      for (const note of reflectNotes) {
        messages.push({ role: "user", content: note });
        onStep?.({
          step: steps,
          kind: "reflect",
          detail: note.slice(0, 160),
        });
      }

      if (task) {
        const effect = applyRound(task, outcomes);
        task = effect.task;
        planCard = renderTaskCard(task);
        messages = upsertPlanMessage(messages, planCard);
        onStep?.({ step: steps, kind: "task", detail: effect.note });
        if (task.status === "failed") {
          const reply = `任务失败：${effect.note}`;
          if (checkpoint && cpId) {
            await persist(checkpoint.store, snap("failed", effect.note), onStep);
          }
          return {
            reply,
            steps,
            hitStepLimit: false,
            rulesLoaded,
            trimEvents,
            checkpointId: publicId,
            taskStatus: "failed",
          };
        }
      }

      if (checkpoint && cpId) {
        await persist(checkpoint.store, snap("running"), onStep);
      }
    }

    if (task && task.status === "running") {
      task = failTask(task, `达到最大步数 ${MAX_STEPS}`);
    }
    if (checkpoint && cpId) {
      const status = task?.status === "failed" ? "failed" : "done";
      await persist(
        checkpoint.store,
        snap(status, task?.status === "failed" ? `达到最大步数 ${MAX_STEPS}` : undefined),
        onStep,
      );
    }
    return {
      reply: `已达到最大步数 ${MAX_STEPS}，停止循环。可缩小问题或提高 MAX_STEPS。`,
      steps,
      hitStepLimit: true,
      rulesLoaded,
      trimEvents,
      checkpointId: publicId,
      taskStatus: task?.status,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (checkpoint && cpId) {
      await persist(checkpoint.store, snap("failed", message), onStep);
    }
    throw err;
  }   finally {
    unregisterControl(publicId);
  }
}
