/**
 * dsh-xcity-monitor 客户端半体：DSH 主区的深色指挥台大屏。
 *
 * ## 组件结构（R546）
 *
 *   Dashboard（状态与采样都在这里，不往下传）
 *     ├─ Header      标题 + 目标切换器 + 连接状态点 + 最后更新 + 错误码
 *     ├─ KPI 行      第几天 / 世界时间 / tick / 角色数 / 运行·暂停徽章
 *     ├─ Card 平均需求    Ring ×3（体力 / 社交 / 饥饿）
 *     ├─ Card 时间序列    tick 速率 + 需求均值（两张 SVG 面积图）
 *     ├─ Card 成长        agents[].skills（派生熟练度，只读）
 *     ├─ Card 动机        runtime.intentStats.byDriver（候选次数）
 *     └─ 控制             暂停/启动（按 paused 切换）+ 重开
 *
 * ## 为什么探活不在这里做
 *
 * 大屏要同时看本地和云端两份世界，云端在别的机器上；浏览器直连会被 CORS 和证书挡住，
 * 主机名/IP 更不能写进客户端（正式与测试环境的地址不同）。所以探活、代理、
 * 错误码归一化全在服务端半体，客户端只认一个同源前缀 /xcity-monitor/api。
 *
 * ## 为什么掉线不清空
 *
 * 掉线恰恰是看板最需要被看见的时刻，把面板清空等于把证据删掉。快照按目标缓存在
 * cacheRef 里，失败只更新状态点与错误码，数据留在屏幕上（并标出最后更新时间）。
 */
(function () {
  window.__ModuleLoader__.load({
    id: 'dsh-xcity-monitor',
    factory: function (require) {
      const React = require('react')
      const h = React.createElement

      const KEY = 'xcity-monitor'
      const API = '/xcity-monitor/api'
      const POLL_MS = 2000
      const HISTORY_MAX = 60

      const PALETTE = {
        paper: '#0b0e14',
        card: '#141924',
        edge: '#232a38',
        ink: '#e7ecf7',
        label: '#8d97ac',
        faint: '#5a6478',
        teal: '#72e1cc',
        amber: '#ffc279',
        rose: '#f2829b',
        violet: '#a99cf5',
      }

      const NEED_KEYS = [
        { key: 'energy', label: '体力', color: PALETTE.teal },
        { key: 'social', label: '社交', color: PALETTE.violet },
        { key: 'hunger', label: '饥饿', color: PALETTE.amber },
      ]

      const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'

      /* ── 小工具 ──────────────────────────────────────────────────────── */

      function pad2(value) {
        return value < 10 ? '0' + String(value) : String(value)
      }

      function clockText(at) {
        const date = new Date(at)
        return pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds())
      }

      function fail(code, message) {
        const error = new Error(message)
        error.code = code
        return error
      }

      function codeOf(error) {
        return error !== null && error !== undefined && typeof error.code === 'string' && error.code !== ''
          ? error.code
          : 'network-error'
      }

      function messageOf(error) {
        return error !== null && error !== undefined && error.message ? String(error.message) : String(error)
      }

      /**
       * 同源请求：非 2xx 时把服务端的错误码（target-timeout / target-offline …）
       * 原样抛出来——大屏要回答「为什么没数据」，而不是一行 Failed to fetch。
       */
      function fetchJSON(url, init) {
        return fetch(url, init).then(
          function (response) {
            if (response.ok) return response.json()
            return response.text().then(function (raw) {
              let code = 'http-' + String(response.status)
              let message = 'HTTP ' + String(response.status)
              try {
                const body = raw === '' ? null : JSON.parse(raw)
                const inner = body === null || body === undefined ? null : body.error
                const rawCode = body === null || body === undefined
                  ? null
                  : body.code || (inner && inner.code) || (typeof inner === 'string' ? inner : null)
                if (typeof rawCode === 'string' && rawCode !== '') code = rawCode
                const rawMessage = body === null || body === undefined
                  ? null
                  : body.message || (inner && inner.message)
                if (typeof rawMessage === 'string' && rawMessage !== '') message = rawMessage
              } catch (ignored) {
                if (raw !== '') message = raw.slice(0, 120)
              }
              throw fail(code, message)
            })
          },
          function (cause) {
            throw fail('network-error', messageOf(cause))
          },
        )
      }

      function clampPercent(value) {
        if (typeof value !== 'number' || !isFinite(value)) return 0
        return Math.max(0, Math.min(100, value))
      }

      /** 角色需求的均值；一个可读的数都没有时返回 null（不是 0——0 会被读成「真的饿死了」）。 */
      function meanNeed(agents, key) {
        let sum = 0
        let count = 0
        for (let index = 0; index < agents.length; index += 1) {
          const agent = agents[index] === null || agents[index] === undefined ? null : agents[index]
          const needs = agent === null ? null : agent.needs
          const value = needs === null || needs === undefined ? undefined : needs[key]
          if (typeof value === 'number' && isFinite(value)) {
            sum += value
            count += 1
          }
        }
        return count === 0 ? null : sum / count
      }

      function meanAllNeeds(agents) {
        let sum = 0
        let count = 0
        NEED_KEYS.forEach(function (item) {
          const value = meanNeed(agents, item.key)
          if (value !== null) {
            sum += value
            count += 1
          }
        })
        return count === 0 ? null : sum / count
      }

      /* R549：采样点自带派生量（tick 速率 / 需求均值），渲染层只取值，不重算口径。 */
      function appendSample(previous, snapshot) {
        const world = snapshot.world
        if (world === null || world === undefined || typeof world.tick !== 'number') return previous
        const agents = Array.isArray(world.agents) ? world.agents : []
        const last = previous.length === 0 ? null : previous[previous.length - 1]
        const span = last === null ? 0 : snapshot.at - last.at
        // 重开后 tick 往回跳，速率没有意义：夹到 0，不画负值。
        const rate = last === null || span <= 0 ? 0 : Math.max(0, ((world.tick - last.tick) * 1000) / span)
        const mean = meanAllNeeds(agents)
        return previous.concat([{
          tick: world.tick,
          at: snapshot.at,
          rate: rate,
          // 场上没有角色时沿用上一个点，别用 0 把曲线拽下去。
          mean: mean === null ? (last === null ? 0 : last.mean) : mean,
        }]).slice(-HISTORY_MAX)
      }

      /* ── 环形进度（R547）─────────────────────────────────────────────
       *
       * spellbook: progress-ring-dashoffset。
       * r=15.9155 让周长正好 100，于是 dasharray / dashoffset 可以直接写百分数，
       * 不用和 2πr 纠缠；rotate(-90deg) 把起点挪到 12 点方向；
       * 圆头 linecap 让 0% 时仍留一个小圆点——那是圆头本身的面积，不是 bug。
       * 百分比先夹到 0..100：dashoffset 越界不报错，只会把弧画到意料之外的位置。
       */
      function Ring(props) {
        const raw = props.value
        const hasValue = typeof raw === 'number' && isFinite(raw)
        const percent = clampPercent(raw)
        return h('div', {
          style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px', minWidth: 0 },
        },
          h('div', { style: { position: 'relative', width: '70px', height: '70px' } },
            h('svg', {
              viewBox: '0 0 36 36',
              width: '70',
              height: '70',
              'aria-hidden': 'true',
              style: { transform: 'rotate(-90deg)' },
            },
              h('circle', { cx: 18, cy: 18, r: 15.9155, fill: 'none', stroke: PALETTE.edge, strokeWidth: 3 }),
              h('circle', {
                cx: 18, cy: 18, r: 15.9155, fill: 'none',
                stroke: props.color, strokeWidth: 3, strokeLinecap: 'round',
                strokeDasharray: '100 100',
                strokeDashoffset: String(100 - percent),
                style: { transition: 'stroke-dashoffset 400ms ease' },
              })),
            h('span', {
              style: {
                position: 'absolute', inset: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '17px', fontFamily: MONO,
                color: hasValue ? PALETTE.ink : PALETTE.faint,
              },
            }, hasValue ? String(Math.round(percent)) : '—')),
          h('span', { style: { fontSize: '10px', letterSpacing: '0.04em', color: PALETTE.label } }, props.label))
      }

      /* ── 暗场面积图（R548）───────────────────────────────────────────
       *
       * spellbook: chart-dark-subtle-gridlines。
       * 只在实际刻度上画水平网格（需求 0/50/100，速率 0/中位/峰值），把网格压暗，
       * 但刻度文字保持可读；数据线青色、末值琥珀点——读值靠刻度，看趋势靠线色。
       */
      function seriesChart(values, options) {
        const opts = options === null || options === undefined ? {} : options
        const plotW = 240
        const plotH = opts.height === undefined ? 52 : opts.height
        const min = opts.min === undefined ? 0 : opts.min
        const max = opts.max === undefined ? 100 : opts.max
        if (values.length < 2) {
          return h('div', {
            style: {
              height: plotH + 'px', display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: '1px dashed ' + PALETTE.edge, borderRadius: '6px',
              color: PALETTE.faint, fontSize: '10px',
            },
          }, '等待采样…')
        }
        const span = Math.max(1e-9, max - min)
        const pointX = function (index) { return (index / (values.length - 1)) * plotW }
        const pointY = function (value) {
          const clampedValue = Math.max(min, Math.min(max, value))
          return plotH - ((clampedValue - min) / span) * plotH
        }
        let line = ''
        for (let index = 0; index < values.length; index += 1) {
          line += (index === 0 ? 'M' : 'L') + pointX(index).toFixed(1) + ' ' + pointY(values[index]).toFixed(1) + ' '
        }
        line = line.trim()
        const area = line + ' L' + plotW.toFixed(1) + ' ' + plotH.toFixed(1) + ' L0 ' + plotH.toFixed(1) + ' Z'
        const gradientId = 'xm-grad-' + String(opts.id || 'series')
        const color = opts.color === undefined ? PALETTE.teal : opts.color
        const ticks = Array.isArray(opts.ticks) ? opts.ticks : []
        const children = [
          h('defs', { key: 'defs' },
            h('linearGradient', { id: gradientId, x1: 0, y1: 0, x2: 0, y2: 1 },
              h('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': 0.3 }),
              h('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': 0 }))),
        ]
        ticks.forEach(function (tick) {
          const y = pointY(tick)
          children.push(h('g', { key: 'tick-' + String(tick) },
            h('line', { x1: 0, y1: y, x2: plotW, y2: y, stroke: PALETTE.edge, strokeWidth: 1 }),
            h('text', {
              x: 3, y: Math.max(8, Math.min(plotH - 1, y - 3)),
              fill: PALETTE.label, fontSize: 8, fontFamily: MONO,
            }, String(tick))))
        })
        children.push(h('path', { key: 'area', d: area, fill: 'url(#' + gradientId + ')' }))
        children.push(h('path', {
          key: 'line', d: line, fill: 'none', stroke: color, strokeWidth: 1.6,
          strokeLinejoin: 'round', strokeLinecap: 'round',
        }))
        children.push(h('circle', {
          key: 'dot', cx: plotW, cy: pointY(values[values.length - 1]), r: 2.6, fill: PALETTE.amber,
        }))
        return h('svg', {
          width: '100%',
          height: String(plotH),
          viewBox: '0 0 ' + plotW + ' ' + plotH,
          preserveAspectRatio: 'none',
          role: 'img',
          'aria-label': opts.label === undefined ? '' : opts.label,
          style: { overflow: 'visible' },
        }, children)
      }

      function Card(props) {
        return h('section', {
          style: {
            background: PALETTE.card,
            border: '1px solid ' + PALETTE.edge,
            borderRadius: '10px',
            padding: '10px 12px',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            overflow: 'hidden',
          },
        },
          h('header', {
            style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' },
          },
            h('span', { style: { fontSize: '11px', color: PALETTE.label, letterSpacing: '0.06em' } }, props.title),
            props.note === undefined || props.note === null
              ? null
              : h('span', { style: { fontSize: '10px', color: PALETTE.faint } }, props.note)),
          props.children)
      }

      function Kpi(props) {
        return h('div', {
          style: {
            display: 'flex', flexDirection: 'column', gap: '2px',
            background: PALETTE.card, border: '1px solid ' + PALETTE.edge,
            borderRadius: '8px', padding: '7px 9px', minWidth: 0,
          },
        },
          h('span', { style: { fontSize: '9px', letterSpacing: '0.08em', color: PALETTE.faint } }, props.label),
          h('b', {
            style: {
              fontSize: '16px', lineHeight: '1.25', fontFamily: MONO,
              color: props.color === undefined ? PALETTE.ink : props.color,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            },
          }, props.value))
      }

      /* ── 大屏 ──────────────────────────────────────────────────────── */

      function Dashboard() {
        const [targets, setTargets] = React.useState([])
        const [targetsError, setTargetsError] = React.useState(null)
        const [targetId, setTargetId] = React.useState(null)
        const [snapshot, setSnapshot] = React.useState(null)
        const [error, setError] = React.useState(null)
        const [history, setHistory] = React.useState([])
        const [pending, setPending] = React.useState(false)
        // R550：按目标缓存最后一份好快照——掉线时留着，切目标时也不会张冠李戴。
        const cacheRef = React.useRef({})

        const fetchWorld = React.useCallback(function (id) {
          return fetchJSON(API + '/world?target=' + encodeURIComponent(id)).then(function (payload) {
            return {
              id: id,
              world: payload === null || payload === undefined || payload.world === undefined ? null : payload.world,
              runtime: payload === null || payload === undefined || payload.runtime === undefined ? null : payload.runtime,
              at: Date.now(),
            }
          })
        }, [])

        const accept = React.useCallback(function (next) {
          cacheRef.current[next.id] = next
          setSnapshot(next)
          setError(null)
          setHistory(function (previous) { return appendSample(previous, next) })
        }, [])

        const loadTargets = React.useCallback(function () {
          return fetchJSON(API + '/targets').then(
            function (payload) {
              const list = Array.isArray(payload)
                ? payload
                : payload !== null && payload !== undefined && Array.isArray(payload.targets)
                  ? payload.targets
                  : []
              setTargets(list)
              setTargetsError(null)
              return list
            },
            function (cause) {
              setTargetsError({ code: codeOf(cause), message: messageOf(cause) })
              return []
            },
          )
        }, [])

        React.useEffect(function () {
          let alive = true
          loadTargets().then(function (list) {
            if (!alive || list.length === 0) return
            setTargetId(function (current) {
              if (current !== null) return current
              // 默认停在第一个可达的目标上；全都不通时也选一个，好让错误码显出来。
              const online = list.find(function (item) { return item.ok === true })
              return online === undefined ? list[0].id : online.id
            })
          })
          return function () { alive = false }
        }, [loadTargets])

        // R549：切目标即重拉；每 2 秒一个采样点，历史跟着目标走（切走就清）。
        React.useEffect(function () {
          if (targetId === null) return undefined
          let alive = true
          setHistory([])
          setError(null)
          const tick = function () {
            fetchWorld(targetId).then(
              function (next) { if (alive) accept(next) },
              function (cause) {
                if (alive) setError({ code: codeOf(cause), message: messageOf(cause), at: Date.now() })
              },
            )
          }
          tick()
          const timer = setInterval(tick, POLL_MS)
          return function () { alive = false; clearInterval(timer) }
        }, [targetId, fetchWorld, accept])

        // R551：命令下发后立刻重拉一次，别等下一个 2 秒。
        const send = function (kind) {
          if (targetId === null) return
          setPending(true)
          fetchJSON(API + '/command?target=' + encodeURIComponent(targetId), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ command: { kind: kind } }),
          })
            .then(function () { return fetchWorld(targetId) })
            .then(accept)
            .catch(function (cause) {
              setError({ code: codeOf(cause), message: messageOf(cause), at: Date.now() })
            })
            .then(function () { setPending(false) })
        }

        const currentTarget = targets.find(function (item) { return item.id === targetId })
        const shown = snapshot !== null && snapshot.id === targetId
          ? snapshot
          : targetId === null ? null : cacheRef.current[targetId] || null
        const world = shown === null ? null : shown.world
        const runtime = shown === null ? null : shown.runtime
        const agents = world !== null && Array.isArray(world.agents) ? world.agents : []
        const tickValue = world !== null && typeof world.tick === 'number' ? world.tick : null
        const day = tickValue === null ? null : Math.floor(tickValue / 1440) + 1
        const minuteOfDay = tickValue === null ? null : tickValue % 1440
        const worldClock = minuteOfDay === null
          ? '—'
          : pad2(Math.floor(minuteOfDay / 60)) + ':' + pad2(minuteOfDay % 60)
        const paused = world !== null && world.paused === true

        let status = { text: '读取中', tone: PALETTE.faint }
        if (error !== null) {
          const timedOut = String(error.code).indexOf('timeout') >= 0
          status = { text: timedOut ? '超时' : '离线', tone: timedOut ? PALETTE.amber : PALETTE.rose }
        } else if (shown !== null) {
          status = { text: '已连接', tone: PALETTE.teal }
        }
        const updatedText = shown === null ? '—' : clockText(shown.at)

        const rateSeries = history.map(function (sample) { return sample.rate })
        const meanSeries = history.map(function (sample) { return sample.mean })
        const ratePeak = rateSeries.length === 0 ? 1 : Math.max.apply(null, rateSeries)
        const rateMax = Math.max(1, Math.ceil(ratePeak))
        // 去重：速率为 0 时中位与峰值会撞在一起，重复的 key 会让 React 报警。
        const rateTicks = Array.from(new Set([0, Math.round(rateMax / 2), rateMax]))
        const latest = history.length === 0 ? null : history[history.length - 1]

        const growthRows = agents.map(function (agent) {
          const skills = Array.isArray(agent.skills) ? agent.skills : []
          return { name: String(agent.name === undefined ? agent.id : agent.name), skills: skills.slice(0, 3) }
        })
        const intentStats = runtime === null || runtime.intentStats === undefined ? null : runtime.intentStats
        const byDriver = intentStats === null || intentStats.byDriver === undefined ? null : intentStats.byDriver
        const drivers = ['need', 'duty', 'routine'].map(function (key) {
          return { key: key, value: byDriver === null ? 0 : Number(byDriver[key] || 0) }
        })

        const switcher = targets.map(function (item) {
          const active = item.id === targetId
          const latency = typeof item.latencyMs === 'number' ? String(item.latencyMs) + 'ms' : '—'
          const hint = item.ok === true
            ? (typeof item.protocol === 'string' && item.protocol !== '' ? item.protocol + ' · ' + latency : latency)
            : '不可达' + (typeof item.error === 'string' ? ' · ' + item.error : '')
          return h('button', {
            key: item.id,
            type: 'button',
            title: hint,
            onClick: function () {
              setTargetId(item.id)
              setError(null)
              loadTargets()
            },
            style: {
              padding: '3px 10px', borderRadius: '7px', font: 'inherit', fontSize: '11px',
              display: 'inline-flex', alignItems: 'center', gap: '5px',
              border: '1px solid ' + (active ? PALETTE.teal : PALETTE.edge),
              background: active ? 'rgba(114,225,204,0.12)' : 'transparent',
              color: active ? PALETTE.teal : PALETTE.label,
              cursor: 'pointer',
            },
          },
            h('span', {
              'aria-hidden': 'true',
              style: {
                width: '5px', height: '5px', borderRadius: '50%',
                background: item.ok === true ? PALETTE.teal : PALETTE.rose,
              },
            }),
            item.name === undefined || item.name === null || item.name === '' ? String(item.id) : String(item.name))
        })

        const control = function (label, kind, tone) {
          return h('button', {
            key: label,
            type: 'button',
            disabled: pending || shown === null,
            onClick: function () { send(kind) },
            style: {
              flex: '0 0 auto', padding: '6px 14px', borderRadius: '7px', font: 'inherit', fontSize: '12px',
              border: '1px solid ' + tone,
              background: 'transparent',
              color: tone,
              cursor: pending || shown === null ? 'default' : 'pointer',
              opacity: pending || shown === null ? 0.45 : 1,
            },
          }, label)
        }

        return h('div', {
          style: {
            minHeight: '100%',
            boxSizing: 'border-box',
            padding: '14px 16px 18px',
            background: PALETTE.paper,
            color: PALETTE.ink,
            font: '12px/1.55 system-ui, -apple-system, "PingFang SC", sans-serif',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          },
        },
          // R546：布局靠 auto-fit 网格自己收，不挂 ResizeObserver——大屏与窄侧栏共用一套。
          h('header', {
            style: {
              display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px',
              paddingBottom: '10px', borderBottom: '1px solid ' + PALETTE.edge,
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } },
              h('b', { style: { fontSize: '15px', letterSpacing: '0.16em' } }, 'XCITY MONITOR'),
              h('span', { style: { fontSize: '10px', letterSpacing: '0.1em', color: PALETTE.faint } }, '指挥台')),
            targets.length === 0
              ? h('span', {
                style: { fontSize: '11px', color: targetsError === null ? PALETTE.faint : PALETTE.rose },
              }, targetsError === null ? '读取目标…' : '目标清单不可用 · ' + targetsError.code)
              : h('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, switcher),
            h('div', {
              style: {
                marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '7px',
                fontSize: '11px', color: PALETTE.label, flexWrap: 'wrap',
              },
            },
              h('span', {
                'aria-hidden': 'true',
                style: {
                  width: '7px', height: '7px', borderRadius: '50%',
                  background: status.tone, boxShadow: '0 0 6px ' + status.tone,
                },
              }),
              h('span', { style: { color: status.tone } }, status.text),
              h('span', { style: { color: PALETTE.faint } }, '· 最后更新 ' + updatedText),
              currentTarget === undefined || typeof currentTarget.latencyMs !== 'number'
                ? null
                : h('span', { style: { color: PALETTE.faint } }, '探活 ' + String(currentTarget.latencyMs) + 'ms'),
              error === null
                ? null
                : h('code', {
                  style: {
                    fontSize: '10px', padding: '1px 6px', borderRadius: '6px',
                    border: '1px solid ' + PALETTE.rose, color: PALETTE.rose,
                  },
                }, error.code))),

          h('div', {
            style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(78px, 1fr))', gap: '8px' },
          },
            h(Kpi, { key: 'day', label: '第几天', value: day === null ? '—' : 'D' + String(day) }),
            h(Kpi, { key: 'clock', label: '世界时间', value: worldClock }),
            h(Kpi, { key: 'tick', label: 'tick', value: tickValue === null ? '—' : String(tickValue) }),
            h(Kpi, { key: 'agents', label: '角色', value: String(agents.length) }),
            h(Kpi, {
              key: 'state',
              label: '状态',
              value: world === null ? '—' : paused ? '已暂停' : '运行中',
              color: world === null ? PALETTE.faint : paused ? PALETTE.amber : PALETTE.teal,
            })),

          // R552：没有数据时给一句话说清「为什么空」，而不是一整屏的横杠。
          shown === null
            ? h('div', {
              style: {
                border: '1px dashed ' + PALETTE.edge, borderRadius: '10px', padding: '18px',
                textAlign: 'center', fontSize: '11px', color: error === null ? PALETTE.faint : PALETTE.rose,
              },
            },
              error !== null
                ? '暂无快照 · ' + error.code + (error.message ? ' · ' + error.message : '')
                : targetId === null
                  ? (targetsError === null ? '读取目标清单…' : '目标清单不可用 · ' + targetsError.code)
                  : '正在读取世界快照…')
            : null,

          h(Card, { key: 'needs', title: '平均需求', note: '0–100 · 全角色均值' },
            h('div', {
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: '8px', justifyItems: 'center',
              },
            },
              NEED_KEYS.map(function (item) {
                return h(Ring, {
                  key: item.key,
                  label: item.label,
                  color: item.color,
                  value: meanNeed(agents, item.key),
                })
              }))),

          h(Card, { key: 'series', title: '时间序列', note: '近 ' + String(history.length) + ' 个采样 · 每 2 秒' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('div', null,
                h('div', {
                  style: { display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: PALETTE.faint },
                },
                  h('span', null, 'tick 速率（tick/s）'),
                  h('b', { style: { color: PALETTE.teal, fontFamily: MONO } },
                    latest === null ? '—' : latest.rate.toFixed(2))),
                seriesChart(rateSeries, {
                  id: 'rate', height: 46, min: 0, max: rateMax, ticks: rateTicks,
                  color: PALETTE.teal, label: 'tick 速率',
                })),
              h('div', null,
                h('div', {
                  style: { display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: PALETTE.faint },
                },
                  h('span', null, '需求均值'),
                  h('b', { style: { color: PALETTE.teal, fontFamily: MONO } },
                    latest === null ? '—' : latest.mean.toFixed(1))),
                seriesChart(meanSeries, {
                  id: 'need', height: 52, min: 0, max: 100, ticks: [0, 50, 100],
                  color: PALETTE.teal, label: '平均需求',
                })))),

          h('div', {
            key: 'lower',
            style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' },
          },
            h(Card, { title: '成长（派生熟练度）', note: '滚动窗口' },
              growthRows.length === 0
                ? h('span', { style: { fontSize: '11px', color: PALETTE.faint } }, '还没有角色')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                  growthRows.map(function (row) {
                    return h('div', {
                      key: row.name,
                      style: { display: 'flex', gap: '8px', alignItems: 'baseline', fontSize: '11px' },
                    },
                      h('span', {
                        style: {
                          flex: '0 0 auto', width: '46px', color: PALETTE.label,
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        },
                      }, row.name),
                      h('span', { style: { color: PALETTE.ink, fontFamily: MONO } },
                        row.skills.length === 0
                          ? '—'
                          : row.skills.map(function (skill) {
                            return String(skill.label) + ' ' + String(skill.level) + ' 级 · ' + String(skill.sample) + ' 次'
                          }).join(' · ')))
                  })),
              h('span', { style: { fontSize: '10px', color: PALETTE.faint } },
                '按最近的活动窗口派生，窗口滚动会回落——是窗口语义，不是惩罚。')),
            h(Card, { title: '动机（候选次数）', note: '不是落地次数' },
              h('div', { style: { display: 'flex', gap: '14px', fontSize: '12px', fontFamily: MONO } },
                drivers.map(function (item) {
                  return h('span', { key: item.key },
                    h('span', { style: { color: PALETTE.label } }, item.key + ' '),
                    h('b', { style: { color: PALETTE.ink } }, String(item.value)))
                })),
              h('span', { style: { fontSize: '10px', color: PALETTE.faint } },
                byDriver === null
                  ? '还没有归因数据（重启后开始累计）'
                  : '分母 = 给出的意图条数；一次决策可给 2~3 条'))),

          h('div', {
            key: 'controls',
            style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' },
          },
            control(paused ? '▶ 启动' : '⏸ 暂停', paused ? 'resume' : 'pause', paused ? PALETTE.teal : PALETTE.amber),
            control('↻ 重开', 'reset', PALETTE.rose),
            pending ? h('span', { style: { fontSize: '10px', color: PALETTE.faint } }, '命令已发出，正在重拉…') : null),

          h('footer', { style: { fontSize: '10px', color: PALETTE.faint, lineHeight: '1.7' } },
            h('div', null, '每 2 秒采样一次；目标掉线时保留上一份快照，只更新状态点与错误码。'),
            h('div', null, '启动/暂停只影响模拟推进；重开会丢弃当前世界。')))
      }

      function Panel() {
        return h(Dashboard, null)
      }

      function Icon() {
        return h('svg', {
          width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true',
        },
          h('rect', { x: 2, y: 3.2, width: 12, height: 8, rx: 1.4, stroke: 'currentColor', strokeWidth: 1.3 }),
          h('path', {
            d: 'M4.4 7.6h1.5l1-1.9 1.5 3.3 1-1.4h1.7',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
          h('path', { d: 'M6.6 13.2h2.8', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
      }

      function apply(ctx) {
        try {
          const slots = ctx.slots || (ctx.get && ctx.get('slots'))
          if (!slots) {
            console.warn('[dsh-xcity-monitor] 宿主没有 slots 服务，大屏不可用')
            return
          }
          const disposers = []
          slots.inject('sidebar.panellist', function () {
            disposers.push(slots.register({
              name: 'sidebar.panellist',
              id: KEY,
              order: 25,
              label: function () { return '监控' },
            }, Icon))
          })
          slots.inject('main', function () {
            disposers.push(slots.register({ name: 'main', key: KEY }, Panel))
          })
          ctx.effect(function () {
            return function () {
              for (let index = 0; index < disposers.length; index += 1) {
                try { disposers[index]() } catch (ignored) { /* 卸载时不要抛 */ }
              }
            }
          })
        } catch (error) {
          console.warn('[dsh-xcity-monitor] 客户端半体注册失败：' + String(error))
        }
      }

      return { name: 'dsh-xcity-monitor', inject: ['slots'], apply: apply }
    },
  })
})()
