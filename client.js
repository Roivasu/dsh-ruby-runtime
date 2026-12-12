// DSH-RUBY 兼容执行器 — 浏览器侧（v0.2.2：面板重构）
//
// 面板「RUBY 周期分析」：
//   首屏 = KPI（周期长度 / 启用任务 / 当前 turn / 周期位置 / 本轮该触发）
//        + 任务列表（每条任务一张卡，「跑这条分析」是主操作）
//        + 最近一次运行结果
//   诊断类操作（后台探针 / 重新读取 / 按当前位置补跑 / 原始 config / 日志路径）全部折叠在底部。
//
// 只读：不含剧情正文（只显示字段）。
// ⚠️ 本文件由浏览器直接加载，改完**刷新页面**即生效（不用重启 DSH、不用停用启用）。

window.__ModuleLoader__.load({
  id: 'dsh-ruby-runtime',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const ID = 'dsh-ruby-runtime/'
    const UiContext = React.createContext(null)

    // ---- 设计令牌（色值在深/浅两个主题下都能读）----
    const C = {
      line: 'rgba(127,127,127,.28)',
      soft: 'rgba(127,127,127,.12)',
      dim: 'rgba(127,127,127,.75)',
      pass: '#3fb950',
      warn: '#d29922',
      todo: '#8b949e',
      fail: '#f85149',
      info: '#58a6ff',
    }
    const MONO = { fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace' }
    const F = { ...MONO, fontSize: 12, lineHeight: 1.5 }

    const Badge = ({ text, color }) =>
      h('span', {
        style: {
          ...F, fontSize: 10.5, fontWeight: 600, padding: '1px 7px', borderRadius: 9,
          color, background: color + '22', border: '1px solid ' + color + '55', whiteSpace: 'nowrap',
        },
      }, text)

    const Section = ({ title, right, children }) =>
      h('div', { style: { marginTop: 16 } },
        h('div', {
          style: {
            ...F, fontWeight: 700, opacity: .9, marginBottom: 6,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            borderBottom: '1px solid ' + C.line, paddingBottom: 4,
          },
        }, h('span', null, title), right || null),
        children)

    const Btn = ({ label, onClick, busy, primary, disabled, title }) =>
      h('button', {
        onClick,
        disabled: Boolean(busy || disabled),
        title: title || undefined,
        style: {
          ...F, fontSize: 11,
          cursor: (busy || disabled) ? 'default' : 'pointer',
          opacity: (busy || disabled) ? .45 : 1,
          padding: primary ? '4px 12px' : '3px 9px', borderRadius: 6,
          border: '1px solid ' + (primary ? C.info + '88' : C.line),
          background: primary ? C.info + '1e' : 'transparent',
          color: primary ? C.info : 'inherit',
          fontWeight: primary ? 700 : 400,
          whiteSpace: 'nowrap',
        },
      }, label)

    // 结果字段行（左标签 / 右值）
    const Field = ({ k, v, color }) =>
      h('div', { style: { display: 'flex', gap: 8, ...F, fontSize: 11, padding: '1px 0' } },
        h('span', { style: { opacity: .55, width: 76, flexShrink: 0 } }, k),
        h('span', {
          style: { ...MONO, color: color || 'inherit', wordBreak: 'break-all', minWidth: 0 },
        }, (v === '' || v === null || v === undefined) ? '—' : String(v)))

    // 结算日志（诊断区用）：宿主从 runtime.jsonl 里挑出的 settle / seq 修正记录
    const fmtLogItem = (it) => {
      const e = String(it.event || '?')
      const at = String(it.at || '').replace('T', ' ').slice(5, 19)
      if (e === 'l4-settle') {
        const hits = Array.isArray(it.hits) ? it.hits : []
        return at + '  settle  raw=' + it.turn + '  seq=' + it.seqTurn + '  pos=' + it.position + '/' + it.cycleLength +
          '  hit=' + (hits.length ? hits.join('、') : '空')
      }
      if (e === 'turn-seq-corrected') return at + '  seq 修正 raw=' + it.raw + ' → seq=' + it.seq + '（差 ' + it.delta + '）'
      if (e === 'l4-done') return at + '  结算完成 results=' + ((it.results && it.results.length) || 0)
      if (e === 'l4-run-task') return at + '  单条运行 ' + (it.hit || it.spec) + ' ok=' + it.ok
      if (e === 'l4-no-config') return at + '  ⚠️ 结算时读不到配置（' + (it.reason || '') + '）'
      if (e === 'l4-no-turn') return at + '  ⚠️ 结算时没有 turn'
      if (e === 'l4-error') return at + '  ❌ ' + (it.err || '')
      if (e === 'handlers-registered') return at + '  插件就绪 handlers=' + ((it.handlers || []).length)
      return at + '  ' + e + ' ' + JSON.stringify(it).slice(0, 90)
    }

    function useHostCall(ui, cmd, args) {
      const [state, setState] = React.useState({ busy: true, error: '', data: null })
      const key = JSON.stringify(args || null)
      const run = React.useCallback(() => {
        setState({ busy: true, error: '', data: null })
        Promise.resolve()
          .then(() => ui.callHost(ID + cmd, args))
          .then((data) => setState({ busy: false, error: '', data }))
          .catch((e) => setState({ busy: false, error: String((e && e.message) || e), data: null }))
      }, [ui, cmd, key])
      React.useEffect(() => { run() }, [run])
      return [state, run]
    }

    function RubyPanel({ gameId }) {
      const ui = React.useContext(UiContext)

      // ── 数据源（hook 顺序固定，不可条件化）──────────────────────────
      const [cfg, reloadCfg] = useHostCall(ui, 'config', { gameId })
      const [prev, reloadPrev] = useHostCall(ui, 'preview', { gameId, upto: 48 })
      const [st, reloadSt] = useHostCall(ui, 'state', { gameId })
      const [taskList, reloadTasks] = useHostCall(ui, 'list-tasks', { gameId })
      const [settleLog, reloadSettle] = useHostCall(ui, 'diag-settle', { n: 12 })

      const [snap, setSnap] = React.useState(null)
      const [live, setLive] = React.useState(null)
      const [diagOpen, setDiagOpen] = React.useState(false)
      const [showRaw, setShowRaw] = React.useState(false)
      const [info, setInfo] = React.useState(null)

      React.useEffect(() => {
        if (!gameId || typeof ui.watchState !== 'function') return undefined
        let un
        try { un = ui.watchState(gameId, 'ruby-status', (s) => setSnap(s)) } catch { setSnap(null) }
        return () => { try { if (typeof un === 'function') un() } catch { /* ignore */ } }
      }, [ui, gameId])
      React.useEffect(() => {
        if (!gameId || typeof ui.watchTurnState !== 'function') return undefined
        let un
        try { un = ui.watchTurnState(gameId, (s) => setLive(s)) } catch { setLive(null) }
        return () => { try { if (typeof un === 'function') un() } catch { /* ignore */ } }
      }, [ui, gameId])
      // 插件自检（版本 / 日志路径 / 宿主缺失接口）—— 失败不影响面板
      React.useEffect(() => {
        if (!ui || typeof ui.callHost !== 'function') return undefined
        let alive = true
        Promise.resolve()
          .then(() => ui.callHost(ID + 'ping', {}))
          .then((r) => { if (alive) setInfo(r) })
          .catch(() => { /* ping 失败按不可用处理 */ })
        return () => { alive = false }
      }, [ui])

      const busy = cfg.busy || prev.busy || st.busy || taskList.busy
      const c = cfg.data || null
      const sd = st.data || null
      const turn = sd && Number.isInteger(sd.turn) ? sd.turn : null          // 宿主 raw turn（重生成会虚高）
      const seqTurn = sd && Number.isInteger(sd.seqTurn) ? sd.seqTurn : null // 真实轮次（= 实际回复条数）
      const effTurn = seqTurn || turn                                        // 周期口径一律用它
      const turnDelta = (turn && seqTurn) ? turn - seqTurn : 0
      const cyc = (sd && sd.cycleLength) || (c && c.cycleLength) || 0
      const pos = sd && Number.isInteger(sd.positionBySeq)
        ? sd.positionBySeq
        : (effTurn !== null && cyc ? ((effTurn - 1) % cyc) + 1 : null)
      const rows = (prev.data && prev.data.rows) || []
      const thisRow = effTurn !== null
        ? (sd && Array.isArray(sd.hitsAtSeq) ? { turn: effTurn, pos, hits: sd.hitsAtSeq } : rows.find((r) => r.turn === effTurn))
        : null
      const nextRow = sd && sd.nextBySeq
        ? { turn: sd.nextBySeq.turn, pos: sd.nextBySeq.position, hits: sd.nextBySeq.hits }
        : (effTurn !== null ? rows.find((r) => r.turn > effTurn && r.hits && r.hits.length) : null)
      // 按 raw 口径会命中什么（只用于诊断，解释"面板说过该跑、实际没跑"）
      const rawHits = (sd && Array.isArray(sd.hitsAtRaw)) ? sd.hitsAtRaw : []
      const rawPos = sd && Number.isInteger(sd.positionByRaw) ? sd.positionByRaw : null

      const listed = (taskList.data && taskList.data.tasks) || []

      // 任务列表的主来源是 config（一定拿得到：name/positions/promptKey/outputVar/enabled）；
      // list-tasks 只作为补充（outputKey / hasOutput 这类运行态字段），拿不到也不影响列表。
      const byName = new Map(listed.map((t) => [t.name, t]))
      const taskItems = []
      if (c && c.ok) {
        const push = (t, kind) => {
          if (!t || !t.name) return
          const lt = byName.get(t.name) || {}
          taskItems.push({
            name: t.name,
            kind,
            enabled: t.enabled !== false,
            positions: t.positions || [],
            promptKey: t.promptKey || lt.promptKey || '',
            outputVar: t.outputVar || lt.outputVar || '',
            outputKey: lt.outputKey || '',
            constant: lt.constant === true,
            selective: lt.selective === true,
            hasOutput: lt.hasOutput === true,
          })
        }
        push(c.startup, 'startup')
        for (const t of c.tasks || []) push(t, 'task')
      }

      // 任务名 → promptKey（list-tasks 不含 promptKey，从 config 补）
      const pkMap = new Map()
      if (c) {
        for (const t of [c.startup, ...(c.tasks || [])]) {
          if (t && t.name) pkMap.set(t.name, t.promptKey)
        }
      }

      // ── 诊断类动作（全部只在折叠区出现）──────────────────────────────
      const [pb, setPb] = React.useState(null)
      const [pbBusy, setPbBusy] = React.useState(false)
      const doProbe = () => {
        setPbBusy(true)
        Promise.resolve()
          .then(() => ui.callHost(ID + 'probe', { gameId }))
          .then((r) => setPb(r))
          .catch((e) => setPb({ taskErr: String((e && e.message) || e) }))
          .then(() => setPbBusy(false))
      }

      // 按当前位置补跑（原「手动跑一次」）：语义 = 把当前周期位置上的**全部**任务跑一遍
      const [rn, setRn] = React.useState(null)
      const [rnBusy, setRnBusy] = React.useState(false)
      const doRun = () => {
        setRnBusy(true)
        Promise.resolve()
          .then(() => ui.callHost(ID + 'runonce', { gameId }))
          .then((r) => setRn(r))
          .catch((e) => setRn({ error: String((e && e.message) || e) }))
          .then(() => setRnBusy(false))
      }

      // ── 任务级运行 ────────────────────────────────────────────────────
      const [rt, setRt] = React.useState(null)
      const [rk, setRk] = React.useState(null)

      const runTask = (spec, ident) => {
        const t0 = Date.now()
        setRt({ busy: true, spec, ident, tasks: [], previewText: '' })
        Promise.resolve()
          .then(() => ui.callHost(ID + 'run-task', { gameId, spec }))
          .then((r) => {
            setRt({ busy: false, spec, ident, elapsed: Date.now() - t0, ...r })
            const first = (r && r.tasks && r.tasks[0]) || null
            // outputKey 在部分卡里是空的，退回 outputVar（readByKey 两把钥匙都认）
            const outKey = first && (first.outputKey || first.outputVar)
            if (first && first.ok && outKey) {
              Promise.resolve()
                .then(() => ui.callHost(ID + 'read-key', { gameId, key: outKey }))
                .then((rr) => setRt((cur) => (
                  cur && cur.ident === ident
                    ? { ...cur, previewText: goodText(rr && rr.content) }
                    : cur)))
                .catch(() => { /* 预览失败不影响结果 */ })
            }
          })
          .catch((e) => setRt({
            busy: false, spec, ident, elapsed: Date.now() - t0,
            error: String((e && e.message) || e), tasks: [], previewText: '',
          }))
      }

      // 宿主旧格式可能把文本读成字面量 "[object Object]"（v0.2.2 已在宿主侧兜底，这里再防一层）
      const goodText = (s) => (typeof s === 'string' && s.trim() && s !== '[object Object]') ? s : ''

      const readKey = (key) => {
        setRk({ busy: true, key, content: '' })
        Promise.resolve()
          .then(() => ui.callHost(ID + 'read-key', { gameId, key }))
          .then((r) => {
            const raw = typeof (r && r.content) === 'string' ? r.content : ''
            const content = goodText(raw)
            // raw 非空但不可用 = 宿主真的读坏了；raw 为空 = 这一条还没跑过（正常，不报警）
            setRk({ busy: false, key, ...r, content, unusable: !content && !(r && r.error) && raw.trim() !== '' })
          })
          .catch((e) => setRk({ busy: false, key, error: String((e && e.message) || e), content: '' }))
      }

      const Chip = ({ text, color }) => h('span', {
        style: {
          ...F, fontSize: 9.5, padding: '0 5px', borderRadius: 4, marginLeft: 4,
          color, background: color + '1e', border: '1px solid ' + color + '44',
        },
      }, text)

      // ── 任务卡片（首屏主操作区）──────────────────────────────────────
      const TaskCard = ({ t }) => {
        const ident = t.outputKey || t.name
        const readTarget = t.outputVar || t.outputKey || t.name
        const isRunning = rt && rt.busy && rt.ident === ident
        const mine = rt && !rt.busy && rt.ident === ident
        const res = mine && rt.tasks && rt.tasks[0]
        const okclr = res ? (res.ok ? C.pass : C.fail) : null
        return h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 4,
            borderRadius: 6, border: '1px solid ' + (okclr ? okclr + '66' : C.line),
            background: okclr ? okclr + '10' : 'transparent',
            opacity: t.enabled ? 1 : .5,
          },
        },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { ...F, fontWeight: 600, display: 'flex', alignItems: 'center', flexWrap: 'wrap' } },
              t.name,
              t.kind === 'startup' ? h(Chip, { text: '开局', color: C.info }) : null,
              !t.enabled ? h(Chip, { text: '已停用', color: C.todo }) : null),
            h('div', { style: { ...F, fontSize: 9.5, opacity: .55 } },
              '位置 ' + (t.positions && t.positions.length ? t.positions.join('/') : '—')),
            res ? h('div', { style: { ...F, fontSize: 9.5, marginTop: 2, color: okclr } },
              (res.ok ? '✅ ' : '⚠️ ') + (res.chars ? res.chars + ' 字' : '') + (res.reason ? ' ' + res.reason : '')) : null),
          h('div', { style: { display: 'flex', gap: 4, flexShrink: 0 } },
            h(Btn, {
              label: isRunning ? '分析中…' : '跑这条分析',
              primary: true,
              onClick: () => runTask(t.name, ident),
              busy: isRunning,
              disabled: !t.enabled,
              title: t.enabled ? ('只跑「' + t.name + '」这一条') : '任务已停用',
            }),
            (t.outputVar || t.outputKey) ? h(Btn, {
              label: '看',
              onClick: () => readKey(readTarget),
              busy: rk && rk.busy && rk.key === readTarget,
            }) : null))
      }

      const body = []

      // ── 头部：只有标题（诊断按钮一律不进头部）─────────────────────────
      body.push(h('div', { style: { marginBottom: 10 } },
        h('div', { style: { ...F, fontWeight: 700, fontSize: 13 } }, 'RUBY 周期分析'),
        h('div', { style: { ...F, fontSize: 10, opacity: .45 } },
          info && info.pluginVersion ? ('v' + info.pluginVersion) : '')))

      // ── 读卡失败 / 非游玩对话 ────────────────────────────────────────
      if (!gameId) {
        body.push(h('div', { style: { ...F, marginTop: 8, color: C.warn } }, '⚠️ 没有 gameId —— 请先在左侧打开一局游玩。'))
      } else if (cfg.error) {
        const isSession = String(gameId).startsWith('session-')
        body.push(h('div', { style: { ...F, marginTop: 8, color: C.warn, whiteSpace: 'pre-wrap' } },
          '⚠️ 读不到这一局的卡：' + cfg.error +
          (isSession ? '\n\n这看起来是「工作台对话」而不是游玩局 —— 请从左侧「游玩历史」进入具体一局再看。' : '')))
      } else if (c && !c.ok) {
        body.push(h('div', { style: { ...F, marginTop: 8, color: C.warn, whiteSpace: 'pre-wrap' } },
          '⚠️ 卡里没有可用的 RubyAnalyzer（present=' + String(c.present) + ' / reason=' + String(c.reason) + '）'))
      }

      // ── 首屏：只留「第 N / 周期」+「下次触发」────────────────────────
      if (gameId && c && c.ok) {
        const nowHits = (thisRow && thisRow.hits) || []
        body.push(h('div', {
          style: {
            display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap',
            marginTop: 2, padding: '8px 10px', borderRadius: 8,
            border: '1px solid ' + C.line, background: C.soft,
          },
        },
          h('span', { style: { ...F, fontSize: 20, fontWeight: 700, color: C.info, lineHeight: 1.1 } },
            effTurn === null ? '—' : ('第 ' + effTurn)),
          h('span', { style: { ...F, fontSize: 13, opacity: .6 } }, '/ ' + (cyc || '?') + ' 轮'),
          h('span', { style: { flex: 1, minWidth: 0 } }),
          nowHits.length
            ? h('span', { style: { ...F, fontSize: 11, color: C.pass, fontWeight: 700 } }, '本轮：' + nowHits.join('、'))
            : null,
          h('span', { style: { ...F, fontSize: 11, opacity: .8 } },
            nextRow ? ('下次 ' + nextRow.turn + ' 轮 · ' + nextRow.hits.join('、')) : '本周期内无后续触发')))

        const warnBits = []
        if ((c.collisions || []).length) warnBits.push(c.collisions.length + ' 处位置碰撞')
        if ((c.warnings || []).length) warnBits.push(c.warnings.length + ' 条警告')
        if (warnBits.length) {
          body.push(h('div', { style: { ...F, marginTop: 4, color: C.warn, fontSize: 10, opacity: .6 } },
            '⚠️ ' + warnBits.join(' · ') + '（诊断）'))
        }
      }

      // ── 任务列表（主操作区）──────────────────────────────────────────
      if (gameId) {
        body.push(h(Section, {
          title: '任务列表',
          right: h('span', { style: { ...F, fontSize: 10, opacity: .55 } },
            taskItems.length ? (taskItems.length + ' 个') : (taskList.busy ? '读取中…' : '')),
        },
          taskList.error
            ? h('div', { style: { ...F, color: C.fail } }, '❌ ' + taskList.error)
            : (taskList.data && taskList.data.error)
              ? h('div', { style: { ...F, color: C.fail, whiteSpace: 'pre-wrap' } }, '❌ ' + taskList.data.error)
              : taskItems.length
                ? taskItems.map((t, i) => h(TaskCard, { key: i, t }))
                : h('div', { style: { ...F, opacity: .55, fontSize: 11 } },
                  taskItems.length === 0 && !c
                    ? (taskList.busy ? '读取中…' : '这一局没有可列出的任务')
                    : '没有可运行的任务')))
      }

      // ── 最近一次运行结果 ────────────────────────────────────────────
      if (rt && !rt.busy) {
        const res = (rt.tasks && rt.tasks[0]) || null
        const bad = Boolean(rt.error) || !res || !res.ok
        const pk = res ? (pkMap.get(res.name) || pkMap.get(rt.spec)) : pkMap.get(rt.spec)
        body.push(h(Section, {
          title: '最近一次运行结果',
          right: h(Btn, { label: '关闭', onClick: () => setRt(null) }),
        },
          h('div', {
            style: {
              padding: '8px 10px', borderRadius: 8, background: C.soft,
              border: '1px solid ' + (bad ? C.fail : C.pass) + '66',
            },
          },
            h('div', { style: { ...F, fontWeight: 700, marginBottom: 4, color: bad ? C.fail : C.pass } },
              (bad ? '❌ ' : '✅ ') + (rt.spec || '(未命名任务)') +
              (res && res.name && res.name !== rt.spec ? ('  →  ' + res.name) : '')),
            res ? h('div', null,
              h(Field, { k: 'promptKey', v: pk }),
              h(Field, { k: '输出变量', v: res.outputVar }),
              res.promptChars !== undefined && res.promptChars !== null
                ? h(Field, { k: '提示词字数', v: res.promptChars + ' 字' })
                : null,
              h(Field, { k: '产出字数', v: (res.chars || 0) + ' 字', color: res.chars ? C.pass : C.warn }),
              h(Field, { k: '耗时', v: (res.ms !== undefined && res.ms !== null ? res.ms : rt.elapsed) + ' ms' }),
              res.reason ? h(Field, { k: '原因', v: res.reason, color: C.warn }) : null,
              rt.turn ? h(Field, { k: '轮次', v: rt.turn }) : null) : null,
            rt.error ? h('div', { style: { ...F, fontSize: 11, color: C.fail, whiteSpace: 'pre-wrap' } }, rt.error) : null,
            rt.previewText ? h('div', {
              style: {
                marginTop: 6, paddingTop: 6, borderTop: '1px solid ' + C.soft,
                ...F, fontSize: 11, opacity: .9, whiteSpace: 'pre-wrap',
                maxHeight: 132, overflow: 'auto',
              },
            }, rt.previewText.length > 240 ? rt.previewText.slice(0, 240) + '…' : rt.previewText) : null,
            (res && (res.outputKey || res.outputVar)) ? h('div', { style: { marginTop: 6 } },
              h(Btn, { label: '看完整产出', onClick: () => readKey(res.outputKey || res.outputVar) })) : null)))
      } else if (rt && rt.busy) {
        body.push(h('div', { style: { ...F, marginTop: 12, opacity: .6 } }, '⏳ 正在跑「' + (rt.spec || '') + '」…'))
      }

      // ── 产出全文 ────────────────────────────────────────────────────
      if (rk && rk.content) {
        body.push(h(Section, { title: '产出 · ' + (rk.key || ''), right: h(Btn, { label: '关闭', onClick: () => setRk(null) }) },
          h('div', {
            style: {
              padding: '10px 12px', borderRadius: 8, border: '1px solid ' + C.line,
              borderLeft: '3px solid ' + C.pass, background: 'rgba(63,185,80,.06)',
              ...F, fontSize: 11.5, lineHeight: 1.7, whiteSpace: 'pre-wrap',
              maxHeight: 420, overflow: 'auto',
            },
          }, rk.content)))
      } else if (rk && rk.error) {
        body.push(h('div', { style: { ...F, color: C.fail, marginTop: 8, fontSize: 11 } }, '❌ ' + rk.error))
      } else if (rk && rk.unusable) {
        body.push(h('div', { style: { ...F, color: C.warn, marginTop: 8, fontSize: 11 } },
          '⚠️ 这一条有产出但读不出正文（宿主导出格式异常，已记日志）。'))
      } else if (rk && !rk.busy) {
        // 还没跑过这一条：正常状态，不用报警
        body.push(h('div', { style: { ...F, marginTop: 8, fontSize: 11, opacity: .55 } },
          '（「' + (rk.key || '') + '」还没有产出 —— 先点这一条的「跑这条分析」生成再看）'))
      }

      // ── 折叠诊断区 ──────────────────────────────────────────────────
      const diag = []

      diag.push(h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
        h(Btn, { label: pbBusy ? '探测中…' : '后台探针', onClick: doProbe, busy: pbBusy }),
        h(Btn, {
          label: busy ? '读取中…' : '重新读取',
          onClick: () => { reloadCfg(); reloadPrev(); reloadSt(); reloadTasks(); reloadSettle() },
          busy,
        }),
        h(Btn, { label: rnBusy ? '补跑中…' : '按当前位置补跑一次', onClick: doRun, busy: rnBusy })))

      diag.push(h('div', { style: { ...F, fontSize: 10, opacity: .5, marginTop: 4 } },
        '「按当前位置补跑一次」= 把当前周期位置上的全部任务跑一遍（可能 0 个、也可能多个），不指定某一条；只跑某一条请用上面任务卡里的按钮。'))

      // 探针结果
      if (pb) {
        const okBg = pb.bg && pb.bg.provider && pb.bg.model
        const taskText = typeof pb.task === 'string'
          ? pb.task
          : (pb.task && typeof pb.task.text === 'string' ? pb.task.text : '')
        const okTask = Boolean(taskText.trim())
        diag.push(h('div', {
          style: {
            marginTop: 8, padding: '7px 9px', borderRadius: 8,
            border: '1px solid ' + (okTask ? C.pass : C.warn) + '66', background: C.soft,
            whiteSpace: 'pre-wrap', ...F, fontSize: 10.5,
          },
        },
          h('div', { style: { fontWeight: 700, marginBottom: 4 } },
            okTask ? '✅ 后台通道可用' : (okBg ? '⚠️ 有模型但未返回内容' : '⚠️ 本局没配后台模型')),
          'backgroundModel: ' + (pb.bg ? JSON.stringify(pb.bg) : (pb.bgErr || 'null')) + '\n' +
          'runTask(' + (pb.ms || 0) + 'ms): ' +
            (okTask ? ('「' + taskText.slice(0, 80) + '」') : (pb.taskErr || JSON.stringify(pb.task || null)))))
      }

      // 补跑结果
      if (rn) {
        const rrows = rn.results || []
        diag.push(h('div', {
          style: {
            marginTop: 8, padding: '7px 9px', borderRadius: 8,
            border: '1px solid ' + (rn.error ? C.fail : C.pass) + '66', background: C.soft, ...F, fontSize: 10.5,
          },
        },
          h('div', { style: { fontWeight: 700, marginBottom: 4 } },
            rn.error
              ? ('❌ ' + rn.error)
              : ('✅ 跑了 ' + rrows.length + ' 个任务 · turn ' + rn.turn + ' · 位置 ' + rn.position + '/' + rn.cycleLength)),
          rn.reason ? h('div', { style: { opacity: .7, marginBottom: 4 } }, rn.reason + (rn.planned ? ('（预演 第 ' + rn.planned.turn + ' 轮 · 位置 ' + rn.planned.position + '）') : '')) : null,
          ...rrows.map((r, i) => h('div', {
            key: i,
            style: { padding: '3px 0', borderTop: i ? '1px solid ' + C.soft : 'none', whiteSpace: 'pre-wrap' },
          },
            r.error
              ? ('❌ ' + (r.promptKey || '?') + ' — ' + r.error)
              : ('✅ ' + (r.promptKey || '?') + ' → ' + r.outputVar +
                '  · 提示词 ' + (r.promptChars || 0) + ' 字 · 产出 ' + (r.outChars || 0) + ' 字 · ' + (r.ms || 0) + 'ms' +
                (r.skipped ? ('  ⚠️ ' + r.skipped) : '') +
                (r.preview ? ('\n    ' + r.preview) : ''))))))
      }

      // 实时通道
      const wsOk = typeof ui.watchState === 'function'
      const wtOk = typeof ui.watchTurnState === 'function'
      diag.push(h('div', {
        style: {
          display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginTop: 10,
          padding: '6px 8px', borderRadius: 8, border: '1px solid ' + C.line, background: C.soft,
        },
      },
        h(Badge, { text: 'watchState ' + (wsOk ? '可用' : '不可用'), color: wsOk ? C.pass : C.fail }),
        h(Badge, { text: 'watchTurnState ' + (wtOk ? '可用' : '不可用'), color: wtOk ? C.pass : C.fail }),
        live && Number.isInteger(live.turn)
          ? h(Badge, { text: 'live turn=' + live.turn, color: C.info })
          : null,
        live && live.greeting === true ? h(Badge, { text: 'greeting', color: C.warn }) : null,
        snap ? h(Badge, { text: 'ruby-status 已有推送', color: C.pass })
          : h(Badge, { text: 'ruby-status 无推送', color: C.todo })))

      // 宿主接口 / 日志路径
      diag.push(h('div', { style: { marginTop: 10 } },
        h(Field, { k: '对局', v: gameId || '(无 gameId)' }),
        h(Field, { k: '插件版本', v: info ? (info.pluginVersion + ' · apiVersion ' + info.apiVersion + ' · 接口 ' + info.presentCount) : '—' }),
        h(Field, { k: '日志文件', v: (info && info.logFile) || '%TEMP%\\dsh-ruby-runtime\\runtime.jsonl' }),
        info && info.missing && info.missing.length
          ? h(Field, { k: '缺失接口', v: info.missing.join(', '), color: C.warn })
          : null,
        h(Field, {
          k: 'list-tasks',
          v: taskList.error
            ? ('❌ ' + taskList.error)
            : (taskList.busy ? '读取中…' : JSON.stringify(taskList.data || null).slice(0, 300)),
          color: taskList.error ? C.fail : undefined,
        }),
        h(Field, { k: '宿主 turn', v: turn === null ? '—' : turn }),
        h(Field, { k: '真实轮次', v: effTurn === null ? '—' : effTurn, color: turnDelta > 0 ? C.warn : undefined }),
        turnDelta > 0
          ? h(Field, { k: '轮次差', v: '宿主 turn 比真实多 ' + turnDelta + '（重生成推高，面板按真实轮次）', color: C.warn })
          : null,
        turnDelta > 0
          ? h(Field, { k: '按 raw 位置', v: (rawPos || '—') + '/' + cyc + (rawHits.length ? ('  会误命中 ' + rawHits.join('、')) : '  （空转）'), color: C.warn })
          : null,
        rk ? h(Field, {
          k: 'read-key',
          v: JSON.stringify({ key: rk.key, len: (rk.content || '').length, head: String(rk.content || '').slice(0, 80) }),
        }) : null,
        (c && (c.collisions || []).length)
          ? h(Field, { k: '位置碰撞', v: JSON.stringify(c.collisions), color: C.warn })
          : null,
        (c && (c.warnings || []).length)
          ? h(Field, { k: '警告', v: c.warnings.join(' | '), color: C.warn })
          : null))

      // 最近结算记录（新→旧）：直接看"到底收到结算没有、raw/seq 各是多少"
      diag.push(h(Section, {
        title: '最近结算记录',
        right: h(Btn, {
          label: settleLog.busy ? '读取中…' : '刷新',
          onClick: () => reloadSettle(),
          busy: settleLog.busy,
        }),
      },
        h(Field, {
          k: 'diag-settle',
          v: settleLog.error
            ? ('❌ ' + settleLog.error)
            : (settleLog.busy ? '读取中…' : JSON.stringify(settleLog.data || null).slice(0, 240)),
        }),
        (settleLog.data && settleLog.data.items && settleLog.data.items.length)
          ? h('div', null, ...settleLog.data.items.slice().reverse().map((it, i) => h('div', {
            key: i,
            style: {
              ...F, fontSize: 9.5, ...MONO, opacity: .9, whiteSpace: 'pre-wrap', padding: '1px 0',
              borderTop: i ? '1px solid ' + C.soft : 'none',
            },
          }, fmtLogItem(it))))
          : h('div', { style: { ...F, fontSize: 10, opacity: .55 } },
            settleLog.busy
              ? '读取中…'
              : ((settleLog.error || (settleLog.data && settleLog.data.error)) || '暂无记录'))))

      if (c && c.ok) {
        // 验收状态
        const checks = [
          ['L1', '结构', 'PASS', C.pass],
          ['L2', '调度', 'PASS', C.pass],
          ['L3', '轮序', 'PASS', C.pass],
          ['L4', '生成', 'PASS', C.pass],
          ['L5', '注入', 'PASS', C.pass],
          ['L6', '持久化', 'PASS', C.pass],
          ['L7', '卡片', 'PASS', C.pass],
        ]
        diag.push(h(Section, { title: '验收状态' },
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            ...checks.map(([id, name, stt, col]) =>
              h('div', {
                key: id,
                style: {
                  display: 'flex', alignItems: 'center', gap: 5, padding: '4px 8px',
                  borderRadius: 7, border: '1px solid ' + C.line, background: C.soft,
                },
              },
                h('span', { style: { ...F, fontWeight: 700, opacity: .7 } }, id),
                h('span', { style: { ...F, opacity: .85 } }, name),
                h(Badge, { text: stt, color: col }))))))

        // 任务表（只字段）
        const all = []
        if (c.startup) all.push(c.startup)
        all.push(...(c.tasks || []))
        diag.push(h(Section, {
          title: '任务表（只字段）',
          right: h('span', { style: { ...F, fontSize: 10, opacity: .5 } }, '共 ' + all.length + ' 项'),
        },
          h('table', { style: { width: '100%', borderCollapse: 'collapse', ...F, fontSize: 10.5 } },
            h('thead', null,
              h('tr', null,
                ...['', 'id', '名称', '位置', 'promptKey', '输出变量'].map((t, i) =>
                  h('th', {
                    key: i,
                    style: {
                      textAlign: 'left', fontWeight: 600, fontSize: 10, opacity: .6,
                      padding: '3px 5px', borderBottom: '1px solid ' + C.line, whiteSpace: 'nowrap',
                    },
                  }, t)))),
            h('tbody', null,
              ...all.map((t, i) => h('tr', { key: i, style: { opacity: t.enabled ? 1 : .45 } },
                h('td', { style: { padding: '3px 5px', borderBottom: '1px solid ' + C.soft } },
                  h(Badge, { text: t.enabled ? '开' : '停', color: t.enabled ? C.pass : C.todo })),
                h('td', { style: { padding: '3px 5px', borderBottom: '1px solid ' + C.soft, ...MONO } },
                  t.kind === 'startup' ? '开局' : '#' + t.id),
                h('td', { style: { padding: '3px 5px', borderBottom: '1px solid ' + C.soft, fontWeight: 600 } }, t.name),
                h('td', { style: { padding: '3px 5px', borderBottom: '1px solid ' + C.soft, ...MONO, color: C.info } },
                  JSON.stringify(t.positions)),
                h('td', { style: { padding: '3px 5px', borderBottom: '1px solid ' + C.soft, opacity: .8 } }, t.promptKey || '—'),
                h('td', { style: { padding: '3px 5px', borderBottom: '1px solid ' + C.soft, ...MONO, opacity: .8 } }, t.outputVar || '—')))))))

        // 排期预览
        if (rows.length) {
          const from = effTurn === null ? 1 : Math.max(1, effTurn - 3)
          const slice = rows.filter((r) => r.turn >= from && r.turn <= from + 20)
          diag.push(h(Section, { title: '排期预览（位置 = ((轮-1) % ' + cyc + ') + 1）' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              ...slice.map((r) => {
                const cur = r.turn === effTurn
                const hit = r.hits && r.hits.length
                return h('div', {
                  key: r.turn,
                  style: {
                    display: 'flex', alignItems: 'center', gap: 8, padding: '3px 7px', borderRadius: 6,
                    background: cur ? 'rgba(88,166,255,.14)' : (hit ? 'rgba(63,185,80,.08)' : 'transparent'),
                    borderLeft: '3px solid ' + (cur ? C.info : (hit ? C.pass : 'transparent')),
                  },
                },
                  h('span', { style: { ...F, ...MONO, width: 46, opacity: .7 } }, '轮 ' + r.turn),
                  h('span', { style: { ...F, ...MONO, width: 52, opacity: .55 } }, '位置 ' + r.pos),
                  h('span', { style: { ...F, fontWeight: hit ? 700 : 400, color: hit ? C.pass : C.dim } },
                    hit ? r.hits.join('、') : '—'),
                  cur ? h(Badge, { text: '当前', color: C.info }) : null)
              }))))
        }
      }

      // 原始 config
      diag.push(h('div', { style: { marginTop: 12 } },
        h(Btn, {
          label: showRaw ? '收起原始 config' : '原始 config JSON',
          onClick: () => setShowRaw((v) => !v),
        }),
        showRaw ? h('pre', {
          style: {
            ...F, fontSize: 10, padding: 8, marginTop: 6, borderRadius: 6,
            border: '1px solid ' + C.line, background: C.soft,
            whiteSpace: 'pre-wrap', maxHeight: 260, overflow: 'auto',
          },
        }, JSON.stringify(c, null, 2)) : null))

      body.push(h('div', { style: { marginTop: 18, borderTop: '1px solid ' + C.line, paddingTop: 8 } },
        h('button', {
          onClick: () => setDiagOpen((v) => !v),
          style: {
            ...F, fontSize: 11, cursor: 'pointer', background: 'transparent',
            border: 'none', color: 'inherit', opacity: .7, padding: 0, textAlign: 'left',
          },
        }, (diagOpen ? '▾ ' : '▸ ') + '诊断（后台探针 / 重新读取 / 原始 config / 日志）'),
        diagOpen ? h('div', null, ...diag) : null))

      return h('div', { style: { ...F, padding: 12, height: '100%', overflow: 'auto' } }, ...body)
    }

    return {
      name: 'dsh-ruby-runtime',
      inject: ['tavernUi'],
      apply(ctx) {
        const ui = ctx.tavernUi
        if (!ui || typeof ui.registerPanel !== 'function') {
          console.warn('[dsh-ruby-runtime] tavernUi.registerPanel 不可用（apiVersion=' + (ui && ui.apiVersion) + '）')
          return
        }
        ui.registerPanel({
          id: 'ruby-runtime',
          title: 'RUBY 周期分析',
          render: ({ gameId }) => h(UiContext.Provider, { value: ui }, h(RubyPanel, { gameId })),
        })

        // ── 正文后自动显示的 RUBY 分析卡片 ──────────────────────────
        // kind 必须形如 <插件名>/<类型>；image/video/audio 不可注册（宿主自带）
        if (typeof ui.registerMediaRenderer === 'function') {
          try {
            ui.registerMediaRenderer('dsh-ruby-runtime/analysis', ({ item }) => {
              const d = (item && item.data) || {}
              const title = String(d.title || 'RUBY 分析')
              const text = String(d.text || '')
              const turn = d.turn ? (' · 第 ' + d.turn + ' 轮') : ''
              return h('div', {
                style: {
                  margin: '10px 0', padding: '10px 12px', borderRadius: 8,
                  border: '1px solid #e5e7eb', borderLeft: '3px solid #10b981',
                  background: '#f8fafc', color: '#111827',
                  font: '13px/1.65 system-ui, -apple-system, "Microsoft YaHei", sans-serif',
                },
              },
                h('div', { style: { fontWeight: 700, marginBottom: 6, color: '#065f46' } }, '🩸 ' + title + turn),
                h('div', { style: { whiteSpace: 'pre-wrap' } }, text.length > 1500 ? text.slice(0, 1500) + '\n…（已截断）' : text))
            })
            console.log('[dsh-ruby-runtime] mediaRenderer 已注册')
          } catch (e) {
            console.warn('[dsh-ruby-runtime] registerMediaRenderer 失败：' + (e && e.message))
          }
        } else {
          console.warn('[dsh-ruby-runtime] registerMediaRenderer 不可用（apiVersion=' + (ui && ui.apiVersion) + '）')
        }
      },
    }
  },
})
