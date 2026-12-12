/* =============================================================================
 * index.mjs — DSH-RUBY 兼容执行器 · 宿主侧插件入口（MVP-1：只读）
 * -----------------------------------------------------------------------------
 * 本阶段目标：**只判定不执行** —— 不调模型、不写存储、不写回卡。
 * 只提供三个只读 handle 给面板用：
 *   <id>/ping     插件与接口自检
 *   <id>/config   真卡结构（周期/任务表/是否启用分析）—— 只字段，不含剧情正文
 *   <id>/preview  排期预览（逻辑轮 → 该触发谁）
 *   <id>/state    当前轮 / textVersion（面板显示"看的是第几轮"）
 *
 * 实测 API（从已在新宿主跑通的 ROI 插件抄的，非推测）：
 *   ctx.tavern = { apiVersion, getTurn, getTurnState, handle, onTurnSettled, settlementTask }
 *   tavern.getCard({ gameId })            → card
 *   tavern.getTurn({ gameId, turn })      → { text, rawText, textVersion? }
 *   tavern.getTurnState({ gameId })       → { turn, textVersion }
 *
 * ⛔ 不读提示词正文、不读 referencePool 内容（用户要求不剧透）
 * ========================================================================== */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { loadCardConfig, describeCard, readRubyAnalyzer } from './config.js'
import { createRunner } from './l4-run.mjs'
import { positionFor } from './schedule.js'

export const name = 'dsh-ruby-runtime'
export const PLUGIN_VERSION = '0.2.5'
export const inject = ['tavern']

const PREFIX = name + '/'

/** 插件自检需要的最小接口面（⭐ 含 GPT 裁决后要探测的 v3 新接口） */
const REQUIRED = [
  'apiVersion', 'getCard', 'getTurn', 'getTurnState', 'handle', 'onTurnSettled', 'settlementTask',
  // ⭐ 2026-10-22 GPT 裁决：v3 应有下列接口；必须在**本构建**上实测确认，不能只信文档
  'publishState', 'turnSection', 'readTurnData', 'saveTurnData',
  'runTask', 'getRequestContext', 'worldbookEntries', 'promptSection',
  // ⭐ 0.2.1：常驻后台成员（一个 game 一个 Session，替代每次新建一次性子会话）
  'member',
]

const HERE = path.dirname(fileURLToPath(import.meta.url))
// 运行日志写到系统临时目录：插件目录会被更新整体替换，运行数据不应存在里面。
const LOG_FILE = path.join(os.tmpdir(), 'dsh-ruby-runtime', 'runtime.jsonl')

function log(event, extra) {
  try {
    mkdirSync(path.dirname(LOG_FILE), { recursive: true })
    appendFileSync(LOG_FILE, JSON.stringify({ at: new Date().toISOString(), plugin: name, event, ...extra }) + '\n', 'utf8')
  } catch { /* 日志失败不影响运行 */ }
}

function inventory(api) {
  const present = []
  const missing = []
  for (const k of REQUIRED) {
    if (api && typeof api[k] !== 'undefined') present.push(k)
    else missing.push(k)
  }
  return { present, missing, presentCount: present.length }
}

/** 把规范化配置裁成**只给面板**的字段（不含剧情） */
function publicConfig(cfg) {
  if (!cfg) return null
  const t = (x) => ({
    kind: x.kind, id: x.id, name: x.displayName, enabled: x.enabled === true,
    positions: x.positions, promptKey: x.promptKey, outputVar: x.outputVarName,
    refs: Array.isArray(x.useReferences) ? x.useReferences.length : 0,
  })
  return {
    ok: cfg.ok === true,
    present: cfg.present,
    reason: cfg.reason,
    charName: cfg.charName || '',
    presetId: cfg.presetId,
    presetName: cfg.presetName,
    summaryProvider: cfg.summaryProvider,
    cycleLength: cfg.cycleLength,
    analysisEnabled: cfg.analysisEnabled === true,
    startup: cfg.startupTask ? t(cfg.startupTask) : null,
    tasks: (cfg.tasks || []).map(t),
    refPool: Array.isArray(cfg.referencePool) ? cfg.referencePool.length : 0,
    collisions: cfg.collisions || [],
    warnings: cfg.warnings || [],
    unsupported: cfg.unsupported || {},
  }
}

/** 位置 → 任务名（只算启用的） */
function hitMap(cfg) {
  const m = new Map()
  if (!cfg || !cfg.ok) return m
  const push = (pos, label) => {
    if (!m.has(pos)) m.set(pos, [])
    m.get(pos).push(label)
  }
  if (cfg.startupTask && cfg.startupTask.enabled) {
    for (const p of cfg.startupTask.positions) push(p, cfg.startupTask.displayName + '（开局）')
  }
  for (const x of cfg.tasks || []) {
    if (!x.enabled) continue
    for (const p of x.positions) push(p, x.displayName)
  }
  return m
}

export function apply(ctx) {
  if (!ctx?.tavern || typeof ctx.tavern.apiVersion !== 'number') {
    log('missing-tavern', { hasTavern: Boolean(ctx?.tavern) })
    return
  }
  const inv = inventory(ctx.tavern)
  log('loaded', { pluginVersion: PLUGIN_VERSION, apiVersion: ctx.tavern.apiVersion, inv })
  if (inv.missing.length) log('api-missing', { missing: inv.missing })

  // ── ping ────────────────────────────────────────────────────────────
  ctx.tavern.handle(PREFIX + 'ping', async () => ({
    ok: true,
    plugin: name,
    pluginVersion: PLUGIN_VERSION,
    apiVersion: ctx.tavern.apiVersion,
    presentCount: inv.presentCount,
    missing: inv.missing,
    logFile: LOG_FILE,
    at: new Date().toISOString(),
  }))

  // ── probe：后台模型通道探针（只读，不改任何业务数据）──────────────
  ctx.tavern.handle(PREFIX + 'probe', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    const out = { gameId, bg: null, bgErr: null, task: null, taskErr: null, ms: 0, at: new Date().toISOString() }
    if (!gameId) { out.bgErr = '缺少 gameId'; return out }
    try {
      out.bg = typeof ctx.tavern.backgroundModel === 'function'
        ? await ctx.tavern.backgroundModel({ gameId })
        : 'backgroundModel 不存在'
    } catch (e) { out.bgErr = String(e?.message || e) }
    const t0 = Date.now()
    try {
      if (typeof ctx.tavern.runTask === 'function') {
        const r = await ctx.tavern.runTask({ gameId, prompt: '只回复两个字：通了' })
        out.task = typeof r === 'string' ? r.slice(0, 400) : r
      } else out.taskErr = 'runTask 不存在'
    } catch (e) { out.taskErr = String(e?.message || e) }
    out.ms = Date.now() - t0
    log('probe', out)
    return out
  })

  // ── L4：结算后按周期触发分析（串行 runTask）+ 手动跑一次 ────────────
  const l4Runner = createRunner({ tavern: ctx.tavern, log })

  ctx.tavern.handle(PREFIX + 'runonce', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    if (!gameId) return { error: '缺少 gameId' }
    try { return await l4Runner.runManual({ gameId }) } catch (e) { return { error: String(e?.message || e) } }
  })

  ctx.tavern.handle(PREFIX + 'list-tasks', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    if (!gameId) return { tasks: [], error: '缺少 gameId' }
    try {
      const r = await l4Runner.listTasks({ gameId })
      // l4-run 若返回 undefined，callHost 会把它变成 null，面板就看不到任何信息
      return r === undefined ? { tasks: [], error: 'listTasks 返回 undefined' } : r
    } catch (e) {
      return { tasks: [], error: String(e?.message || e) }
    }
  })

  // ── A 方案：卡内「分析」按钮的功能替代（DSH 无斜杠命令，改走 handle）──
  // ⭐ v0.2.2：给返回的任务补 ms（面板要显示耗时；l4-run.runByPrompt 不含该字段）
  ctx.tavern.handle(PREFIX + 'run-task', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    const spec = String(payload?.spec ?? payload?.task ?? '')
    if (!gameId) return { tasks: [], error: '缺少 gameId' }
    const t0 = Date.now()
    try {
      const r = await l4Runner.runByPrompt({ gameId, spec })
      const ms = Date.now() - t0
      if (r && Array.isArray(r.tasks)) r.tasks = r.tasks.map((t) => ({ ...t, ms }))
      return r
    } catch (e) { return { tasks: [], error: String(e?.message || e) } }
  })

  // ⭐ v0.2.2：read-key 加一层兜底。l4-run.readByKey 在「旧格式 outputs」分支里做
  //   String(v?.text)，当 text 是嵌套对象时会返回字面量 "[object Object]"（l4-run 不在本版可改范围）。
  //   这里只在主路径读不出**可用文本**时，直接读本轮 turnData 深度取字符串。
  const unusableText = (s) => typeof s !== 'string' || !s.trim() || s === '[object Object]'
  const norm2 = (s) => String(s || '').toLowerCase().replace(/[\s_\-【】\[\]（）()]/g, '')
  const deepText = (val, depth = 0) => {
    if (typeof val === 'string') return val
    if (!val || depth > 4) return ''
    if (Array.isArray(val)) {
      let best = ''
      for (const v of val) { const t = deepText(v, depth + 1); if (t.length > best.length) best = t }
      return best
    }
    if (typeof val === 'object') {
      if (typeof val.text === 'string') return val.text
      let best = ''
      for (const k of ['value', 'content', 'body', 'data']) {
        const t = deepText(val[k], depth + 1)
        if (t.length > best.length) best = t
      }
      if (best) return best
      for (const v of Object.values(val)) {
        const t = deepText(v, depth + 1)
        if (t.length > best.length) best = t
      }
      return best
    }
    return ''
  }

  ctx.tavern.handle(PREFIX + 'read-key', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    const key = String(payload?.key ?? '')
    if (!gameId) return { content: '', error: '缺少 gameId' }
    let out
    try { out = await l4Runner.readByKey({ gameId, key }) } catch (e) { out = { content: '', error: String(e?.message || e) } }
    if (!unusableText(out && out.content)) return out
    try {
      const st = await ctx.tavern.getTurnState({ gameId })
      const turn = st?.turn
      const got = typeof ctx.tavern.readTurnData === 'function'
        ? await ctx.tavern.readTurnData({ gameId, turn })
        : null
      const outs = got && got.data && got.data.outputs
      if (outs && typeof outs === 'object') {
        const keys = Object.keys(outs)
        const hit = keys.find((k) => k === key || norm2(k) === norm2(key)) ||
          keys.find((k) => {
            const v = outs[k]
            return norm2(v && (v.outputKey || v.title)) === norm2(key)
          })
        const text = hit ? deepText(outs[hit]) : ''
        if (text.trim()) {
          log('read-key-fallback', { gameId, key, hit, chars: text.length })
          return { key, content: text, turn, fallback: true }
        }
      }
    } catch (e) {
      log('read-key-fallback-failed', { gameId, key, err: String(e?.message || e).slice(0, 200) })
    }
    return out
  })

  try {
    if (typeof ctx.tavern.settlementTask === 'function') {
      ctx.tavern.settlementTask({
        name: 'ruby-l4',
        title: 'RUBY 分析',
        phase: 'after',
        run: async (args) => {
          try { await l4Runner.onSettled(args) } catch (e) { log('l4-uncaught', { err: String(e?.message || e) }) }
        },
      })
      log('l4-registered', { ok: true, mode: 'runTask-serial' })
    } else log('l4-registered', { ok: false, reason: 'settlementTask 不存在' })
  } catch (e) {
    log('l4-register-failed', { err: String(e?.message || e) })
  }

  // ── state：面板用来标"看的是第几轮" ────────────────────────────────
  // ⭐ v0.2.5：面板与调度必须同源 —— 调度用 seq（实际回复条数），面板原来只看 raw turn，
  //   重生成导致 raw 虚高时会显示"本轮该触发"但实际不跑。这里把 seq 一次算好交给面板。
  //   算法与 l4-run.effectiveTurn 完全一致（getHistory 里 raw 的下标 +1，找不到用总条数）。
  const seqCache = new Map() // gameId -> { raw, seq, at }
  async function seqTurnFor(gameId, rawTurn) {
    const raw = Number(rawTurn || 0)
    if (!raw) return 0
    const hit = seqCache.get(gameId)
    if (hit && hit.raw === raw && Date.now() - hit.at < 10000) return hit.seq
    let seq = 0
    try {
      if (typeof ctx.tavern.getHistory === 'function') {
        const rows = await ctx.tavern.getHistory({ gameId, from: 1, to: 99999 })
        if (Array.isArray(rows) && rows.length) {
          const idx = rows.findIndex((r) => Number(r?.turn) === raw)
          seq = idx >= 0 ? idx + 1 : rows.length
        }
      }
    } catch (e) {
      log('seq-history-failed', { gameId, err: String(e?.message || e).slice(0, 200) })
    }
    if (!seq) seq = raw // 拿不到历史就退回 raw
    seqCache.set(gameId, { raw, seq, at: Date.now() })
    return seq
  }

  ctx.tavern.handle(PREFIX + 'state', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    if (!gameId) throw new Error('缺少 gameId')
    try {
      const st = await ctx.tavern.getTurnState({ gameId })
      const turn = st?.turn ?? null
      const seqTurn = turn ? await seqTurnFor(gameId, turn) : null
      const out = {
        ok: true, gameId, turn, seqTurn,
        turnDelta: (turn && seqTurn) ? turn - seqTurn : 0,
        textVersion: st?.textVersion ?? null,
        cycleLength: 0, positionBySeq: null, positionByRaw: null,
        hitsAtSeq: [], hitsAtRaw: [], nextBySeq: null,
      }
      // 周期口径也在这里算，面板不再自己推
      try {
        const cfg = loadCardConfig(await ctx.tavern.getCard({ gameId }))
        if (cfg && cfg.ok && cfg.cycleLength) {
          const len = cfg.cycleLength
          const m = hitMap(cfg)
          out.cycleLength = len
          if (seqTurn) {
            out.positionBySeq = positionFor(seqTurn, len)
            out.hitsAtSeq = m.get(out.positionBySeq) || []
            for (let d = 1; d <= len; d++) {
              const p = positionFor(seqTurn + d, len)
              const h = m.get(p) || []
              if (h.length) { out.nextBySeq = { turn: seqTurn + d, position: p, hits: h }; break }
            }
          }
          if (turn) {
            out.positionByRaw = positionFor(turn, len)
            out.hitsAtRaw = m.get(out.positionByRaw) || []
          }
        }
      } catch (e) {
        log('state-config-failed', { gameId, err: String(e?.message || e).slice(0, 200) })
      }
      return out
    } catch (e) {
      return { ok: false, gameId, error: String(e?.message || e).slice(0, 200) }
    }
  })

  // ── diag-settle：诊断区要看"最近一次结算到底收到没、raw/seq 是多少" ──
  ctx.tavern.handle(PREFIX + 'diag-settle', async (payload) => {
    const n = Math.max(1, Math.min(50, Number(payload?.n) || 8))
    try {
      const txt = readFileSync(LOG_FILE, 'utf8')
      const lines = txt.split('\n').filter(Boolean).slice(-600)
      const keep = /^(l4-settle|l4-done|l4-manual|l4-run-task|l4-no-config|l4-no-turn|l4-error|turn-seq-corrected)$/
      const items = []
      for (const line of lines) {
        try {
          const o = JSON.parse(line)
          if (keep.test(String(o.event))) items.push(o)
        } catch { /* 坏行跳过 */ }
      }
      return { ok: true, file: LOG_FILE, items: items.slice(-n) }
    } catch (e) {
      return { ok: false, file: LOG_FILE, error: String(e?.message || e).slice(0, 200), items: [] }
    }
  })

  // ── config：真卡结构（只字段） ─────────────────────────────────────
  ctx.tavern.handle(PREFIX + 'config', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    if (!gameId) throw new Error('缺少 gameId')
    try {
      const card = await ctx.tavern.getCard({ gameId })
      const cfg = loadCardConfig(card)
      log('config', {
        gameId, present: cfg.present, ok: cfg.ok, reason: cfg.reason,
        cycleLength: cfg.cycleLength, analysisEnabled: cfg.analysisEnabled,
        enabledTasks: (cfg.tasks || []).filter((x) => x.enabled).length,
        // ⭐ 诊断：卡片真实结构 + RubyAnalyzer 是从哪条路径找到的
        card: describeCard(card),
        analyzerPath: readRubyAnalyzer(card).path || null,
      })
      return publicConfig(cfg)
    } catch (e) {
      log('config-failed', { gameId, error: String(e?.message || e).slice(0, 300) })
      throw e
    }
  })

  // ── preview：排期预览 ──────────────────────────────────────────────
  ctx.tavern.handle(PREFIX + 'preview', async (payload) => {
    const gameId = String(payload?.gameId ?? '')
    const upto = Math.max(1, Math.min(200, Number(payload?.upto) || 36))
    if (!gameId) throw new Error('缺少 gameId')
    const card = await ctx.tavern.getCard({ gameId })
    const cfg = loadCardConfig(card)
    if (!cfg.ok || !cfg.cycleLength) return { ok: false, reason: 'no-cycle', cycleLength: 0, rows: [] }
    const m = hitMap(cfg)
    const rows = []
    for (let turn = 1; turn <= upto; turn++) {
      const pos = positionFor(turn, cfg.cycleLength)
      rows.push({ turn, pos, hits: m.get(pos) || [] })
    }
    return { ok: true, cycleLength: cfg.cycleLength, rows }
  })

  log('handlers-registered', { handlers: ['ping', 'state', 'config', 'preview', 'runonce', 'run-task', 'read-key', 'list-tasks', 'diag-settle'] })

  // ── ⭐ 实时通道探针 + 状态发布（GPT Q1 裁决：用原生推送，不要轮询）──────
  // 1) 探测 onTurnSettled / publishState 的**真实签名**（只记录键名，不记录剧情内容）
  // 2) 若 publishState 存在，则每次结算后推一份**极小状态 JSON**（≤256KB，官方限制）
  // 3) 权威数据仍是 saveTurnData；推送只是给面板看的快照（回退/切分支须重新对账）
  if (typeof ctx.tavern.onTurnSettled === 'function') {
    try {
      ctx.tavern.onTurnSettled(async (payload) => {
        const keys = payload && typeof payload === 'object' ? Object.keys(payload).slice(0, 20) : []
        log('settle-probe', { keys, hasTurn: typeof payload?.turn, hasGameId: typeof payload?.gameId })
        const gameId = String(payload?.gameId ?? '')
        if (!gameId) return
        try {
          const st = await ctx.tavern.getTurnState({ gameId })
          let cardCfg = null
          try { cardCfg = loadCardConfig(await ctx.tavern.getCard({ gameId })) } catch { /* 允许失败 */ }
          if (typeof ctx.tavern.publishState === 'function') {
            await ctx.tavern.publishState({
              gameId,
              name: 'ruby-status',
              data: {
                schema: 1,
                turn: st?.turn ?? null,
                textVersion: st?.textVersion ?? null,
                phase: 'settled',
                cycleLength: cardCfg?.cycleLength ?? 0,
                analysisEnabled: cardCfg?.analysisEnabled === true,
                // ⚠️ 不推任何剧情正文；逻辑轮序待 L3 定论后再推（现标 unknown）
                logicalOrdinal: null,
                note: 'logicalOrdinal 待 L3 开场白计数定论后填入',
              },
            })
            log('published', { gameId, turn: st?.turn ?? null })
          } else {
            log('publish-unavailable', {})
          }
        } catch (e) {
          log('publish-failed', { gameId, error: String(e?.message || e).slice(0, 200) })
        }
      })
      log('settle-hook-registered', {})
    } catch (e) {
      log('settle-hook-failed', { error: String(e?.message || e).slice(0, 200) })
    }
  }
}
