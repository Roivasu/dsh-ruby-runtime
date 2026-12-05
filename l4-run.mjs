// L4 执行器：到点触发 → 读世界书提示词 → 变量替换 → runTask → 存结果
//
// 依据原版（xm212617-code/RUBY）+ 本机实测：
//   runTask({gameId, prompt}) → { text }            ← 2026-10-22 探针实证（2449ms）
//   getHistory({gameId, from, to}) → [{turn,input,text,rawText}]  ← plugin-api.js:651
//   promptKey → 世界书条目关键词（精确匹配），读条目全文当任务指令
//   outputKey → 原版写世界书；DSH 无写权限 ⇒ 暂存内存 + 日志（后续接 worldbookEntries 提供虚拟条目）

import * as L4 from './l4-engine.mjs'

export function createRunner({ tavern, log }) {
  /** gameId|varName → 上次输出文本（进程内） */
  const store = new Map()
  /** gameId → 最近一次结算的 turn */
  const lastTurn = new Map()
  /** gameId|varName → 输出条目的元信息（供 L5 世界书池用） */
  const outMeta = new Map()

  /**
   * L5：把产出注册成「世界书条目来源」，让宿主召回时把分析当条目注入下一轮提示词。
   * entries 是回调：每次请求才取，且只取当前 gameId 的。
   */
  function registerPool() {
    if (typeof tavern.worldbookEntries !== 'function') { log('l5-no-pool-api', {}); return }
    try {
      tavern.worldbookEntries({
        name: 'ruby-output',
        entries: ({ gameId }) => {
          const out = []
          let i = 0
          try {
            const keys = Array.from(store.keys())
            log('l5-entries-called', {
              gotGameId: String(gameId || ''),
              storeKeys: keys.length,
              sample: keys.slice(0, 3).map((k) => k.slice(0, 80)),
              matched: keys.filter((k) => k.startsWith(gameId + '|')).length,
            })
          } catch { /* 诊断失败不影响主流程 */ }
          for (const [k, text] of store) {
            if (!k.startsWith(gameId + '|')) continue
            if (!text) continue
            const varName = k.slice(gameId.length + 1)
            const meta = outMeta.get(k) || {}
            i += 1
            const e = L4.toPoolEntry({
              id: 'ruby-out-' + i,
              content: text,
              title: meta.title || varName,
              outputKey: meta.outputKey || '',
              extraKeys: meta.extraKeys || '',
              outputConstant: meta.constant === true,
              selective: meta.selective === true,
              selectiveKeys: meta.selectiveKeys || [],
            })
            delete e._unsupported
            out.push(e)
          }
          return out
        },
      })
      log('l5-pool-registered', { ok: true })
    } catch (e) {
      log('l5-pool-failed', { err: String(e?.message || e) })
    }
  }

  const key = (gameId, v) => gameId + '|' + v

  // 常驻成员：一个 game 一个 Session，不再每次新建一次性子会话（否则侧栏堆「一次性·已完成」且无法删单条）
  const MEMBER = 'ruby'
  // publishOutput/readOutput 的 plugin 参数 = 插件包名（package.json name）
  const PLUGIN_ID = 'dsh-ruby-runtime'
  let memberReady = false

  function registerMember() {
    if (typeof tavern.member !== 'function') { log('l4-member', { ok: false, reason: 'no-member-api' }); return }
    try {
      // 不传 system ⇒ 与原先共用「卡 + 世界书」前缀，提示词组成保持不变，只是换成常驻会话
      tavern.member({ name: MEMBER, title: 'RUBY 分析' })
      memberReady = true
      log('l4-member', { ok: true, mode: 'registered' })
    } catch (e) {
      const msg = String(e?.message || e)
      // 热重载时同一 owner 重复 apply ⇒ 成员已存在，直接复用
      if (msg.includes('已注册')) { memberReady = true; log('l4-member', { ok: true, mode: 'reuse' }) }
      else log('l4-member', { ok: false, reason: msg })
    }
  }

  function cardData(card) {
    if (!card || typeof card !== 'object') return undefined
    return card.raw?.data ?? card.data ?? card
  }

  /** 世界书索引：关键词 → 条目全文（同一关键词取第一条） */
  function bookIndex(data) {
    const map = new Map()
    const es = data?.character_book?.entries
    if (!Array.isArray(es)) return map
    for (const e of es) {
      const ks = e?.keys ?? e?.key ?? []
      const arr = Array.isArray(ks) ? ks : [ks]
      const content = typeof e?.content === 'string' ? e.content : ''
      if (!content) continue
      for (const k of arr) {
        if (typeof k === 'string' && k.trim() && !map.has(k.trim())) map.set(k.trim(), content)
      }
    }
    return map
  }

  /** 正文增量：本周期内最近 span 轮（玩家输入 + 正文） */
  async function recentText(gameId, turn, span) {
    const from = Math.max(1, turn - span + 1)
    try {
      const rows = await tavern.getHistory({ gameId, from, to: turn })
      if (Array.isArray(rows) && rows.length) {
        return rows.map((r) => (r.input ? '玩家：' + r.input + '\n' : '') + (r.text || '')).join('\n\n')
      }
    } catch (e) {
      log('l4-history-failed', { err: String(e?.message || e) })
    }
    try {
      const t = await tavern.getTurn({ gameId, turn })
      return t?.text || ''
    } catch {
      return ''
    }
  }

  /** 组装并执行一个任务 */
  async function runOne({ gameId, turn, hit, book, config, data }) {
    const cfg = hit.config || {}
    const promptKey = String(cfg.promptKey || cfg.name || '')
    // 精确匹配优先，其次展示名兜底
    const tpl = book.get(promptKey) ?? book.get(String(cfg.displayName || cfg.name || ''))
    if (!tpl) return { promptKey, skipped: 'prompt-entry-not-found' }

    const ov = L4.outputVarName(hit)
    const vars = {
      CHAR_NAME: String(cfg.charName || config.charName || data?.name || ''),
      char: String(cfg.charName || config.charName || data?.name || ''),
      recentMessages: await recentText(gameId, turn, Math.min(config._cycleLength || 24, 12)),
    }

    // 引用参考池条目（referencePool: [{entryKey, varName}]）
    for (const ref of config.referencePool || []) {
      if (!ref?.varName) continue
      const picked = (cfg.useReferences || []).includes(ref.varName)
      // 未勾选的不填，交给 substitute 填「（未设定）」
      if (picked) vars[ref.varName] = book.get(String(ref.entryKey || '')) || ''
    }

    // 引用其他任务输出 + 自引用（活文档）
    for (const v of cfg.useOutputs || []) {
      vars[v] = store.get(key(gameId, v)) || ''
    }
    vars[ov] = store.get(key(gameId, ov)) || ''

    const prompt = L4.buildPrompt({ entryText: tpl, vars })
    const t0 = Date.now()
    // 有常驻成员就跑它的 Session（排队在成员自己的队列里），拿不到就退回一次性
    const r = await tavern.runTask(memberReady ? { gameId, prompt, member: MEMBER } : { gameId, prompt })
    const text = typeof r === 'string' ? r : (r && typeof r.text === 'string' ? r.text : '')
    const ms = Date.now() - t0
    if (text) {
      store.set(key(gameId, ov), text)
      const metaTitle = String(cfg.displayName || cfg.name || ov)
      // L5：记下这条输出的世界书属性（原版 outputKey / 蓝灯 / 绿灯）
      outMeta.set(key(gameId, ov), {
        outputKey: String(cfg.outputKey || ''),
        extraKeys: String(cfg.extraKeys || ''),
        title: metaTitle,
        constant: cfg.outputConstant === true,
        selective: cfg.selective === true,
        selectiveKeys: Array.isArray(cfg.selectiveKeys) ? cfg.selectiveKeys : [],
      })
      // 落盘：把该局所有任务输出整体写进当前轮 turnData（重启不丢）
      const outputs = {}
      for (const [k, v] of store) {
        if (!k.startsWith(gameId + '|')) continue
        const varName = k.slice(gameId.length + 1)
        const meta = outMeta.get(k) || {}
        outputs[varName] = { text: v, turn, outputKey: meta.outputKey || '', title: meta.title || varName }
      }
      await persist(gameId, outputs)
      // 正文后挂卡片（幂等：先 list 判 current 再决定 attach / update）
      await publishCard({ gameId, turn, ov, title: metaTitle, text })
    }

    return {
      promptKey, outputVar: ov, outputKey: cfg.outputKey || '',
      promptChars: prompt.length, outChars: text.length, ms,
      lane: memberReady ? 'resident' : 'ephemeral',
      preview: text.slice(0, 160).replace(/\s+/g, ' '),
    }
  }

  /** 结算后主入口 */
  async function onSettled(args) {
    // 结算任务收到的参数结构未知 ⇒ 多路兜底
    const gameId = String(args?.gameId ?? args?.ctx?.gameId ?? args?.game?.sessionId ?? '')
    let turn = Number(args?.turn ?? args?.ctx?.turn ?? 0)
    if (!gameId) { log('l4-no-gameid', { keys: args && typeof args === 'object' ? Object.keys(args) : null }); return }

    try {
      if (!turn) {
        const st = await tavern.getTurnState({ gameId })
        turn = Number(st?.turn || 0)
      }
      if (!turn) { log('l4-no-turn', { gameId }); return }
      // 幂等：同一 turn 只跑一次
      // 幂等：同一「真实轮次」只跑一次（用 seq，不用可能跳号的 raw turn）
      { const pre = await effectiveTurn(gameId, turn); if (lastTurn.get(gameId) === pre.seq) return }

      const card = await tavern.getCard({ gameId })
      const data = cardData(card)
      const { loadCardConfig } = await import('./config.js')
      const config = loadCardConfig(card)
      if (!config?.present || !config?.ok) { log('l4-no-config', { gameId, reason: config?.reason }); return }

      const len = L4.cycleLength(config.startupTask, config.tasks)
      // ⚠️ 用重排后的真实轮次算位置（重生成会让宿主 turn 跳号）
      const tq = await effectiveTurn(gameId, turn)
      const seqTurn = tq.seq || turn
      const pos = L4.positionFor(seqTurn, len)
      const hits = L4.tasksAtPosition(config.startupTask, config.tasks, pos)
      log('l4-settle', {
        gameId, turn, seqTurn, position: pos, cycleLength: len,
        hits: hits.map((h) => h.config?.promptKey || h.config?.name),
      })
      if (!hits.length) { lastTurn.set(gameId, seqTurn); return }

      const book = bookIndex(data)
      const results = []
      // ⚠️ 必须串行：后面任务可能引用前面输出
      for (const hit of hits) {
        try {
          results.push(await runOne({ gameId, turn, hit, book, config: { ...config, _cycleLength: len }, data }))
        } catch (e) {
          results.push({ promptKey: hit.config?.promptKey, error: String(e?.message || e) })
          log('l4-task-failed', { gameId, turn, promptKey: hit.config?.promptKey, err: String(e?.message || e) })
        }
      }
      lastTurn.set(gameId, seqTurn)
      log('l4-done', { gameId, turn, position: pos, results })
      try {
        await tavern.publishState({ gameId, name: 'ruby-status', data: { turn, position: pos, cycleLength: len, results, at: new Date().toISOString() } })
      } catch (e) { log('l4-publish-failed', { err: String(e?.message || e) }) }
    } catch (e) {
      log('l4-error', { gameId, turn, err: String(e?.message || e) })
    }
  }

  /** 手动跑一次：优先当前位置；没命中就取周期内下一个命中位置（预演） */
  async function runManual({ gameId }) {
    const st = await tavern.getTurnState({ gameId })
    const rawTurn = Number(st?.turn || 0)
    const tq = await effectiveTurn(gameId, rawTurn)
    const turn = tq.seq || rawTurn  // ⚠️ 用真实轮次（重生成会让 raw 跳号）
    const card = await tavern.getCard({ gameId })
    const { loadCardConfig } = await import('./config.js')
    const config = loadCardConfig(card)
    if (!config?.present || !config?.ok) return { error: '读不到 RubyAnalyzer 配置', reason: config?.reason }
    const data = cardData(card)
    const len = L4.cycleLength(config.startupTask, config.tasks)
    const pos = L4.positionFor(turn, len)
    let hits = L4.tasksAtPosition(config.startupTask, config.tasks, pos)
    let planned = null
    if (!hits.length && len > 0) {
      for (let d = 1; d <= len; d++) {
        const t = turn + d
        const p = L4.positionFor(t, len)
        const h = L4.tasksAtPosition(config.startupTask, config.tasks, p)
        if (h.length) { hits = h; planned = { turn: t, position: p }; break }
      }
    }
    if (!hits.length) return { error: '本周期内没有可运行的任务' }
    const book = bookIndex(data)
    const results = []
    for (const hit of hits) {
      try {
        results.push(await runOne({ gameId, turn, hit, book, config: { ...config, _cycleLength: len }, data }))
      } catch (e) {
        results.push({ promptKey: hit.config?.promptKey, error: String(e?.message || e) })
      }
    }
    log('l4-manual', { gameId, turn, position: pos, planned, results })
    return { turn, position: pos, cycleLength: len, planned, reason: planned ? '当前位置空转，已预演下一个命中位置' : '当前位置命中', results }
  }

  /**
   * 按「任务指纹」精确定位并执行一个任务（A 方案：给卡内按钮用）。
   * spec 可以是：displayName / promptKey / outputKey / outputVarName / 提示词片段。
   * 兼容卡期望的返回：{ tasks: [{ ok, outputKey, reason }] }
   */
  async function runByPrompt({ gameId, spec } = {}) {
    const want = String(spec || '').trim()
    if (!gameId) return { error: '缺少 gameId', tasks: [] }
    if (!want) return { error: '缺少 spec', tasks: [] }

    const st = await tavern.getTurnState({ gameId })
    const turn = Number(st?.turn || 0)
    const card = await tavern.getCard({ gameId })
    const { loadCardConfig } = await import('./config.js')
    const config = loadCardConfig(card)
    if (!config?.present || !config?.ok) {
      return { error: '读不到 RubyAnalyzer 配置', reason: config?.reason, tasks: [] }
    }
    const data = cardData(card)
    const book = bookIndex(data)
    const len = L4.cycleLength(config.startupTask, config.tasks)

    // 收集全部任务（含 startup），按指纹匹配
    const all = []
    if (config.startupTask) all.push({ type: 'startup', config: config.startupTask })
    for (const t of config.tasks || []) all.push({ type: 'task_' + t.id, config: t })

    const w = norm(want)

    // 精确匹配优先：displayName > promptKey > outputKey > outputVarName
    let hit = all.find((h) => norm(h.config?.displayName) === w)
    if (!hit) hit = all.find((h) => norm(h.config?.promptKey) === w)
    if (!hit) hit = all.find((h) => norm(h.config?.outputKey) === w)
    if (!hit) hit = all.find((h) => norm(h.config?.outputVarName) === w)
    // 兜底：包含式（卡的 prompt 是自然语言描述，如「海棠的【身体改造状态分析】」）
    if (!hit) {
      hit = all.find((h) => {
        const d = norm(h.config?.displayName)
        const p = norm(h.config?.promptKey)
        return (d && (w.includes(d) || d.includes(w))) || (p && (w.includes(p) || p.includes(w)))
      })
    }

    if (!hit) {
      log('l4-run-task-miss', { gameId, spec: want, candidates: all.map((h) => h.config?.displayName) })
      return { error: '未匹配到任务：' + want, tasks: [] }
    }

    if (hit.config?.enabled === false) {
      return { error: '任务已停用：' + (hit.config?.displayName || want), tasks: [] }
    }

    try {
      const r = await runOne({ gameId, turn, hit, book, config: { ...config, _cycleLength: len }, data })
      const ok = !r?.skipped && !r?.error
      log('l4-run-task', { gameId, spec: want, hit: hit.config?.displayName, ok })
      return {
        turn,
        tasks: [{
          ok,
          name: hit.config?.displayName || want,
          outputKey: hit.config?.outputKey || '',
          outputVar: r?.outputVar || hit.config?.outputVarName || '',
          reason: r?.skipped || r?.error || '',
          chars: r?.outChars || 0,
        }],
      }
    } catch (e) {
      log('l4-run-task-failed', { gameId, spec: want, err: String(e?.message || e) })
      return { error: String(e?.message || e), tasks: [{ ok: false, reason: String(e?.message || e) }] }
    }
  }

  /** 列出全部任务（含位置/启停/输出键/是否已有产出），供面板点选。 */
  async function listTasks({ gameId } = {}) {
    if (!gameId) return { error: '缺少 gameId', tasks: [] }
    const card = await tavern.getCard({ gameId })
    const { loadCardConfig } = await import('./config.js')
    const config = loadCardConfig(card)
    if (!config?.present || !config?.ok) {
      return { error: '读不到 RubyAnalyzer 配置', reason: config?.reason, tasks: [] }
    }
    const out = []
    if (config.startupTask) {
      out.push({
        kind: 'startup',
        id: config.startupTask.id ?? 'startup',
        name: config.startupTask.displayName || '开局分析',
        positions: cfgPositions(config.startupTask, true),
        enabled: config.startupTask.enabled === true,
        outputKey: config.startupTask.outputKey || '',
        outputVar: config.startupTask.outputVarName || '',
        constant: config.startupTask.outputConstant === true,
        selective: config.startupTask.selective === true,
      })
    }
    for (const t of config.tasks || []) {
      out.push({
        kind: 'task',
        id: t.id,
        name: t.displayName || ('任务#' + t.id),
        positions: cfgPositions(t, false),
        enabled: t.enabled === true,
        outputKey: t.outputKey || '',
        outputVar: t.outputVarName || '',
        constant: t.outputConstant === true,
        selective: t.selective === true,
      })
    }
    // 标出谁已经有产出（内存缓存，够用）
    for (const it of out) {
      it.hasOutput = store.has(gameId + '|' + it.outputVar)
    }
    const cycleLength = L4.cycleLength(config.startupTask, config.tasks)
    return { tasks: out, cycleLength, count: out.length }
  }

  function cfgPositions(t, isStartup) {
    const cp = t?.cyclePositions
    if (Array.isArray(cp) && cp.length) return cp.filter((n) => typeof n === 'number')
    if (isStartup) {
      const tf = t?.triggerFloors
      if (Array.isArray(tf) && tf.length) return tf
      return [1]
    }
    const v = t?.cyclePosition || t?.triggerFloor || 0
    return v > 0 ? [v] : []
  }

  /** 按 key 读一份产出（A 方案：给卡内按钮读结果用）。先内存，再持久化。 */
  async function readByKey({ gameId, key: k } = {}) {
    const want = String(k || '').trim()
    if (!gameId || !want) return { content: '' }

    const st = await tavern.getTurnState({ gameId })
    const turn = Number(st?.turn || 0)
    const merged = await loadPersisted(gameId, turn || 0)

    // 直接命中 outputVarName
    let val = merged[want]
    if (!val) {
      // 按 outputKey / title 反查
      const nk = norm(want)
      const keyOf = (x) => norm(x && (x.outputKey || x.title || x.ov))
      for (const [ov, v] of Object.entries(merged)) {
        if (nk === norm(ov) || nk === keyOf(v)) { val = v; break }
      }
    }
    if (!val && store.has(gameId + '|' + want)) val = store.get(gameId + '|' + want)

    const text = typeof val === 'string' ? val : (val && val.text) || ''
    return { key: want, content: String(text || ''), turn }
  }

  /**
   * ⚠️ 宿主的 message.turn 在「反复重生成正文」时会跳号（实测 1/2/7/8/14），
   * 导致周期位置算错、跑了本不该跑的任务。这里不信 turn 字段，
   * 改用「实际 assistant 消息的条数」作为真实轮次。
   *
   * 返回 { raw, seq }：
   *   raw = 宿主给的 turn（可能虚高）
   *   seq = 按实际条数重排后的轮次（1-based，与位置公式配合）
   */
  const turnSeqCache = new Map() // gameId -> { raw, seq, at }
  async function effectiveTurn(gameId, rawTurn) {
    const raw = Number(rawTurn || 0)
    if (!raw) return { raw: 0, seq: 0 }

    // 同 raw 且 30 秒内命中缓存（同一轮内会被调用多次）
    const hit = turnSeqCache.get(gameId)
    if (hit && hit.raw === raw && Date.now() - hit.at < 30000) return hit

    // 拉全部已落定历史，按顺序数 assistant 条数
    let seq = 0
    try {
      if (typeof tavern.getHistory === 'function') {
        const rows = await tavern.getHistory({ gameId, from: 1, to: 99999 })
        if (Array.isArray(rows) && rows.length) {
          // rows 已按 turn 升序；找到 rawTurn 那一项在数组里的位置
          const idx = rows.findIndex((r) => Number(r?.turn) === raw)
          seq = idx >= 0 ? idx + 1 : rows.length
        }
      }
    } catch (e) {
      log('seq-history-failed', { gameId, err: String(e?.message || e) })
    }

    // 拿不到历史就退回 raw（至少不比现在更差）
    if (!seq) seq = raw

    const out = { raw, seq, at: Date.now() }
    turnSeqCache.set(gameId, out)
    if (seq !== raw) {
      log('turn-seq-corrected', { gameId, raw, seq, delta: raw - seq })
    }
    return out
  }

  const norm = (s) => String(s || '').trim().toLowerCase()

  /** 任务 outputVarName → publishOutput 允许的产出名（小写字母数字点下划线连字符，≤64） */
  function outputName(ov) {
    const raw = String(ov || '')
    let s = raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 48)
    // ⚠️ 清洗后为空、或原值含非 ASCII（中文任务名全被吃掉）⇒ 撞名风险
    // DSH 要求 name 匹配 /^[a-z0-9][a-z0-9._-]{0,63}$/，这里用短哈希保证唯一
    if (!s || /[^\x00-\x7f]/.test(raw)) {
      let h = 0
      for (let i = 0; i < raw.length; i++) h = (h * 31 + raw.charCodeAt(i)) >>> 0
      s = (s || 'task') + '-' + h.toString(36).slice(0, 6)
    }
    return s.slice(0, 64) || 'task'
  }

  /**
   * 持久化：**按任务分条存**，每条走 publishOutput（各自独立 owner，各自 64KB 额度）。
   * 旧版是「29 个任务全量合并成一份快照」，会撞 60KB 上限并整批丢弃。
   * 若 publishOutput 不可用，退回旧的合并格式（保底）。
   */
  async function persist(gameId, outputs) {
    const entries = Object.entries(outputs || {})
    if (!entries.length) return

    let st
    try {
      st = await tavern.getTurnState({ gameId })
    } catch (e) {
      log('l6-state-failed', { err: String(e?.message || e) })
      return
    }
    if (!st || !st.turn) return

    const bytes = (o) => Buffer.byteLength(JSON.stringify(o), 'utf8')
    const LIMIT = 60000

    // ── 主路径：逐任务 publishOutput ─────────────────────────
    if (typeof tavern.publishOutput === 'function') {
      let ok = 0
      let skipped = 0
      for (const [ov, v] of entries) {
        const name = outputName(ov)
        const text = String(v?.text || '')
        let unit = { text, at: new Date().toISOString() }
        if (bytes(unit) > LIMIT) {
          unit = { ...unit, text: text.slice(0, 15000) + '\n…（超 64KB 已截断）', trimmed: true }
        }
        if (bytes(unit) > LIMIT) {
          log('l6-task-skip-too-large', { gameId, ov, bytes: bytes(unit) })
          skipped += 1
          continue
        }
        try {
          await tavern.publishOutput({ gameId, turn: st.turn, name, value: unit })
          store.set(key(gameId, ov), { ...v, text: unit.text })
          ok += 1
        } catch (e) {
          log('l6-task-save-failed', { gameId, ov, err: String(e?.message || e) })
          skipped += 1
        }
      }
      log('l6-persisted', {
        gameId, turn: st.turn, mode: 'per-task-output',
        written: ok, skipped, total: entries.length,
      })
      // ⚠️ 冷启动兜底：把「本轮写过哪些任务名」落一份清单，
      // 否则重启后 store 为空 ⇒ loadPersisted 不知道该 readOutput 哪些名字。
      if (ok > 0 && typeof tavern.saveTurnData === 'function' && st.textVersion) {
        try {
          const manifest = entries.map(([ov]) => ({ ov, name: outputName(ov) }))
          const payload = { kind: 'ruby-manifest', turn: st.turn, items: manifest, at: new Date().toISOString() }
          if (bytes(payload) <= LIMIT) {
            await tavern.saveTurnData({ gameId, turn: st.turn, textVersion: st.textVersion, data: payload })
          }
        } catch (e) {
          log('l6-manifest-failed', { gameId, err: String(e?.message || e) })
        }
      }
      if (ok > 0) return
      log('l6-per-task-all-failed', { gameId, turn: st.turn })
    }

    // ── 保底：旧合并格式 ────────────────────────────────────
    if (typeof tavern.saveTurnData !== 'function') return
    try {
      if (!st.textVersion) return
      let merged = {}
      try {
        const prev = await tavern.readTurnData({ gameId, turn: st.turn })
        const prevOut = prev && prev.data && prev.data.outputs
        if (prevOut && typeof prevOut === 'object') merged = { ...prevOut }
      } catch (e) {
        log('l6-merge-read-failed', { err: String(e?.message || e) })
      }
      for (const [ov, v] of entries) {
        merged[ov] = { ...v, text: String(v?.text || '').slice(0, 4000) }
      }
      let payload = { outputs: merged, at: new Date().toISOString(), trimmed: true }
      if (bytes(payload) > LIMIT) {
        log('l6-persist-skip-too-large', { gameId, bytes: bytes(payload) })
        return
      }
      await tavern.saveTurnData({ gameId, turn: st.turn, textVersion: st.textVersion, data: payload })
      log('l6-persist-fallback-merged', { gameId, turn: st.turn, bytes: bytes(payload) })
    } catch (e) {
      log('l6-persist-failed', { gameId, err: String(e?.message || e) })
    }
  }

  /**
   * 读回：三层兜底
   *   ① publishOutput 新格式（逐任务 readOutput）
   *   ② 旧 data.outputs 合并快照
   *   ③ 内存 store
   * 后者不覆盖前者的正文，只补缺失。
   */
  async function loadPersisted(gameId, turn) {
    const collected = {}
    const nameToOv = new Map() // publishOutput 名 → 原始 outputVarName

    // ⓪ 先读 manifest（冷启动唯一可靠来源）
    if (typeof tavern.readTurnData === 'function') {
      try {
        const got = await tavern.readTurnData({ gameId, turn })
        const d = got && got.data
        if (d && d.kind === 'ruby-manifest' && Array.isArray(d.items)) {
          for (const it of d.items) {
            if (it && it.name) nameToOv.set(it.name, it.ov || it.name)
          }
        }
      } catch (e) { /* ignore */ }
    }

    // ① 新格式：先拿旧合并快照里出现过的任务名清单，再逐个 readOutput
    if (typeof tavern.publishOutput !== 'undefined') {
      const names = new Set()
      for (const n of nameToOv.keys()) names.add(n)
      // 从旧格式/索引里找线索
      if (typeof tavern.readTurnData === 'function') {
        try {
          const got = await tavern.readTurnData({ gameId, turn })
          const d = got && got.data
          if (d && d.outputs && typeof d.outputs === 'object') {
            for (const ov of Object.keys(d.outputs)) names.add(outputName(ov))
          }
        } catch (e) { /* ignore */ }
      }
      // 同时把本轮已知的 store 任务也试一遍（最可靠的线索）
      const known = new Set()
      for (const [k] of store) {
        if (k.startsWith(gameId + '|')) known.add(outputName(k.slice(gameId.length + 1)))
      }
      for (const n of known) names.add(n)

      if (typeof tavern.readOutput === 'function') {
        for (const n of names) {
          try {
            const rec = await tavern.readOutput({ gameId, turn, plugin: PLUGIN_ID, name: n })
            // ⚠️ readOutput 语义是「≤turn 的最近一份」，会回溯到更早轮次。
            // RUBY 要的是「本轮的产出」，串轮会把旧分析注入当前正文 ⇒ 必须严格校验。
            if (rec && Number(rec.turn) === Number(turn) &&
                rec.value && typeof rec.value.text === 'string') {
              const ov = nameToOv.get(n) || n
              collected[ov] = { ov, text: rec.value.text, at: rec.value.at, turn: rec.turn }
            } else if (rec && Number(rec.turn) !== Number(turn)) {
              log('l5-stale-output-dropped', { gameId, want: turn, got: rec.turn, name: n })
            }
          } catch (e) { /* 单任务读失败不影响其他 */ }
        }
      }
    }

    // ② 旧格式 outputs
    if (typeof tavern.readTurnData === 'function') {
      try {
        const got = await tavern.readTurnData({ gameId, turn })
        const d = got && got.data
        if (d && d.outputs && typeof d.outputs === 'object') {
          for (const [ov, v] of Object.entries(d.outputs)) {
            if (!collected[ov]) collected[ov] = { ov, text: String(v?.text || ''), at: v?.at }
          }
        }
      } catch (e) {
        log('l6-read-failed', { err: String(e?.message || e) })
      }
    }

    // ③ 内存补缺
    for (const [k, v] of store) {
      if (!k.startsWith(gameId + '|')) continue
      const ov = k.slice(gameId.length + 1)
      if (!collected[ov]) collected[ov] = { ...v, ov }
    }

    return collected
  }

  /**
   * 正文后挂「RUBY 分析」卡片。
   * 幂等按内部 AI 给的标准写法：list({gameId,turn}) 里找 kind 相同且 current 的那条，
   * 有就 update，没有才 attach（否则重生成会堆两份，白烧 2000 项额度）。
   */
  async function publishCard({ gameId, turn, ov, title, text }) {
    if (typeof tavern.attach !== 'function') return
    const KIND = 'dsh-ruby-runtime/analysis'
    try {
      const st = await tavern.getTurnState({ gameId })
      const textVersion = st && st.textVersion
      if (!textVersion) return
      const payload = { title: title || ov, text: String(text || '').slice(0, 8000), turn, outputVar: ov }
      let existing = null
      if (typeof tavern.list === 'function') {
        const items = await tavern.list({ gameId, turn })
        existing = (items || []).find((i) => i && i.kind === KIND && i.current &&
          i.data && i.data.outputVar === ov)
      }
      if (existing) {
        await tavern.update(existing.id, { status: 'ready', data: payload })
        log('l7-card-updated', { gameId, turn, ov, id: existing.id })
      } else {
        const r = await tavern.attach({
          gameId, turn, textVersion,
          item: { kind: KIND, status: 'ready', caption: 'RUBY · ' + (title || ov), data: payload },
        })
        log('l7-card-attached', { gameId, turn, ov, id: r && r.id })
      }
    } catch (e) {
      log('l7-card-failed', { gameId, turn, ov, err: String(e?.message || e) })
    }
  }

  /**
   * L5 正解：turnSection 无条件进本轮正文上下文（worldbookEntries 只进候选池，别用）。
   * text 每轮实时求值；单段上限 8000 字（官方文档），超了截断。
   */
  function registerSection() {
    if (typeof tavern.turnSection !== 'function') { log('l5-no-turnsection', {}); return }
    try {
      tavern.turnSection({
        name: 'ruby-output',
        position: 'after',
        text: async ({ gameId, turn }) => {
          if (!gameId) return ''
          const merged = await loadPersisted(gameId, turn || 0)
          const items = []
          for (const v of Object.keys(merged)) {
            const val = merged[v]
            const text = typeof val === 'string' ? val : (val && val.text) || ''
            if (!text) continue
            const meta = outMeta.get(gameId + '|' + v) || {}
            const keys = [meta.outputKey, val && val.outputKey, meta.title, val && val.title]
              .concat(String(meta.extraKeys || '').split(','))
              .map((s) => String(s || '').trim()).filter(Boolean)
            items.push({
              v, text, keys,
              at: (val && typeof val === 'object' && val.turn) || 0,
              title: meta.title || (val && val.title) || v,
              constant: meta.constant !== false,
              selective: meta.selective === true,
            })
          }
          if (!items.length) return ''

          // 仅当存在「绿灯任务」（constant=false && selective=true）才需要读上一轮正文
          const needFilter = items.some((it) => it.constant === false && it.selective === true)
          let prevText = ''
          if (needFilter) {
            const prev = (Number(turn) || 0) - 1   // turnSection 的 turn = 即将生成的这一轮
            if (prev >= 1) {                        // positiveTurn 在 <1 时会抛错
              try {
                const rows = await tavern.getHistory({ gameId, from: prev, to: prev })
                prevText = (rows && rows[0] && (rows[0].text || rows[0].rawText)) || ''
              } catch (e) { log('l5-history-failed', { err: String(e?.message || e) }) }
            }
          }

          // constant 优先于 selective；两者都 false ⇒ 不注入
          const active = items.filter((it) => {
            if (it.constant) return true
            if (it.selective) return it.keys.some((k) => prevText.indexOf(k) >= 0)
            return false
          })
          if (!active.length) return ''

          // 预算：每条保底 500 → 剩余按「新任务优先」分配 → 单条上限 1500 → 总 7800
          const TOTAL = 7800, FLOOR = 500, CAP = 1500
          active.sort((a, b) => (b.at || 0) - (a.at || 0))
          const headLen = (it) => ('【' + it.title + '】\n').length
          const wrapper = '<ruby_output>\n\n</ruby_output>'.length + active.length * 2
          let budget = TOTAL - wrapper - active.reduce((s, it) => s + headLen(it), 0)
          if (budget < active.length * 120) budget = active.length * 120
          const alloc = active.map(() => 0)
          // 第一轮：保底
          for (let i = 0; i < active.length; i++) {
            const give = Math.min(FLOOR, active[i].text.length, Math.floor(budget / (active.length - i)))
            alloc[i] = Math.max(0, give)
            budget -= alloc[i]
          }
          // 第二轮：剩余按顺序补到 CAP
          for (let i = 0; i < active.length && budget > 0; i++) {
            const room = Math.min(CAP, active[i].text.length) - alloc[i]
            if (room <= 0) continue
            const give = Math.min(room, budget)
            alloc[i] += give
            budget -= give
          }
          const parts = []
          for (let i = 0; i < active.length; i++) {
            if (alloc[i] < 60) continue
            const t = active[i].text
            const body = t.length > alloc[i] ? t.slice(0, alloc[i]) + '…' : t
            parts.push('【' + active[i].title + '】\n' + body)
          }
          if (!parts.length) return ''
          return '<ruby_output>\n' + parts.join('\n\n') + '\n</ruby_output>'
        },
      })
      log('l5-turnsection-registered', { ok: true, persist: typeof tavern.saveTurnData === 'function' })
    } catch (e) {
      log('l5-turnsection-failed', { err: String(e?.message || e) })
    }
  }

  registerMember()
  registerPool()
  registerSection()

  return { onSettled, runManual, runByPrompt, readByKey, listTasks, store, outMeta, registerPool, registerSection, registerMember }
}
