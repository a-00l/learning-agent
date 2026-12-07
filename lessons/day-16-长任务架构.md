# Day 16：长任务架构（E2）

> **进度：16 / 25**  
> 对应：E2.1–E2.4  
> 代码：`src/task.ts`、`src/demo_day16.ts`；`loop.ts` 在规划模式下持有任务表

---

## 程序里的任务

`draftPlan` 的步骤变成 `TaskRun`：每一步有 `pending / running / done / failed`，另有 `attempts` 和 `error`。整单状态是 `running / done / failed / cancelled`。

给模型的仍是一条 `[plan]` user 消息，由这张表渲染，状态变了就重写。Checkpoint 同时存这张表，`resume` 时按表恢复。

---

## 怎样推进（教学规则）

本轮工具结果回到 `applyRound`：

| 本轮情况 | 当前步 |
|----------|--------|
| 出现「路径越界」或「用户拒绝了操作」 | `failed`，整单 `failed`，不再继续 |
| 其他 `ok: false`，次数未到 2 | 保持 `running`，`attempts + 1` |
| 其他 `ok: false`，次数到 2 | `failed`，整单 `failed` |
| 全部 `ok: true`，且调用过该步 `hint` | `done`，下一步变为 `running` |
| 全部成功但没调用 `hint` | 保持 `running` |
| 没有 `hint` 时，有一次成功的工具调用 | `done` |

模型不再调工具、但表上还有 `running` 时，循环不结束，追加 `[task]` 要求继续做当前步。全部 `done` 之后，模型再返回纯文本，这次任务才结束。

这里不检查文件内容或命令输出。工具跑通只代表「这一步在教学演示里被勾掉」。

命令超时沿用 `run_terminal` 已有的 15 秒，算可重试错误。

---

## 命令

```bash
npm run demo:day16
```

交互里要看到任务表，需要打开规划：

```bash
set PLAN=auto
npm start
```

日志里会有 `[task] 1/3 running …`。

---

## 自测题

1. `write_file` 返回 `ok: true`，但这一步的 hint 是 `run_terminal`，步骤状态会怎样？  
2. 用户拒绝写入时，为什么不会进入下一次重试？  
3. 模型说「已经改好了」，但第 2 步仍是 `running`，循环为什么不返回？  

---

## 验收

- [x] 规划结果落成带状态的任务表  
- [x] 按工具结果推进，致命错误与重试上限分开  
- [x] `[plan]` 随状态重渲染，并写入 checkpoint  
- [x] CLI 能看到当前步  
- [x] `npm run demo:day16` 不调模型也能看状态变化  
