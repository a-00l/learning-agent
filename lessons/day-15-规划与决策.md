# Day 15：规划与决策（E1）

> **进度：15 / 25**  
> 对应：E1.1–E1.4  
> 代码：`src/plan.ts`、`src/demo_day15.ts`；`loop.ts` 在 `PLAN=auto|1` 时注入步骤卡

---

## 四种做法

| 勾选项 | 在本仓库里是什么 |
|--------|------------------|
| E1.1 ReAct | 现有 loop：模型想一步、调一次工具、看结果、再想 |
| E1.2 Plan-and-Execute | 先无工具调用一次，得到 JSON 步骤，再交给 loop |
| E1.3 反思修正 | 同一工具连续失败 2 次，注入 `[reflect]`，要求换工具或问人 |
| E1.4 何时规划 | `chooseMode`：短问句 ReAct，出现「然后 / 编号」再规划 |

第一次失败只靠工具 JSON 里的 `error`（Day2 已有）。第二次才额外写一条反思，避免每步都多灌字。

---

## 开关

`PLAN` 默认 `0`，评测和旧对话行为不变。

| 值 | 行为 |
|----|------|
| `0` | 一律 ReAct |
| `1` | 一律先规划 |
| `auto` | `chooseMode` 自己判断 |

交互：

```bash
set PLAN=auto
npm start
```

对照（不调模型）：

```bash
npm run demo:day15
```

真的让模型出步骤：

```bash
npm run demo:day15 -- --live "先 grep hello，然后改文件，最后 node 跑一下"
```

---

## 数据流

```
用户任务
  → chooseMode
  → react：直接进 loop
  → plan：draftPlan（无 tools）→ [plan] 钉在用户问题前
  → loop 照旧执行
  → 工具 ok:false 且同一工具连续 ≥2 次 → 追加 [reflect]
```

裁剪之后会把 `[plan]` 再钉回去，避免步骤卡被丢掉。

---

## 自测题

1. 「package.json 里有哪些依赖？」在 `PLAN=auto` 下为什么走 ReAct？  
2. 第一次 `run_terminal` 被白名单拒绝时，消息里多了什么、没多什么？  
3. `PLAN=0` 时即使句子里有「然后」，为什么仍然不先规划？  

---

## 验收

- [x] `chooseMode` 覆盖 off / on / auto  
- [x] `draftPlan` 解析 JSON 步骤，解析失败降级为单步  
- [x] loop 注入并在裁剪后重钉 `[plan]`  
- [x] 连续失败注入 `[reflect]`  
- [x] `npm run demo:day15` 不调模型也能看决策  
