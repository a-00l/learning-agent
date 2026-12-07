# mini-cursor

手写编码 Agent。当前：**Day 15（规划）**。

## 命令

```bash
npm start
npm run rag:index             # 建向量索引
npm run demo:day14            # 检索 + DeepSeek 回答
npm run demo:day15            # 何时规划 / 失败反思（不调模型）
npm run demo:day13
npm run server
```

## Day15 要点

- 现有 loop 就是 ReAct（边做边想）
- `PLAN=auto` 时，带「然后 / 编号」的任务先出 `[plan]` 再执行
- 同一工具连续失败 2 次，追加 `[reflect]` 要求换策略
- 默认 `PLAN=0`，旧评测路径不变

## Day14 要点

- 语料：`playground/docs/api.md`  
- Embedding：硅基流动 `BAAI/bge-m3`（或无 key 时 local 哈希）  
- 生成：DeepSeek  
- `RAG=1` 时开场检索 Top-K 注入 `[rag]`  

课时笔记见 [`lessons/`](./lessons/)。
