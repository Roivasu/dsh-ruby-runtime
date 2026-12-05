// L4 引擎：照原版 RUBY（xm212617-code/RUBY）源码移植的纯函数层
//
// 依据：
//   repo/src/scheduler.js  positionFor / cycleLength / collectTasksAtPosition
//   repo/src/reader.js     isAiReplyMsg / countAiReplies
//   references/contract.md 任务字段表 + 变量替换规则
//
// 本文件**不碰宿主 API**，只做纯计算，因此可以脱离 DSH 单测。
// 宿主侧（index.mjs）负责：取卡/取正文/调 runTask/存结果/注册世界书来源。

export const UNSET = '（未设定）'

/** 原版 scheduler.taskPositions 的等价实现（兼容旧字段） */
export function taskPositions(task) {
  const arr = task && task.cyclePositions
  if (Array.isArray(arr) && arr.length > 0) {
    return arr.filter((n) => Number.isFinite(n) && n > 0)
  }
  // 兼容：cyclePosition / triggerFloor / positions（旧实现）
  const legacy = task && (task.cyclePosition || task.triggerFloor)
  if (Number.isFinite(legacy) && legacy > 0) return [legacy]
  if (Array.isArray(task && task.positions)) {
    return task.positions.filter((n) => Number.isFinite(n) && n > 0)
  }
  return []
}

export function startupPositions(startupTask) {
  if (!startupTask) return [1]
  const arr = startupTask.cyclePositions
  if (Array.isArray(arr) && arr.length > 0) return arr.filter((n) => Number.isFinite(n) && n > 0)
  const tf = startupTask.triggerFloors
  if (Array.isArray(tf) && tf.length > 0) return tf.filter((n) => Number.isFinite(n) && n > 0)
  return [1]
}

/** 周期长度 = max(所有【启用】任务的位置，含开局) —— 原版同款 */
export function cycleLength(startupTask, tasks) {
  let max = 0
  if (startupTask && startupTask.enabled) {
    for (const p of startupPositions(startupTask)) if (p > max) max = p
  }
  for (const t of tasks || []) {
    if (!t || !t.enabled) continue
    for (const p of taskPositions(t)) if (p > max) max = p
  }
  return max
}

/** 原版 positionFor：aiReplyCount 从 1 起 */
export function positionFor(aiReplyCount, len) {
  if (!len || len <= 0 || !(aiReplyCount > 0)) return 0
  return ((aiReplyCount - 1) % len) + 1
}

/** 某位置该触发的任务（开局在前，其后按 id 升序 —— 原版同序） */
export function tasksAtPosition(startupTask, tasks, position) {
  const out = []
  if (!(position > 0)) return out
  if (startupTask && startupTask.enabled && startupPositions(startupTask).includes(position)) {
    out.push({ kind: 'startup', id: 0, config: startupTask })
  }
  const list = (tasks || []).filter((t) => t && t.enabled && taskPositions(t).includes(position))
  list.sort((a, b) => (a.id || 0) - (b.id || 0))
  for (const t of list) out.push({ kind: 'task', id: t.id, config: t })
  return out
}

export function outputVarName(entry) {
  if (!entry) return ''
  if (entry.kind === 'startup') return entry.config.outputVarName || 'startupOutput'
  return entry.config.outputVarName || ('task_' + entry.id + '_Output')
}

/**
 * AI 回复楼层数。
 * 原版 countAiReplies 数的是 chat 里 !is_user && !is_system 的条数。
 * DSH 侧：每轮一条 AI 回复，turn 从 1 起；greeting 轮即第 1 条。
 * ⇒ 无消息数组时用 turn；有消息数组时优先数数组（更忠实）。
 */
export function aiReplyCount({ turn, messages }) {
  if (Array.isArray(messages) && messages.length) {
    let n = 0
    for (const m of messages) {
      if (!m) continue
      const isUser = m.is_user === true || m.role === 'user'
      const isSystem = m.is_system === true || m.role === 'system'
      if (isUser || isSystem) continue
      n += 1
    }
    if (n > 0) return n
  }
  return Number.isFinite(turn) && turn > 0 ? turn : 0
}

/** 替换已勾选变量；未命中的变量 → 「（未设定）」（原版语义） */
export function substitute(text, vars) {
  const src = String(text == null ? '' : text)
  return src.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (all, name) => {
    const v = vars && vars[name]
    if (v === undefined || v === null || String(v) === '') return UNSET
    return String(v)
  })
}

/** 组装一次分析请求的 prompt：条目全文 → 变量替换 */
export function buildPrompt({ entryText, vars }) {
  return substitute(entryText || '', vars)
}

/** 结果条目：转成 DSH worldbookEntries 池能吃的形状 */
export function toPoolEntry({ id, content, title, outputKey, extraKeys, outputConstant, selective, selectiveKeys, useNoRecursion }) {
  const keys = []
  if (outputKey) keys.push(outputKey)
  if (extraKeys) {
    for (const k of String(extraKeys).split(',')) if (k.trim()) keys.push(k.trim())
  }
  const secondary = Array.isArray(selectiveKeys) ? selectiveKeys.filter(Boolean) : []
  return {
    id: String(id),
    content: String(content || ''),
    title: title ? String(title).slice(0, 200) : '',
    keys,
    // 绿灯：selective 且有次关键词 ⇒ 用 secondaryKeys 表达
    secondaryKeys: selective ? (secondary.length ? secondary : ['nsfw']) : [],
    constant: outputConstant === true,
    force: false,
    // 以下为原版有、DSH 侧不可表达的属性，一并带出供诊断/等价性说明
    _unsupported: {
      noRecursion: useNoRecursion === true,
      position: null,
      depth: null,
      order: null,
    },
  }
}
