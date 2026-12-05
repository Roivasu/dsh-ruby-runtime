/* =============================================================================
 * config.js — 读取并规范化卡片里的 `RubyAnalyzer` 配置
 * -----------------------------------------------------------------------------
 * 定位：RUBY 兼容执行器 MVP 的第 2 块（第 1 块 src/schedule.js 已完成并差分对拍）
 *
 * 铁律（来自判据库 / GPT 三问裁决）：
 *  1. 卡片包装结构是 `{kind,version,raw,meta}` ⇒ 数据在 `card.raw.data.*`
 *  2. `startupTask` / `tasks` / `director` 在 **`presets[]` 内层**，不在 RubyAnalyzer 顶层
 *  3. **没有 `RubyAnalyzer` 的普通卡，不得被套默认任务**（返回 present:false）
 *  4. RUBY 默认 `startupTask.enabled=false` ⇒ **「卡存在」≠「启用了分析」**
 *     ⇒ 必须另给 `analysisEnabled`，调用方不许用 present 当 enabled
 *  5. **不删未知字段**、**保留原义**、**不支持的字段必须显式列出**（不许静默忽略）
 *  6. `cyclePositions` 优先于旧的 `triggerFloor` / `triggerFloors`
 *  7. `cycleLength` 由 schedule.js 算（**startupTask 也参与全局周期**）
 *
 * 纯函数、零宿主依赖 ⇒ 可直接被测试与差分对拍。
 * ========================================================================== */

import {
  taskPositions,
  startupPositions,
  cycleLength,
} from './schedule.js'

export const CONFIG_VERSION = 1

/** 已知会**被本 MVP 实际使用**的字段；不在表里的会被列进 unsupported（不静默丢） */
const SUPPORTED = {
  analyzer: new Set(['charName', 'presets', 'activePresetId', 'summaryProvider']),
  preset: new Set(['id', 'name', 'description', 'referencePool', 'tasks', 'startupTask', 'nextTaskId']),
  task: new Set([
    'id', 'enabled', 'displayName', 'cyclePositions', 'cyclePosition', 'triggerFloor',
    'promptKey', 'outputKey', 'extraKeys', 'outputVarName',
    'useReferences', 'useOutputs', 'keywordScanEnabled', 'keywordScanKeywords',
  ]),
  startup: new Set([
    'enabled', 'displayName', 'cyclePositions', 'triggerFloors',
    'promptKey', 'outputKey', 'extraKeys', 'outputVarName', 'useReferences',
  ]),
}

/** 从卡片对象取 `data`：兼容包装结构 `{kind,version,raw,meta}`、裸 `{data}`，以及**已是 data 本身**的情况 */
export function cardData(card) {
  if (!card || typeof card !== 'object') return undefined
  const raw = card.raw
  if (raw && typeof raw === 'object' && raw.data) return raw.data
  if (card.data && typeof card.data === 'object') return card.data
  // 已经是 data 本身（有 name/description/extensions 这些字段）
  if (card.extensions || card.name || card.first_mes) return card
  return undefined
}

/** 深度递归按键名找（照 ROI 插件的 findByKey：card 结构可能被宿主包了几层） */
function findByKey(node, key, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return undefined
  if (Object.prototype.hasOwnProperty.call(node, key)) return node[key]
  const keys = Array.isArray(node) ? node.map((_, i) => i) : Object.keys(node)
  for (const k of keys) {
    const v = findByKey(node[k], key, depth + 1)
    if (v !== undefined && v !== null) return v
  }
  return undefined
}

/** 诊断用：卡片顶层结构摘要（键名与类型，不含剧情） */
export function describeCard(card) {
  const t = (v) => (Array.isArray(v) ? `array(${v.length})` : v === null ? 'null' : typeof v)
  const top = card && typeof card === 'object' ? Object.keys(card).slice(0, 12).map((k) => `${k}:${t(card[k])}`) : []
  const data = cardData(card)
  const dk = data && typeof data === 'object' ? Object.keys(data).slice(0, 16).map((k) => `${k}:${t(data[k])}`) : []
  return { top, dataKeys: dk }
}

/**
 * 读卡片里的 `RubyAnalyzer`。
 * ⭐ 三层兜底：结构化路径 → data 层 → 深度递归（宿主可能把卡包成多层）
 */
export function readRubyAnalyzer(card) {
  // ① 正规路径
  const data = cardData(card)
  if (data && typeof data === 'object') {
    const ext = data.extensions
    if (ext && typeof ext === 'object' && ext.RubyAnalyzer && typeof ext.RubyAnalyzer === 'object') {
      return { present: true, analyzer: ext.RubyAnalyzer, path: 'data.extensions.RubyAnalyzer' }
    }
  }
  // ② 顶层就直接有 extensions
  if (card && typeof card === 'object' && card.extensions?.RubyAnalyzer && typeof card.extensions.RubyAnalyzer === 'object') {
    return { present: true, analyzer: card.extensions.RubyAnalyzer, path: 'extensions.RubyAnalyzer' }
  }
  // ③ 深度递归兜底
  const hit = findByKey(card, 'RubyAnalyzer')
  if (hit && typeof hit === 'object') {
    return { present: true, analyzer: hit, path: 'recursive' }
  }
  return { present: false, reason: data ? 'no-ruby-analyzer' : 'no-card-data' }
}

function pickUnsupported(obj, allowed) {
  const out = []
  for (const k of Object.keys(obj || {})) if (!allowed.has(k)) out.push(k)
  return out
}

/** 位置归一：`cyclePositions`（数组）优先，其次 `cyclePositions`(单值)/`triggerFloors`/`triggerFloor` */
function normalizeTask(rawTask, kind) {
  const positions = kind === 'startup'
    ? startupPositions(rawTask)
    : taskPositions(rawTask)
  return {
    kind,                                   // 'task' | 'startup'
    id: rawTask?.id ?? null,
    enabled: rawTask?.enabled === true,
    displayName: rawTask?.displayName ?? '',
    promptKey: rawTask?.promptKey ?? '',
    outputKey: rawTask?.outputKey ?? '',
    outputVarName: rawTask?.outputVarName ?? '',
    extraKeys: rawTask?.extraKeys ?? '',
    positions,                              // 归算后的周期位置（已按 RUBY 规则过滤）
    useReferences: Array.isArray(rawTask?.useReferences) ? [...rawTask.useReferences] : [],
    useOutputs: Array.isArray(rawTask?.useOutputs) ? [...rawTask.useOutputs] : [],
    keywordScanEnabled: rawTask?.keywordScanEnabled === true,
    keywordScanKeywords: Array.isArray(rawTask?.keywordScanKeywords) ? [...rawTask.keywordScanKeywords] : [],
    raw: rawTask,                           // ⛔ 原对象保留，未知字段不丢
  }
}

/** 选 preset：优先 activePresetId，找不到就退第一个并记 warning */
function resolvePreset(analyzer) {
  const presets = Array.isArray(analyzer.presets) ? analyzer.presets : []
  if (!presets.length) return { preset: null, warning: 'no-presets' }
  const wanted = analyzer.activePresetId
  if (wanted) {
    const hit = presets.find((p) => p && p.id === wanted)
    if (hit) return { preset: hit, warning: null }
    return { preset: presets[0], warning: `activePresetId-not-found:${wanted}` }
  }
  return { preset: presets[0], warning: 'no-activePresetId' }
}

/**
 * 规范化 `RubyAnalyzer`。
 * @returns 结构化配置；即使不完整也返回（带 ok/warnings/unsupported），不抛错
 */
export function normalizeConfig(analyzer) {
  const warnings = []
  const unsupported = {}

  const a = analyzer && typeof analyzer === 'object' ? analyzer : {}
  unsupported.analyzer = pickUnsupported(a, SUPPORTED.analyzer)
  if (a.jailbreak != null) unsupported.analyzer.push('jailbreak')
  if (a.gen && Object.keys(a.gen).length) unsupported.analyzer.push('gen')
  if (a.customContentTags && a.customContentTags.length) unsupported.analyzer.push('customContentTags')
  if (a.yuzukiIncludePlot) unsupported.analyzer.push('yuzukiIncludePlot')

  const { preset, warning } = resolvePreset(a)
  if (warning) warnings.push(warning)

  if (!preset) {
    return {
      ok: false,
      version: CONFIG_VERSION,
      charName: a.charName ?? '',
      summaryProvider: a.summaryProvider ?? '',
      analysisEnabled: false,
      preset: null,
      tasks: [],
      startupTask: null,
      referencePool: [],
      cycleLength: 0,
      warnings,
      unsupported,
    }
  }

  unsupported.preset = pickUnsupported(preset, SUPPORTED.preset)

  const rawTasks = Array.isArray(preset.tasks) ? preset.tasks.filter((t) => t && typeof t === 'object') : []
  const tasks = rawTasks.map((t) => normalizeTask(t, 'task'))
  const startupTask = preset.startupTask && typeof preset.startupTask === 'object'
    ? normalizeTask(preset.startupTask, 'startup')
    : null

  unsupported.task = [...new Set(rawTasks.flatMap((t) => pickUnsupported(t, SUPPORTED.task)))]
  unsupported.startup = startupTask ? pickUnsupported(preset.startupTask, SUPPORTED.startup) : []
  if (preset.director && Object.keys(preset.director).length) unsupported.preset.push('director')
  // 去重：director 可能已被 pickUnsupported 收录过一次（机器可读字段不应重复）
  unsupported.preset = [...new Set(unsupported.preset)]

  // 位置重复检查（同位置多任务在 RUBY 是合法的，但值得提示）
  const posMap = new Map()
  for (const t of [...(startupTask ? [startupTask] : []), ...tasks]) {
    if (!t.enabled) continue
    for (const p of t.positions) {
      if (!posMap.has(p)) posMap.set(p, [])
      posMap.get(p).push(t.kind === 'startup' ? 'startup' : `task:${t.id}`)
    }
  }
  const collisions = [...posMap.entries()].filter(([, v]) => v.length > 1)
  if (collisions.length) warnings.push(`position-collision:${collisions.map(([p, v]) => `${p}=[${v.join(',')}]`).join(';')}`)

  // ⭐ cycleLength 必须把 startupTask 一起算（RUBY 语义：周期 = 所有启用任务位置的最大值）
  const len = cycleLength(preset.startupTask ?? {}, rawTasks)

  const enabledTasks = tasks.filter((t) => t.enabled)
  const analysisEnabled = (startupTask?.enabled === true) || enabledTasks.length > 0

  return {
    ok: true,
    version: CONFIG_VERSION,
    charName: a.charName ?? '',
    summaryProvider: a.summaryProvider ?? '',
    presetId: preset.id ?? null,
    presetName: preset.name ?? '',
    /** ⭐「卡里有配置」≠「启用分析」；调用方判这个，别判 ok */
    analysisEnabled,
    startupTask,
    tasks,
    enabledTaskIds: enabledTasks.map((t) => t.id),
    referencePool: Array.isArray(preset.referencePool) ? preset.referencePool : [],
    cycleLength: len,
    collisions,
    warnings,
    unsupported,
  }
}

/** 一步到位：卡片 → 规范化配置 */
export function loadCardConfig(card) {
  const read = readRubyAnalyzer(card)
  if (!read.present) {
    return {
      ok: false,
      version: CONFIG_VERSION,
      present: false,
      reason: read.reason,
      analysisEnabled: false,
      tasks: [],
      startupTask: null,
      cycleLength: 0,
      warnings: [],
      unsupported: {},
    }
  }
  return { present: true, ...normalizeConfig(read.analyzer) }
}
