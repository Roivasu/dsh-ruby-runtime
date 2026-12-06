---
name: ruby-izing
description: "把一张没有 RUBY 的角色卡改成能跑周期分析的 RUBY 卡：判定卡里有没有 RubyAnalyzer、选周期任务范式、排触发位置、写五段骨架提示词与共享约束库、交付前校验。用户说「给这张卡加 RUBY」「这张卡能不能做周期分析」「RUBY 任务怎么排位置」「为什么分析只看了当前一轮」时使用。"
description_zh: "给角色卡加 RUBY 周期分析（读卡/排期/写提示词/校验）"
description_en: "Turn a character card into a RUBY card with periodic analysis tasks"
version: 1.0.0
metadata:
  tavern:
    purpose: "foreground"
---

# RUBY 化：给角色卡加周期分析

RUBY 不是插件，是**写在卡里的一套契约**：`data.extensions.RubyAnalyzer.presets[0]` 里有一张任务表，每个任务 = 一条世界书提示词 + 一个周期位置。执行器（DSHT 侧用 `dsh-ruby-runtime`）到点取那条提示词、跑一次后台分析、把结果注回对话。

这个 skill 只做一件事：**按这套契约改造一张卡**。不改运行时，不写插件代码。

---

## 0. 先判形态（30 秒）

```
data.extensions.RubyAnalyzer
├── charName / summaryProvider / activePresetId / jailbreak
└── presets[]                      ← 数组，任务在 [0] 里
    └── [0] tasks[] / startupTask / director / referencePool
```

| 判定结果 | 处理 |
|---|---|
| 七层都找不到 `RubyAnalyzer` | 从零加（本 skill 主流程） |
| 有 `RubyAnalyzer`，但 `tasks` 为空或全 `enabled:false` | **空壳卡**：只补任务，别重建 |
| `tasks` 已有启用项 | 增量改造：**先备份**，只加不删 |

⛔ `startupTask` 是「单个对象 + 默认模板」，默认 `enabled:false`。别把它改成数组，也别顺手启用。

---

## 1. 六步工作流

### S1 读卡（只读，先留快照）

1. 从 PNG / `.json` / `.dshcard` 里取出 `data`
2. 存一份原始快照到**卡库目录之外**（改坏了能逐字节比对）
3. 记录：世界书条目数、常驻条数、已有 tasks 数、`cycleLength`

### S2 选范式（决定要几条任务）

| 场景 | 范式 | 规模 |
|---|---|---|
| 角色多（≥6），想每人都被看到 | **全员轮转**：内心 / 改造 / 记忆 三类分段，位置 2,4,6… | 3×人数 |
| 角色少（2–3），想横向比 | **横纵各一**：1 条全局格局 + 1 条总账 + 每人 1 条内心 | 人数 + 2 |
| 单主线、只关心关键节点 | **末段密集**：全部集中在周期后段，间隔 2 | 5–8 |

⛔ 别把「扩充新角色」做成倒计时任务。新角色只在**正文事件 + 变量结算**里产生，任务里最多写「核查缺口、照实写推进到哪一步」。

### S3 排位置与周期长度

- 位置 = `((AI回复数 - 1) % cycleLength) + 1`，**1 基**
- `cycleLength` = **所有启用任务位置的最大值**（含 `startupTask`，哪怕它只占 1 个位置）
- 同一位置允许多任务，但别让三类任务全挤在一个位置（同轮抢输出）

### S4 写提示词（最关键，占 70% 工作量）

五段骨架 + 共享约束库，见 `templates/`。要点：

1. **首尾夹逼**：开头声明「只能输出什么」，结尾再写一遍「以 `<X>` 开始、`</X>` 结束、不加前言」
2. **量化词必须可比较**：挪了几扣 / 停了几秒 / 换了几次 —— 不是「更」「稍微」
3. **点名反例**：`⛔ 尤其不许写成：……`（模型最爱走「其实她心里是好的」这条捷径）
4. **禁止虚化**：直接列禁用词（更听话 / 进行了一半 / 基本满意 / 有些 / 隐隐）
5. **多任务必须写「互不代答」**：世界层 / 人物层 / 关系层各管一层，可参考不能替判

### S5 落到卡里

**一律脚本直接改 JSON**，不走 `tavern_update_worldbook`（它会静默翻转一堆老条目的 `enabled`，实测一次翻 17 条）。

新条目固定形态：

```
constant: true
enabled: false          ← 蓝灯身份，只在被 promptKey 点名时取用
keys: ['【角色甲·内心】'] ← 带括号，天然避开正文关键词误命中
```

### S6 交付前校验（逐条打勾，缺一条不交付）

1. 每个 `promptKey` 精确命中世界书条目（`comment` 或 `keys`），**停用条目也算**
2. 每个 `useOutputs` 指向本 preset 内存在的 `outputVarName`，零悬空
3. `cycleLength` = 所有启用任务位置的最大值
4. `referencePool` 的 `entryKey` 命中率，未命中的标注「标题漂移」还是「应新建」
5. 原卡条目的 `enabled / content / keys / constant` 与快照逐条比对，差异逐条定性
6. `startupTask.enabled` 保持 `false`
7. 新增条目全部 `constant:true + enabled:false`（工具会改，复查）
8. 卡的 `name / first_mes / description` 一字未动

---

## 2. 铁律

- ⛔ **不改原卡条目**，只追加
- ⛔ **不启用停用条目**：那些是提示词仓库
- ⛔ **备份落在卡库目录之外**（`.bak-*` 留在 `cards/` 下会被当成独立卡列出来）
- ⛔ **写盘前先 `json.loads()` 预校验**，补丁字符串必须单行（含真换行会导致 JSON 报废）
- ⛔ **别用 `{{random::}}` 之类未注册宏**写进系统段，宿主会整轮失败

## 3. 最常见的两个翻车点

| 现象 | 真因 | 修法 |
|---|---|---|
| 分析只覆盖「这一轮」，前几轮调教全丢 | 提示词字段名写着「本轮」「这一轮」 | 改成**滚动账本**：要求先读已有记录，再写「本轮新增」，并输出累计状态 |
| 卡里有了分析但正文里没出现 | `outputKey` 没接对，或执行器不做剥离 | 先确认执行器读的是 `promptKey`；再决定要不要正则剥标签 |

更多条目见 `references/experience.md`（按 D/S/P/F/T/V/C/Q 八类编号，标注了实测/待验证/已证伪）。

## 4. 交付物

1. 改好的卡（或一份可直接套用的 JSON 补丁）
2. 一张「任务 / 位置 / promptKey」对照表
3. 校验清单的逐项结果
4. 一句话说明「哪些是照抄范式、哪些是为这张卡新写的」
