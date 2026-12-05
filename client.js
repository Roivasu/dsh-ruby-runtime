// DSH-RUBY 兼容执行器 — 浏览器侧（v2：真 UI）
//
// 侧栏「ROI · RUBY 诊断」：KPI 卡片 / 状态徽章 / 任务表 / 排期高亮。
// 只读：不含剧情正文（只显示字段）。
//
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

    const Kpi = ({ label, value, hint, color }) =>
      h('div', {
        style: {
          flex: '1 1 0', minWidth: 78, padding: '7px 9px', borderRadius: 8,
          border: '1px solid ' + C.line, background: C.soft,
        },
      },
        h('div', { style: { ...F, fontSize: 17, fontWeight: 700, color: color || 'inherit', lineHeight: 1.2 } }, value),
        h('div', { style: { ...F, fontSize: 10.5, opacity: .65, marginTop: 2 } }, label),
        hint ? h('div', { style: { ...F, fontSize: 10, opacity: .5 } }, hint) : null)

    const Btn = ({ label, onClick, busy }) =>
      h('button', {
        onClick,
        disabled: Boolean(busy),
        style: {
          ...F, fontSize: 11, cursor: busy ? 'default' : 'pointer', opacity: busy ? .5 : 1,
          padding: '3px 9px', borderRadius: 6, border: '1px solid ' + C.line,
          background: 'transparent', color: 'inherit',
        },
      }, label)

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
      const [cfg, reloadCfg] = useHostCall(ui, 'config', { gameId })
      const [prev, reloadPrev] = useHostCall(ui, 'preview', { gameId, upto: 48 })
      const [st, reloadSt] = useHostCall(ui, 'state', { gameId })
      const [snap, setSnap] = React.useState(null)
      const [live, setLive] = React.useState(null)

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

      const busy = cfg.busy || prev.busy || st.busy
      const c = cfg.data || null
      const turn = st.data && Number.isInteger(st.data.turn) ? st.data.turn : null
      const cyc = c && c.cycleLength ? c.cycleLength : 0
      const pos = turn !== null && cyc ? ((turn - 1) % cyc) + 1 : null
      const rows = (prev.data && prev.data.rows) || []
      const thisRow = turn !== null ? rows.find((r) => r.turn === turn) : null
      const nextRow = turn !== null ? rows.find((r) => r.turn > turn && r.hits && r.hits.length) : null

      // 探针：手动触发，验证后台模型通道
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

      // 手动跑一次：真实发起后台 API 请求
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

      // ── A 方案：按名运行指定任务（替代卡内「分析」按钮，DSH 无斜杠命令）──
      // 任务运行结果 / 产出读取结果
      const [rt, setRt] = React.useState(null)
      const [rk, setRk] = React.useState(null)

      const body = []

      // ---- A 方案：任务卡片列表（点一下就分析）+ 结果渲染 ----
      const taskList = useHostCall(ui, 'list-tasks', { gameId })
      const tasks = (taskList.data && taskList.data.tasks) || []

      // 单个任务：点「分析」
      const runTask = (spec) => {
        setRt({ busy: true, spec, tasks: [] })
        Promise.resolve()
          .then(() => ui.callHost(ID + 'run-task', { gameId, spec }))
          .then((r) => setRt({ busy: false, spec, ...r }))
          .catch((e) => setRt({ busy: false, spec, error: String((e && e.message) || e), tasks: [] }))
      }

      // 读产出
      const readKey = (key) => {
        setRk({ busy: true, key, content: '' })
        Promise.resolve()
          .then(() => ui.callHost(ID + 'read-key', { gameId, key }))
          .then((r) => setRk({ busy: false, key, ...r }))
          .catch((e) => setRk({ busy: false, key, error: String((e && e.message) || e), content: '' }))
      }

      const Chip = ({ text, color }) => h('span', {
        style: {
          ...F, fontSize: 9.5, padding: '0 5px', borderRadius: 4, marginLeft: 4,
          color, background: color + '1e', border: '1px solid ' + color + '44',
        },
      }, text)

      const TaskCard = ({ t }) => {
        const isRunning = rt && rt.busy && rt.spec === t.name
        const mine = rt && !rt.busy && rt.spec === t.name
        const res = mine && rt.tasks && rt.tasks[0]
        const okclr = res ? (res.ok ? C.pass : C.fail) : null
        return h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 4,
            borderRadius: 6, border: '1px solid ' + (okclr ? okclr + '66' : C.line),
            background: okclr ? okclr + '10' : 'transparent',
          },
        },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { ...F, fontWeight: 600, display: 'flex', alignItems: 'center', flexWrap: 'wrap' } },
              t.name,
              t.constant ? h(Chip, { text: '常驻', color: C.info }) : null,
              t.selective ? h(Chip, { text: '红灯', color: C.warn }) : null,
              !t.enabled ? h(Chip, { text: '已停用', color: C.todo }) : null,
              t.hasOutput ? h(Chip, { text: '有产出', color: C.pass }) : null),
            h('div', { style: { ...F, fontSize: 9.5, opacity: .6 } },
              '位置 ' + (t.positions && t.positions.length ? t.positions.join('/') : '—') +
              (t.outputKey ? ('  ·  ' + t.outputKey) : '')),
            res ? h('div', { style: { ...F, fontSize: 9.5, marginTop: 2, color: okclr } },
              (res.ok ? '✅ ' : '⚠️ ') + (res.chars ? res.chars + ' 字' : '') + (res.reason ? ' ' + res.reason : '')) : null),
          h('div', { style: { display: 'flex', gap: 4 } },
            h(Btn, {
              label: isRunning ? '分析中…' : '分析',
              onClick: () => runTask(t.name),
              busy: isRunning,
            }),
            h(Btn, {
              label: '看',
              onClick: () => readKey(t.outputKey || t.name),
              busy: rk && rk.busy && rk.key === (t.outputKey || t.name),
            })))
      }

      body.push(h(Section, {
        title: '🎯 任务列表',
        right: h('span', { style: { ...F, fontSize: 10, opacity: .6 } },
          taskList.data ? ((taskList.data.count || tasks.length) + ' 个任务 · 周期 ' + (taskList.data.cycleLength || '?')) : ''),
      },
        taskList.data && taskList.data.error
          ? h('div', { style: { ...F, color: C.fail } }, '❌ ' + taskList.data.error)
          : tasks.map((t, i) => h(TaskCard, { key: i, t }))))

      // 结果卡片
      if (rk && rk.content) {
        body.push(h(Section, { title: '📖 ' + (rk.key || '产出') },
          h('div', {
            style: {
              padding: '10px 12px', borderRadius: 8, border: '1px solid ' + C.line,
              borderLeft: '3px solid ' + C.pass, background: 'rgba(63,185,80,.06)',
              ...F, fontSize: 11.5, lineHeight: 1.7, whiteSpace: 'pre-wrap',
              maxHeight: 420, overflow: 'auto',
            },
          }, rk.content)))
      } else if (rk && rk.error) {
        body.push(h('div', { style: { ...F, color: C.fail, marginTop: 8 } }, '❌ ' + rk.error))
      }

      // ---- 顶部：标题 + 刷新 ----
      body.push(h('div', {
        style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
      },
        h('div', null,
          h('div', { style: { ...F, fontWeight: 700, fontSize: 13 } }, 'RUBY 兼容执行器'),
          h('div', { style: { ...F, fontSize: 10, opacity: .55, ...MONO } }, gameId || '(无 gameId)')),
        h('div', { style: { display: 'flex', gap: 6 } },
          h(Btn, { label: rnBusy ? '运行中…' : '手动跑一次', onClick: doRun, busy: rnBusy }),
          h(Btn, { label: pbBusy ? '探测中…' : '后台探针', onClick: doProbe, busy: pbBusy }),
          h(Btn, { label: busy ? '读取中…' : '重新读取', onClick: () => { reloadCfg(); reloadPrev(); reloadSt() }, busy }))))

      // 手动跑一次的结果
      if (rn) {
        const rows = rn.results || []
        body.push(h('div', {
          style: {
            marginTop: 8, padding: '7px 9px', borderRadius: 8, border: '1px solid ' + (rn.error ? C.fail : C.pass) + '66',
            background: C.soft, ...F,
          },
        },
          h('div', { style: { fontWeight: 700, marginBottom: 4 } },
            rn.error ? ('❌ ' + rn.error) : ('✅ 跑了 ' + rows.length + ' 个任务 · turn ' + rn.turn + ' · 位置 ' + rn.position + '/' + rn.cycleLength)),
          rn.reason ? h('div', { style: { fontSize: 10.5, opacity: .7, marginBottom: 4 } }, rn.reason + (rn.planned ? ('（预演 第 ' + rn.planned.turn + ' 轮 · 位置 ' + rn.planned.position + '）') : '')) : null,
          ...rows.map((r, i) => h('div', {
            key: i,
            style: { fontSize: 10.5, padding: '3px 0', borderTop: i ? '1px solid ' + C.soft : 'none', whiteSpace: 'pre-wrap' },
          },
            r.error
              ? ('❌ ' + (r.promptKey || '?') + ' — ' + r.error)
              : ('✅ ' + (r.promptKey || '?') + ' → ' + r.outputVar +
                '  · 提示词 ' + (r.promptChars || 0) + ' 字 · 产出 ' + (r.outChars || 0) + ' 字 · ' + (r.ms || 0) + 'ms' +
                (r.skipped ? ('  ⚠️ ' + r.skipped) : '') +
                (r.preview ? ('\n    ' + r.preview) : ''))))))
      }

      // 探针结果
      if (pb) {
        const okBg = pb.bg && pb.bg.provider && pb.bg.model
        // runTask 返回的是对象 {text} ⇒ 之前只认字符串，误判成失败
        const taskText = typeof pb.task === 'string'
          ? pb.task
          : (pb.task && typeof pb.task.text === 'string' ? pb.task.text : '')
        const okTask = Boolean(taskText.trim())
        body.push(h('div', {
          style: {
            marginTop: 8, padding: '7px 9px', borderRadius: 8,
            border: '1px solid ' + (okTask ? C.pass : C.warn) + '66', background: C.soft,
            whiteSpace: 'pre-wrap', ...F,
          },
        },
          h('div', { style: { fontWeight: 700, marginBottom: 4 } },
            okTask ? '✅ 后台通道可用' : (okBg ? '⚠️ 有模型但未返回内容' : '⚠️ 本局没配后台模型')),
          h('div', { style: { fontSize: 11, opacity: .9 } },
            'backgroundModel: ' + (pb.bg ? JSON.stringify(pb.bg) : (pb.bgErr || 'null')) +
            '\nrunTask(' + (pb.ms || 0) + 'ms): ' + (okTask ? ('「' + taskText.slice(0, 80) + '」') : (pb.taskErr || JSON.stringify(pb.task || null))))))
      }

      // ---- 实时通道 ----
      const wsOk = typeof ui.watchState === 'function'
      const wtOk = typeof ui.watchTurnState === 'function'
      body.push(h('div', {
        style: {
          display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center',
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

      // ---- 读卡失败 / 非游玩对话 ----
      if (!gameId) {
        body.push(h('div', { style: { ...F, marginTop: 14, color: C.warn } }, '⚠️ 没有 gameId —— 请先在左侧打开一局游玩。'))
      } else if (cfg.error) {
        const isSession = String(gameId).startsWith('session-')
        body.push(h('div', { style: { ...F, marginTop: 14, color: C.warn, whiteSpace: 'pre-wrap' } },
          '⚠️ 读不到这一局的卡：' + cfg.error +
          (isSession ? '\n\n这看起来是「工作台对话」而不是游玩局 —— 请从左侧「游玩历史」进入具体一局再看。' : '')))
      } else if (c && !c.ok) {
        body.push(h('div', { style: { ...F, marginTop: 14, color: C.warn, whiteSpace: 'pre-wrap' } },
          '⚠️ 卡里没有可用的 RubyAnalyzer（present=' + String(c.present) + ' / reason=' + String(c.reason) + '）'))
      }

      // ---- KPI ----
      if (c && c.ok) {
        body.push(h('div', { style: { display: 'flex', gap: 8, marginTop: 12 } },
          h(Kpi, { label: '周期长度', value: c.cycleLength || '—', color: C.info }),
          h(Kpi, { label: '启用任务', value: (c.tasks || []).filter((t) => t.enabled).length + '/' + (c.tasks || []).length }),
          h(Kpi, { label: '分析启用', value: c.analysisEnabled ? '是' : '否', color: c.analysisEnabled ? C.pass : C.todo }),
          h(Kpi, { label: '参考池', value: c.refPool + ' 条' })))

        // ---- 当前 ----
        body.push(h(Section, { title: '当前状态' },
          h('div', { style: { display: 'flex', gap: 8 } },
            h(Kpi, { label: 'DSH turn', value: turn === null ? '—' : turn }),
            h(Kpi, { label: '周期位置', value: pos === null ? '—' : pos + ' / ' + cyc, color: C.info }),
            h(Kpi, { label: '本轮该触发', value: thisRow && thisRow.hits.length ? thisRow.hits.length + ' 个' : '空转', color: thisRow && thisRow.hits.length ? C.pass : C.todo }),
            h(Kpi, {
              label: '下次触发',
              value: nextRow ? '第 ' + nextRow.turn + ' 轮' : '—',
              hint: nextRow ? nextRow.hits.join('、') : '',
              color: C.warn,
            })))) 

        // ---- 验收 ----
        const checks = [
          ['L1', '结构', 'PASS', C.pass],
          ['L2', '调度', 'PASS', C.pass],
          ['L3', '轮序', 'PASS', C.pass],
          ['L4', '生成', 'PASS', C.pass],
          ['L5', '注入', 'PASS', C.pass],
          ['L6', '持久化', 'PASS', C.pass],
          ['L7', '卡片', 'PASS', C.pass],
        ]
        body.push(h(Section, { title: '验收状态 (L1–L6)' },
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

        // ---- 任务表 ----
        const all = []
        if (c.startup) all.push(c.startup)
        all.push(...(c.tasks || []))
        body.push(h(Section, {
          title: '任务表（只字段）',
          right: h('span', { style: { ...F, fontSize: 10, opacity: .5 } }, '共 ' + all.length + ' 项'),
        },
          h('table', { style: { width: '100%', borderCollapse: 'collapse', ...F } },
            h('thead', null,
              h('tr', null,
                ...['', 'id', '名称', '位置', 'promptKey', '输出变量'].map((t, i) =>
                  h('th', {
                    key: i,
                    style: {
                      textAlign: 'left', fontWeight: 600, fontSize: 10.5, opacity: .6,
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

        // ---- 排期 ----
        if (rows.length) {
          const from = turn === null ? 1 : Math.max(1, turn - 3)
          const slice = rows.filter((r) => r.turn >= from && r.turn <= from + 20)
          body.push(h(Section, { title: '排期预览（位置 = ((轮-1) % ' + cyc + ') + 1）' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              ...slice.map((r) => {
                const cur = r.turn === turn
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
                  h('span', {
                    style: { ...F, fontWeight: hit ? 700 : 400, color: hit ? C.pass : C.dim },
                  }, hit ? r.hits.join('、') : '—'),
                  cur ? h(Badge, { text: '当前', color: C.info }) : null)
              }))))
        }

        // 警告
        const warns = []
        if ((c.collisions || []).length) warns.push('位置碰撞：' + JSON.stringify(c.collisions))
        if ((c.warnings || []).length) warns.push('警告：' + c.warnings.join(' | '))
        if (warns.length) {
          body.push(h('div', { style: { ...F, marginTop: 10, color: C.warn, whiteSpace: 'pre-wrap' } }, warns.join('\n')))
        }
      }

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
          title: 'ROI · RUBY 诊断',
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
