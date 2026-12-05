/**
 * DSH RUBY Compatibility Runtime — 周期调度模块（`schedule.js`）
 *
 * 来源：**RUBY 原版 `scheduler.js` 的忠实移植**
 *   基线: xm212617-code/RUBY @ sha `c058d4447ddf80bc9f445c51164aa26fbd143558`
 *   原件归档: `reference/ruby-scheduler-c058d444.js`
 *
 * ⛔ 移植纪律（必须遵守，违反即视为 bug）：
 *   1. **不"顺手改进"** —— 原版对 `startupPositions` **不过滤** 非正数/非有限数，
 *      对 `taskPositions` **过滤**。这个不对称是原版行为，照抄。
 *   2. 字段优先级照抄：`cyclePositions` > `cyclePosition`/`triggerFloor`（任务）、
 *      `cyclePositions` > `triggerFloors` > `[1]`（开局）。
 *   3. 任何**语义不确定**的地方（如 DSH 的 turn ↔ RUBY aiReplyCount 换算）**不塞进本模块**，
 *      另见文件末尾的 `UNVERIFIED` 标注段。
 *
 * 用 `test/schedule.test.mjs` 对原版做**差分对拍**（randomized matrix），
 * 任何不一致都会直接报出来。
 */

export const UPSTREAM = Object.freeze({
  repo: 'xm212617-code/RUBY',
  file: 'scheduler.js',
  sha: 'c058d4447ddf80bc9f445c51164aa26fbd143558',
})

/** 任务触发位置。`cyclePositions` 优先，否则取 `cyclePosition`/`triggerFloor` 单个。 */
export function taskPositions(task) {
  if (Array.isArray(task?.cyclePositions) && task.cyclePositions.length > 0) {
    return task.cyclePositions.filter((n) => Number.isFinite(n) && n > 0)
  }
  const pos = task?.cyclePosition || task?.triggerFloor || 0
  return pos > 0 ? [pos] : []
}

/** 开局分析触发位置。`cyclePositions` > `triggerFloors` > `[1]`。⚠️ 原版此处不做过滤。 */
export function startupPositions(startupTask) {
  if (Array.isArray(startupTask?.cyclePositions) && startupTask.cyclePositions.length > 0) {
    return startupTask.cyclePositions
  }
  if (Array.isArray(startupTask?.triggerFloors) && startupTask.triggerFloors.length > 0) {
    return startupTask.triggerFloors
  }
  return [1]
}

/**
 * ⭐⭐ 周期长度 = **所有启用任务（含 startupTask）周期位置的最大值**。
 * 这是最容易搞错的一格：即使本轮只执行 startupTask，
 * 也必须把普通 tasks 的位置算进来，否则触发频率会错。
 */
export function cycleLength(startupTask, tasks) {
  let max = 0
  if (startupTask?.enabled) {
    for (const pos of startupPositions(startupTask)) {
      if (pos > max) max = pos
    }
  }
  for (const task of tasks || []) {
    if (!task?.enabled) continue
    for (const pos of taskPositions(task)) {
      if (pos > max) max = pos
    }
  }
  return max
}

/** 第 `aiReplyCount` 条 AI 回复落在周期内的第几位（1 基）。 */
export function positionFor(aiReplyCount, len) {
  if (!len || len <= 0 || aiReplyCount <= 0) return 0
  return ((aiReplyCount - 1) % len) + 1
}

/**
 * 任务级角色过滤已在原版移除（配置本身按卡绑定，卡内任务天然只在该卡生效）。
 * 保留为恒真占位以兼容调用方；旧模板携带的 `characters` 字段读取时静默丢弃。
 * ⚠️ 这是**原版行为**，不是本移植的简化。
 */
export function taskMatchesCharacter() {
  return true
}

/** 收集该周期位置上应当触发的任务（含 startupTask）。 */
export function collectTasksAtPosition(startupTask, tasks, position, identity) {
  const result = []
  if (!position || position <= 0) return result

  if (startupTask?.enabled && taskMatchesCharacter(startupTask, identity)) {
    if (startupPositions(startupTask).includes(position)) {
      result.push({
        type: 'startup',
        config: startupTask,
        displayName: startupTask.displayName || '开局分析',
        triggeredAt: position,
        source: 'auto',
      })
    }
  }

  for (const task of tasks || []) {
    if (!task?.enabled) continue
    if (!taskMatchesCharacter(task, identity)) continue
    if (taskPositions(task).includes(position)) {
      result.push({
        type: `task_${task.id}`,
        config: task,
        displayName: task.displayName || `任务#${task.id}`,
        triggeredAt: position,
        source: 'auto',
      })
    }
  }
  return result
}

/** 全部启用任务（不筛位置）。 */
export function allEnabledTasks(startupTask, tasks, identity) {
  const list = []
  if (startupTask?.enabled && taskMatchesCharacter(startupTask, identity)) {
    list.push({ type: 'startup', config: startupTask, displayName: startupTask.displayName || '开局分析' })
  }
  for (const task of tasks || []) {
    if (!task?.enabled) continue
    if (!taskMatchesCharacter(task, identity)) continue
    list.push({ type: `task_${task.id}`, config: task, displayName: task.displayName || `任务#${task.id}` })
  }
  return list
}

/** 下一个触发位置（用于面板提示）。跨周期时返回 `` `${pos}（下周期）` `` 字符串。 */
export function nextTaskPosition(current, startupTask, tasks, identity) {
  const positions = new Set()
  if (startupTask?.enabled && taskMatchesCharacter(startupTask, identity)) {
    startupPositions(startupTask).forEach((p) => positions.add(p))
  }
  for (const task of tasks || []) {
    if (!task?.enabled || !taskMatchesCharacter(task, identity)) continue
    taskPositions(task).forEach((p) => positions.add(p))
  }
  const sorted = [...positions].sort((a, b) => a - b)
  for (const pos of sorted) {
    if (pos > current) return pos
  }
  return sorted.length > 0 ? `${sorted[0]}（下周期）` : '无'
}

/** 关键词预筛。未启用关键词扫描 ⇒ 恒 `run: true`。大小写不敏感的子串匹配。 */
export function shouldRunByKeywordScan(taskConfig, scanText) {
  if (!taskConfig?.keywordScanEnabled) return { run: true, keywords: [], matched: [] }
  const keywords = Array.isArray(taskConfig.keywordScanKeywords)
    ? taskConfig.keywordScanKeywords.map((k) => String(k || '').trim()).filter(Boolean)
    : []
  if (keywords.length === 0) return { run: true, keywords, matched: [] }
  const text = String(scanText || '').toLowerCase()
  const matched = keywords.filter((keyword) => text.includes(keyword.toLowerCase()))
  return { run: matched.length > 0, keywords, matched }
}

/* ------------------------------------------------------------------ *
 * ⚠️ UNVERIFIED（**故意**不放进上面的移植区）
 *
 * DSH 的 `turn` 与 RUBY 的 `aiReplyCount` 是否一一对应，**尚未用活数据核对**。
 * 已知事实：探针日志里 DSH 首轮 `settled` 的 `turn` 是 1，随后 `section-prepared` 是 2、3。
 * 但 RUBY 的 `aiReplyCount` 是否把开场白算作第 1 条（ST 里开场白也是 mesid 0）、
 * 以及 DSH 的 turn 从 0 还是 1 起算，**必须用一张真实 RUBY 系卡跑一轮才能定**。
 * ⇒ 按项目铁律「契约文档写的取值 ≠ 结算实际写的取值」，
 *   这里**不提供**隐式换算；调用方必须显式传入已确认的 aiReplyCount，
 *   并在首轮把两者一起打进诊断，用活数据对齐后再定。
 * ------------------------------------------------------------------ */

/** 仅供诊断：把 DSH turn 与推断的 aiReplyCount 并排记录，不参与调度。 */
export function scheduleProbe(turn, cycleLen) {
  const t = Number(turn)
  return {
    dshTurn: t,
    cycleLength: cycleLen,
    positionIfTurnIsAiReplyCount: positionFor(t, cycleLen),
    positionIfTurnPlusOne: positionFor(t + 1, cycleLen),
  }
}
