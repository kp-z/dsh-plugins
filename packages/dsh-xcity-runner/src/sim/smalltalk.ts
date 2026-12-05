/**
 * 小聊 + 短信规则兜底（task-78）：**没有模型的时候，也得有人说话**。
 *
 * ## 这个文件解决两个"链路建好了但没人用"的问题
 *
 * 1. 玩家发的短信只走 adapters/slowvale/respond-sms.ts，那条路要求角色**绑定了 DSH 会话**。
 *    云端一台没绑会话、没配模型的机器上，短信永远没有回音（线程停在 awaiting，10 分钟后变 timed-out）。
 * 2. sim/comms.ts 只有交接/汇报两种"信息"，居民之间**从不说话**。
 *
 * ## 重要：这里的每一句话都是**规则拼出来的**，不是大模型
 *
 * 没有模型可用时，编不出真正的智能回复；但**假装成模型**更糟。所以这里只做两件事：
 * 从角色**自己的处境**（当前/刚结束的活动、所在场所、需求、性格）里取事实，按模板拼一句中文短句。
 * 模板里没有一个字是"世界没表达过的语义"（不编"我很想你"这类关系描述——那个数据不在世界里）。
 *
 * 接上会话后优先级更高：src/index.ts 只在**没有会话**时才调 smsRuleReply()。
 *
 * ## 为什么小聊也算"活动"写进账本
 *
 * /api/game/logs/recent 只读 world.activities（+公告）。所以要让玩家在对话流里
 * 看见"谁跟谁说了什么"，唯一诚实的做法是把它记成一条活动记录：
 * kind='meet' / purpose='social' → 日志徽章是 SpeakActivity、中文标签是"聊天"；
 * trigger.text 就是**原话**，日志的 decision 行直接显示它。
 *
 * 代价说清楚：这条记录是**零时长且当场结清**的（startedAt === endedAt === 现在的 tick），
 * 而且**故意**不碰 agent.activityId/activityUntil、不写情节记忆、不动 affinity——
 * 说话不该让一个人"忙起来"，也不该改写他今天的心情与下一步选择。
 * 这三条是刻意的：任务的另一路在改作息，小聊只要能看见，不能改变生活轨迹。
 */
import { createRng, seedFromString } from '../domain/rng.js'
import type { Activity, Agent, World } from '../domain/types.js'
import { nextLogSeq } from './journal.js'
import { DAY_TICKS } from './memory.js'
import { needsOf } from './needs.js'

/**
 * 账本里"小聊"条目的标记（Activity.skill）。
 *
 * 为什么需要标记：skill 是活动上唯一**不参与**任何决策的自由字段（logs 只认 research），
 * 而"同一对人今天聊过几次"必须从账本里数出来——不能另起一份内存状态，
 * 那份状态不会随快照落盘，重启后"每天 ≤2 次"就悄悄失效了。
 */
export const SMALLTALK_SKILL = 'chat'

/** 账本里"短信规则回复"条目的标记（不参与小聊的配对计数）。 */
export const SMS_REPLY_SKILL = 'sms'

/** 一对人一天最多搭几次话。 */
export const PAIR_DAILY_MAX = 2

/** 同一对人两次搭话至少隔多少 tick（≈3 游戏小时，防刷屏）。 */
export const PAIR_MIN_GAP_TICKS = 180

/** 每 tick 一对人开口的概率。偏低：期望一天 5–10 次，不刷屏。 */
const TALK_CHANCE = 0.012

/** 只认"刚结束一段活动"的人：结束到现在不超过这么多 tick。 */
const AFTER_ACTIVITY_TICKS = 30

/** 白天才搭话（07:00–23:00）：凌晨两点在公寓里互相喊话不像正常人。 */
const DAY_START = 7 * 60
const DAY_END = 23 * 60

/** 一句话的上限（游戏里气泡只有这么宽）。 */
const MAX_CHARS = 40

/** 一次小聊里的一句话。 */
export interface SpeechLine {
  agentId: string
  /** 说给谁。 */
  toId: string
  text: string
  atTick: number
}

/** 一次小聊（两人，问 + 答）。 */
export interface SmallTalkTurn {
  atTick: number
  placeId: string
  lines: SpeechLine[]
}

/** 规则生成的短信回复。 */
export interface SmsRuleReply {
  /** 回给玩家的一句话（≤40 字）。 */
  text: string
  /** 玩家带了明确指令，且角色**现在就答应去做**。调用方据此把命令入队。 */
  accepted: boolean
}

/** 压平空白并按上限截断（场所名里有 ' · '，那是名字的一部分，不能删掉）。 */
function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= MAX_CHARS ? flat : flat.slice(0, MAX_CHARS - 1) + '…'
}

function minuteOf(tick: number): number {
  return ((Math.floor(tick) % DAY_TICKS) + DAY_TICKS) % DAY_TICKS
}

function dayOf(tick: number): number {
  return Math.floor(Math.floor(tick) / DAY_TICKS)
}

/** 场所显示名（世界没有场所表时返回空串：不编一个不存在的房间名）。 */
function placeNameOf(world: World, placeId: string): string {
  return (world.places ?? []).find((place) => place.id === placeId)?.name ?? ''
}

/** 活动类型 → "刚……完"能直接接上的短语（完 → 刚吃完饭 / 刚看完书 / 刚干完活）。 */
function finishedPhraseOf(kind: string, purpose?: string | null): string {
  if (purpose === 'meal') return '吃完饭'
  if (purpose === 'sleep' || kind === 'sleep') return '睡醒'
  if (purpose === 'study') return '看完书'
  if (purpose === 'social') return '聊完天'
  if (kind === 'work') return '干完活'
  if (kind === 'meet') return '聊完'
  if (kind === 'rest') return '歇够了'
  return '忙完'
}

/** 活动类型 → "正在……"的进行时短语。 */
function doingPhraseOf(kind: string, purpose?: string | null): string {
  if (purpose === 'meal') return '正在吃饭'
  if (purpose === 'sleep' || kind === 'sleep') return '正在睡觉'
  if (purpose === 'study') return '正在看书'
  if (purpose === 'social') return '正在跟人聊天'
  if (kind === 'work') return '正在干活'
  if (kind === 'meet') return '正在聊天'
  if (kind === 'rest') return '在歇着'
  return '在忙着'
}

/** 这个人最近一条活动；读账本，不编。 */
function latestActivityOf(world: World, agentId: string): Activity | null {
  let latest: Activity | null = null
  for (const activity of world.activities ?? []) {
    if (activity.agentId !== agentId) continue
    if (latest === null || activity.startedAt > latest.startedAt) latest = activity
  }
  return latest
}

/** 这个人现在手头是什么（短信回复用；实在没有就说"闲着"）。 */
function currentSituation(world: World, agent: Agent): string {
  const live = agent.activityId === undefined
    ? null
    : (world.activities ?? []).find((activity) => activity.id === agent.activityId) ?? null
  if (live !== null) return doingPhraseOf(live.kind, live.purpose)
  if (agent.state === 'walking' || agent.state === 'traveling') return '在路上'
  if (agent.carrying !== null) return '手上还有张单'
  const latest = latestActivityOf(world, agent.id)
  // 只把**今天**结束的活动当成"刚做完"：昨天的事说"刚"就是撒谎。
  if (latest !== null && latest.endedAt !== undefined && dayOf(latest.endedAt) === dayOf(world.tick)) {
    return '刚' + finishedPhraseOf(latest.kind, latest.purpose)
  }
  return '这会儿闲着'
}

/** 情绪：从真实需求推，缺省（老存档没有 needs）按"还行"。 */
function moodOf(agent: Agent): string {
  const needs = needsOf(agent)
  if (needs.energy < 30) return '有点累'
  if (needs.hunger < 30) return '有点饿'
  if (needs.social < 35) return '想找人说说话'
  if (needs.energy > 85 && needs.hunger > 75) return '精神挺足'
  return '还行'
}

/** 性格：只用来决定说话语气，不制造"人设剧情"。 */
function toneOf(agent: Agent): 'brisk' | 'warm' {
  return (agent.traits?.diligence ?? 0.5) >= 0.65 ? 'brisk' : 'warm'
}

/** 这个人此刻能不能立刻接受玩家指令（与 sim/step.ts 的 applyAgentActivity 同一判据）。 */
export function canTakePlayerDirective(agent: Agent): boolean {
  return agent.state === 'idle' &&
    agent.carrying === null &&
    agent.activityId === undefined &&
    agent.activityUntil === undefined &&
    agent.targetStation === null &&
    agent.path.length === 0
}
/**
 * 玩家短信的**规则回复**（没有会话/没有模型时的兜底）。
 *
 * @param world - 世界。
 * @param agentId - 收信角色。
 * @param input.content - 玩家原话。
 * @param input.placeName - 玩家话里点到的地点名（parseDirective 认出来的）；null = 没有明确指令。
 * @returns null = 世界或角色不存在（调用方按"没人回"处理）；否则一定有可回的话。
 */
export function smsRuleReply(
  world: World,
  agentId: string,
  input: { content: string; placeName: string | null; missingPlace?: string | null },
): SmsRuleReply | null {
  const agent = world.agents.find((item) => item.id === agentId)
  if (agent === undefined) return null

  const situation = currentSituation(world, agent)
  const mood = moodOf(agent)
  const place = placeNameOf(world, agent.placeId)
  const tone = toneOf(agent)

  // ── ⓪ 玩家点了一个这个世界里没有的地方：那是"去不了"，要说出来（不能不置可否）──
  if (input.placeName === null && (input.missingPlace ?? null) !== null) {
    return { text: clip('「' + String(input.missingPlace) + '」这边我这儿没有，是不是说错了？'), accepted: false }
  }

  // ── ① 玩家点了一个地方：回执必须是"去 / 不去"，而且与真实能不能去一致 ──
  if (input.placeName !== null) {
    const where = input.placeName
    if (canTakePlayerDirective(agent)) {
      const head = tone === 'brisk' ? '行，' : '好呀，'
      return { text: clip(head + '我这就去' + where + '。'), accepted: true }
    }
    // 拒绝也要说清楚"为什么现在不行"——空口说"不行"玩家只会再发一遍。
    return { text: clip('现在走不开，我' + situation + '。' + where + '等我忙完再去。'), accepted: false }
  }

  // ── ② 没有指令：按"他在哪、在干嘛、心情如何"回一句，并接住对方的话头 ──
  const asking = /[?？]|吗|呢|什么|啥|哪|怎么/.test(input.content)
  // "我在X，正在Y，还行。"——地点与状态之间要有标点，否则读起来是"我在小镇正在看书"。
  const where = place === '' ? '' : '我在' + place + '，'
  if (asking) {
    return { text: clip('在的。' + where + situation + '，' + mood + '。你那边怎么样？'), accepted: false }
  }
  const tail = tone === 'brisk' ? '有事你说。' : '晚点聊。'
  return { text: clip('收到。' + where + situation + '，' + mood + '。' + tail), accepted: false }
}

/** 账本里记一句"他说的话"（已完成、零时长；见文件头"代价"那段）。 */
function recordSpeech(world: World, input: { agentId: string; placeId: string; text: string; skill: string }): Activity {
  if (world.activities === undefined) world.activities = []
  world.activitySeq = (world.activitySeq ?? 0) + 1
  // 开始/结束各领一个日志水位：logs.ts 用它们各自算 record_entry_id，
  // 同一个水位会让"开始"和"完成"两条记录撞成同一个 id（前端看似丢了一条）。
  const startedLogSeq = nextLogSeq(world)
  const endedLogSeq = nextLogSeq(world)
  const activity: Activity = {
    id: 'act-' + String(world.activitySeq),
    agentId: input.agentId,
    kind: 'meet',
    purpose: 'social',
    skill: input.skill,
    placeId: input.placeId,
    stationId: null,
    trigger: { kind: 'self', text: input.text },
    status: 'completed',
    startedAt: world.tick,
    startedLogSeq,
    endsAt: world.tick,
    endedAt: world.tick,
    endedLogSeq,
  }
  world.activities.push(activity)
  return activity
}

/** 短信回复也进账本（对话流里能看见"他回过话"）；由 src/index.ts 在兜底路径上调。 */
export function recordSmsReply(world: World, agentId: string, text: string): Activity | null {
  const agent = world.agents.find((item) => item.id === agentId)
  if (agent === undefined) return null
  return recordSpeech(world, { agentId, placeId: agent.placeId, text: '（短信）' + text, skill: SMS_REPLY_SKILL })
}

/** 小聊账本条目：按"同一 tick 上两个人各一条"成对出现。 */
function chatEntriesOf(world: World): Activity[] {
  return (world.activities ?? []).filter((activity) => activity.skill === SMALLTALK_SKILL && activity.kind === 'meet')
}

/** 这一对今天已经聊了几次、上次是第几 tick（全部从账本里数）。 */
function pairHistoryOf(world: World, leftId: string, rightId: string): { count: number; lastTick: number | null } {
  const today = dayOf(world.tick)
  const byTick = new Map<number, Set<string>>()
  for (const entry of chatEntriesOf(world)) {
    if (dayOf(entry.startedAt) !== today) continue
    const set = byTick.get(entry.startedAt) ?? new Set<string>()
    set.add(entry.agentId)
    byTick.set(entry.startedAt, set)
  }
  let count = 0
  let lastTick: number | null = null
  for (const [tick, ids] of byTick) {
    if (!ids.has(leftId) || !ids.has(rightId)) continue
    count += 1
    if (lastTick === null || tick > lastTick) lastTick = tick
  }
  return { count, lastTick }
}

/** 这个人是不是刚结束一段活动——"完成一段活动后才有话"的判据。 */
function justFinishedSomething(world: World, agentId: string): boolean {
  const now = Math.floor(world.tick)
  return (world.activities ?? []).some((activity) =>
    activity.agentId === agentId &&
    activity.skill !== SMALLTALK_SKILL &&
    activity.skill !== SMS_REPLY_SKILL &&
    activity.endedAt !== undefined &&
    now - activity.endedAt >= 0 &&
    now - activity.endedAt <= AFTER_ACTIVITY_TICKS,
  )
}

/**
 * 他此刻能不能随口说句话。
 *
 * **不要求"完全闲着"**：真实的一天里，一段活动刚结束、下一步马上就开始（chooseLife 在同一 tick
 * 就把人派走了），严格"闲人"窗口几乎为空——实测一天 0 次。能不能说话与"有没有正在进行的事"
 * 是两件事：说一句不改变任何状态（见文件头"代价"），所以只排除**明显说不成话**的情形：
 * 睡着、被卡住、正在跟别人聊、在路上（换场所了）。
 * `carrying` 仍要排除：押着工单的人不该被闲聊打扰（那张单可能正被外部盯着进度）。
 */
function canChat(agent: Agent): boolean {
  if (agent.carrying !== null) return false
  return agent.state !== 'sleeping' && agent.state !== 'blocked' &&
    agent.state !== 'talking' && agent.state !== 'traveling'
}

/** 拼一句开场白：他是谁、在做什么、什么心情。 */
function openerOf(world: World, speaker: Agent, listener: Agent): string {
  const rng = createRng((world.seed ^ seedFromString('smalltalk:open:' + String(world.tick) + ':' + speaker.id + ':' + listener.id)) >>> 0)
  const mood = moodOf(speaker)
  const latest = latestActivityOf(world, speaker.id)
  const verb = finishedPhraseOf(latest?.kind ?? 'rest', latest?.purpose)
  const templates = [
    listener.name + '，我刚' + verb + '，' + mood + '。你呢？',
    '哎，' + listener.name + '，我刚' + verb + '，' + mood + '。',
    listener.name + '，' + (placeNameOf(world, speaker.placeId) || '这边') + '人不多，我刚' + verb + '，' + mood + '。',
  ]
  return clip(templates[rng.int(templates.length)] ?? '')
}

/** 拼一句应答：接住对方的话，说自己。 */
function replyOf(world: World, speaker: Agent, listener: Agent): string {
  const rng = createRng((world.seed ^ seedFromString('smalltalk:reply:' + String(world.tick) + ':' + speaker.id + ':' + listener.id)) >>> 0)
  const mood = moodOf(speaker)
  const latest = latestActivityOf(world, speaker.id)
  const verb = finishedPhraseOf(latest?.kind ?? 'rest', latest?.purpose)
  const templates = [
    '我也刚' + verb + '，' + mood + '。',
    '嗯，' + mood + '。等会儿还得接着忙。',
    '听见了。我这会儿' + mood + '，刚' + verb + '。',
  ]
  return clip(templates[rng.int(templates.length)] ?? '')
}

/**
 * 本 tick 有没有人要搭话；有就写进账本（两条），返回这一轮。
 *
 * **会就地修改 world.activities**（与 mailbox.sendMessages 同一种"阶段函数就地改世界"）。
 * 不发事件：/api/game/logs/recent 读的就是账本，src/index.ts 按账本水位推气泡与对话流。
 */
export function advanceSmallTalk(world: World): SmallTalkTurn[] {
  const minute = minuteOf(world.tick)
  if (minute < DAY_START || minute >= DAY_END) return []

  // 触发条件：**刚结束一段活动**的人（这就是"完成一段活动后"）+ 同场所另一个说得上话的人。
  const finishers = world.agents.filter((agent) => canChat(agent) && justFinishedSomething(world, agent.id))
  if (finishers.length === 0) return []
  const talkable = world.agents.filter(canChat)

  const places = [...new Set(finishers.map((agent) => agent.placeId))].sort()
  for (const placeId of places) {
    const here = talkable
      .filter((agent) => agent.placeId === placeId)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    const starters = here.filter((agent) => finishers.some((finisher) => finisher.id === agent.id))
    if (here.length < 2 || starters.length === 0) continue
    // 每处场所每 tick 只掷一次骰子；同一 tick 只让**一对**人开口（多对就是刷屏）。
    const roll = createRng((world.seed ^ seedFromString('smalltalk:roll:' + String(world.tick) + ':' + placeId)) >>> 0)
    if (roll.next() >= TALK_CHANCE) continue

    const left = starters[roll.int(starters.length)]
    const others = here.filter((agent) => agent.id !== left?.id)
    const right = others[roll.int(others.length)]
    if (left === undefined || right === undefined) continue

    const history = pairHistoryOf(world, left.id, right.id)
    if (history.count >= PAIR_DAILY_MAX) continue
    if (history.lastTick !== null && Math.floor(world.tick) - history.lastTick < PAIR_MIN_GAP_TICKS) continue

    const opener = openerOf(world, left, right)
    const answer = replyOf(world, right, left)
    recordSpeech(world, { agentId: left.id, placeId, text: opener, skill: SMALLTALK_SKILL })
    recordSpeech(world, { agentId: right.id, placeId, text: answer, skill: SMALLTALK_SKILL })
    return [{
      atTick: Math.floor(world.tick),
      placeId,
      lines: [
        { agentId: left.id, toId: right.id, text: opener, atTick: Math.floor(world.tick) },
        { agentId: right.id, toId: left.id, text: answer, atTick: Math.floor(world.tick) },
      ],
    }]
  }
  return []
}

/**
 * 从账本水位之后取出新的小聊（配对成 turn），供 src/index.ts 推气泡与对话流。
 *
 * 为什么由 sim 配对、而不是让 app 自己猜：**同一 tick 两条 = 一对**是小聊的编码规则，
 * 规则属于产生它的模块；app 只需要"谁对谁说了什么"。
 *
 * @param cursor - 上次读到的 startedLogSeq（0 = 从头读）。
 */
export function spokenSince(world: World, cursor: number): { cursor: number; turns: SmallTalkTurn[] } {
  const fresh = chatEntriesOf(world)
    .filter((activity) => (activity.startedLogSeq ?? 0) > cursor)
    .sort((left, right) => (left.startedLogSeq ?? 0) - (right.startedLogSeq ?? 0))
  if (fresh.length === 0) return { cursor, turns: [] }

  const groups = new Map<number, Activity[]>()
  for (const activity of fresh) {
    groups.set(activity.startedAt, [...(groups.get(activity.startedAt) ?? []), activity])
  }
  const turns: SmallTalkTurn[] = []
  let next = cursor
  for (const [, entries] of [...groups].sort((left, right) => left[0] - right[0])) {
    for (const entry of entries) next = Math.max(next, entry.startedLogSeq ?? 0)
    const first = entries[0]
    const second = entries[1]
    if (first === undefined || second === undefined) continue
    turns.push({
      atTick: first.startedAt,
      placeId: first.placeId,
      lines: [
        { agentId: first.agentId, toId: second.agentId, text: first.trigger?.text ?? '', atTick: first.startedAt },
        { agentId: second.agentId, toId: first.agentId, text: second.trigger?.text ?? '', atTick: second.startedAt },
      ],
    })
  }
  return { cursor: next, turns }
}
