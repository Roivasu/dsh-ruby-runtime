# dsh-ruby-runtime

在 DSH Tavern 里跑 SillyTavern 的 **RUBY 卡**（卡内 `extensions.RubyAnalyzer` 契约）：到点自动在后台跑分析，结果注回下一轮。**不改卡、不写世界书、不碰 MVU。**

## 这是什么

RUBY 卡把「周期分析」写在卡里：`presets[0].tasks[]` 里每个任务绑一条世界书提示词（`promptKey`）和一个周期位置。DSH Tavern 本身没有执行器，这个插件补上：

```
读卡 → 排期 → 到点触发 → 取世界书提示词 → 后台 runTask → 结果注入下一轮
```

分析全程在后台，不占前台正文；结果只注入下一轮，不常驻。

## 支持范围（先说清楚）

| 能力 | 状态 |
|---|---|
| 周期调度 `((AI回复数-1) % cycleLength) + 1` | ✅ 与上游 `scheduler.js` 逐位对齐（含「startup 不过滤、task 过滤」的原版行为） |
| `cycleLength` 含 `startupTask` | ✅ |
| 同位置多任务按序执行 | ✅ |
| `promptKey` 精确命中世界书条目（含 `constant:true` + `enabled:false` 的提示词仓库） | ✅ |
| `useReferences` / `useOutputs` 链 | ✅ |
| 导演模式 `director` | ⛔ 未实现，只在 `unsupported` 里报出来 |
| 增量阅读书签（每任务独立书签 / 20 楼 / 20 万字符） | ⛔ 未实现，改为「最近 ≤12 轮」定窗读取 |
| 总结接口（小白x / SP·数据库 / 柚月） | ⛔ 未实现 |
| 面板 UI | ⛔ 未实现，只有宿主 handle（ping / config / preview / state / run-task 等） |
| 结果写回世界书 | ⛔ DSH 侧无写权限，改为内存暂存 + `worldbookEntries` 虚拟条目 |

## 实测数据

- 扫描 165 张卡，9 张带 `RubyAnalyzer`（8 张有真任务，1 张空壳）
- 142 个任务全部启用，`promptKey` 命中 **142 / 142**
- 周期跨度 10–58，涉及 704 条世界书条目

## 安装

打开 DSH Tavern → 设置 → DSH Tavern → 插件，粘贴本仓库地址，点「安装」。

连不上 GitHub 时，下载本仓库 ZIP，在同一处点「上传 ZIP」。

安装后按面板提示刷新页面或重启 DSH；更新已加载的插件后需要重启 DSH。

## 环境

- DSH Desktop ≥ `0.2.2-rc.5`
- DSH Tavern ≥ `3.5.0`
- 宿主 `tavern.apiVersion` ≥ 8

## 关于我做的这个版本（请先看这段）

我是**先接触 DSH Tavern，再接触 RUBY 卡**的。第一次见 RUBY 就是拿着一张现成的 RUBY 卡，在 DSH 里把它还原出来——**我没有玩过原生 RUBY 插件，也没有原生体验**。

所以这个实现很可能是「照着契约文档和卡数据反推出来的」，不是「照着原插件用出来的」。下面这些地方我尤其没底：

- **上下文读取**：上游是每任务独立书签、只读新增楼层；我改成了最近 ≤12 轮定窗。长局里分析质量大概率不如原版。
- **未实现项的顺序与时机**：导演模式怎么排期、失败怎么重试、位置冲突怎么处理，我全是按 README 和字段语义推的。
- **`turn` 与 `aiReplyCount` 的首轮对齐**：代码里标了 UNVERIFIED，只在活数据上碰运气对齐过。

如果你玩过原生 RUBY，觉得哪里不对——**直接骂，或者开 issue 说清楚「原生是这样、你这是那样」**，我照着改。

## 欢迎接手

我没精力把导演模式、增量书签、总结接口、面板 UI 全部补齐。如果你觉得这个摊子值得继续：

- 想一起做：开 issue 说明想接哪块，我把对应代码位置和已知坑整理给你
- 想直接接手：fork 走，README 里说一声来源就行
- 只是来批评：也欢迎，尤其欢迎「这条规则你理解错了」这种

## 许可

PolyForm Noncommercial 1.0.0 —— 非商用随便改、随便 fork；商用就别了。
全文见 LICENSE。

## 附带：RUBY 化 skill

`skills/ruby-izing/` 是一套「怎么给没有 RUBY 的卡加周期分析」的作业手册，不是插件的一部分（装了也不会自动生效），给会用 AI 改卡的人当参考：

- `SKILL.md` —— 六步工作流：判形态 / 选范式 / 排位置 / 写提示词 / 落卡 / 校验
- `references/experience.md` —— 60+ 条经验，按 D/S/P/F/T/V/C/Q 八类编号，标了 ✅实测 / ⚠️待验证 / ⛔已证伪
- `templates/` —— 五段骨架提示词模板、分析约束库模板

数据来源：3 张真卡改造 + 2 张优秀样本拆解 + 外部 AI 两轮审议。
