# 对话评测集

`conversations.yaml` 保存固定的对话场景，用于比较人格、回复长度、具体回应、
长期记忆使用和助手腔。每个场景包含：

- `id`、`category` 和 `intent`：唯一标识、场景分类与聊天/信息查询路由；
- `history`、`summary`、`recall`：可选的前文、摘要和记忆上下文；
- `user`：本轮用户输入；
- `expectations`：字数、段落、必需概念、禁用短语和列表策略；
- `rubric`：供模型评审使用的人工评分要求。

从仓库根目录运行：

```powershell
# 只检查场景文件，不调用模型
pnpm run eval:conversations -- --dry-run

# 使用当前配置的模型和人格生成基线报告
pnpm run eval:conversations -- --output apps/backend/eval-results/latest.json

# 默认使用配置中的正式 Agent 内核；也可以显式选择 rust 或 typescript
pnpm run eval:conversations -- --kernel configured --repeat 3

# 与历史报告比较，输出分数、通过率和字数差异
pnpm run eval:conversations -- --repeat 3 --baseline previous.json

# 额外使用模型按 rubric 评审自然度、角色一致性和具体性
pnpm run eval:conversations -- --judge

# 指定其他评测文件
pnpm run eval:conversations -- --suite path/to/conversations.yaml
```

规则检查失败或模型评审 `overall < 3` 时，命令返回非零退出码。报告不包含
API 密钥。模型评审是辅助信号，发布前仍应人工抽查具体回复。

`--repeat` 会分别记录每次运行，并按场景汇总多数通过率、平均分、平均字数和
中位字数。与 `--baseline` 一起使用时，通过率或平均分下降的场景会被标记为
回归。默认 `--kernel configured` 会使用 `config` 中的实际 Agent 内核，确保
Rust 意图分类和正式提示词也进入评测。

## 端到端长期记忆评测

`memory.yaml` 会在隔离的临时 SQLite 数据库和正式 Agent 内核中执行完整链路：

```text
用户表达事实
→ 助手回复并落库
→ 低温度结构化记忆提取
→ 同主题事实取代
→ 新会话召回
→ 检查回复和事实来源
```

```powershell
pnpm run eval:memory -- --dry-run
pnpm run eval:memory -- --kernel configured --repeat 3
pnpm run eval:memory -- --scenario preference-update-across-sessions
```

评测还会覆盖临时状态更新、事件分类、无记忆时防编造、恢复旧记忆后的
跨会话召回，以及旅行愿望、学习计划、目的地变化等未来目标。自动提取事实还
必须带有用户原话证据，并优先复用已有主题；无法在用户消息中找到证据的事实，
或仅由查询句/反问句充当证据的事实，会在写入前被拒绝。
