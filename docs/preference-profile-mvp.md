# 静默偏好画像 MVP

本阶段只根据当前活跃记忆计算偏好画像，不会自动注入 Agent，也不会直接创建
新的长期记忆。

## 输入

- `active` 状态的事实、偏好、目标、事件和临时状态；
- 已取代和已删除事实不参与；
- 记忆主题、重要性、置信度、用户证据和最近确认时间；
- 疑似健康、财务、政治等敏感主题会在画像阶段排除。

## 算法

单条事实贡献：

```text
base = 0.42 + confidence * 0.36 + importance * 0.22
contribution = base × typeWeight × timeDecay × evidenceFactor
```

类型权重：

- preference：1.0
- goal：0.9
- fact：0.7
- event：0.5
- state：0.3

时间半衰期：

- preference / fact：30 天
- goal：45 天
- event：14 天
- state：3 天

相同 `type:subject` 的多个活跃信号会获得少量重复强化。画像按分数排序后写入
`preference_profiles`，默认有效期为 7 天。

## API

```text
GET  /memory/preferences
POST /memory/preferences/recalculate
```

## 界面

知识管理新增“偏好”页。用户可以查看：

- 推断主题和类型；
- 兴趣分与置信度；
- 信号数量；
- 最近信号和过期时间；
- 用于推断的来源记忆内容。

## 下一阶段

MVP 不会主动影响对话。后续需要先积累建议反馈：

- `suggestion_events` 已预留接受、拒绝、忽略状态；
- 下一步增加建议展示与用户反馈；
- 只有高置信度画像才允许软性提示；
- 用户否认的画像应快速降权或禁用；
- 抖音等外部兴趣信号通过独立适配器接入，不直接写成记忆事实。
