/**
 * 流程 9：/api 的分发层。
 *
 * ## 这个文件只做三件事
 *
 * 1. 按 (method, path) 查表，把请求交给领域模块的**纯投影**；
 * 2. 把投影结果写回 HTTP（状态码与 body 由投影给出）；
 * 3. 查不到表的路径走 shapeFor（已知空形状）→ 再查不到才是 501。
 *
 * **没有兜底 200 + {}。** 之前那个兜底让"这个端点做没做"变成不可判断：
 * 前端拿到 {} 只会静默画空，网络面板一片 200。现在未知路径显式 501 + code，
 * 并回一份 allow 列表（见 availability.ts）。
 *
 * ## 领域模块在哪
 *
 * - role-dossier.ts   角色档案的「记忆」「变化」
 * - player-panel.ts   互动额度 / 会话 / 姿态 / 换装建议 / 钱包
 * - notes.ts          便利贴与留言的存储 + 投影
 * - shop.ts           商店（无商品体系：空态 + 明确 code）
 * - platform.ts       推送 / 挂件 / 问卷 / 举报
 * - worlds.ts         世界与角色的写操作（明确拒绝）
 * - project.ts        快照、场景、角色卡
 * - registry.ts       目录与单条目录
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { REAL_CONFIG } from './data/config.js'
import { sceneByPlace } from './scene-key.js'
import { worldMapOf } from './world-map.js'
import { TICKS_PER_GAME_MINUTE } from './types.js'
import type { SmsStore } from './sms.js'
import { shapeFor } from './shapes.js'
import { logNoticesOf, logsOf } from './logs.js'
import { projectRecap } from './recap.js'
import { projectBulletins } from './bulletins.js'
import { personalityDimensions } from './personality.js'
import { projectMarket } from './market.js'
import { projectRegistry, projectRegistryEntry } from './registry.js'
import { projectRelationshipMap } from './relations.js'
import { gameClockOf } from './game-clock.js'
import type { NoteStore } from './notes.js'
import { ALLOWED_PATHS, notImplemented, refused, CODES } from './availability.js'
import { projectRoleChanges, projectRoleMemories } from './role-dossier.js'
import {
  projectConversation,
  projectInteractionQuota,
  projectOutfitSuggestion,
  projectPlayerShop,
  projectStance,
  projectWalletSync,
} from './player-panel.js'
import {
  projectShopEnergy,
  projectShopEntries,
  projectShopMonthCard,
  projectShopMutation,
  projectShopOrders,
  projectShopOverview,
} from './shop.js'
import {
  projectDeleteAccountRefusal,
  projectRegisterRefusal,
  projectPushDevices,
  projectPushOpened,
  projectPushRegister,
  projectReportReceipt,
  projectSurveyCurrent,
  projectSurveySubmit,
  projectWidgetSession,
} from './platform.js'
import { projectRoleCreateRefusal, projectRoleDeleteRefusal, projectWorldCreateRefusal } from './worlds.js'
import type { WorldLike } from './types.js'
import {
  appearanceOf,
  epochOf,
  projectRoleCard,
  projectScene,
  projectSnapshot,
  projectWorldCard,
  presencesForMap,
  type ProjectOptions,
} from './project.js'

/** 路由上下文：一律靠注入，方便单测不启服务。 */
export interface RouteContext {
  opts: ProjectOptions
  account: { email: string; password: string }
  getWorld: () => WorldLike | null
  token: () => string
  log?: (line: string) => void
  /** 短信线程存储（世界侧，线程不属于会话）。 */
  sms: SmsStore
  /**
   * R688：玩家一说话，世界就该活着。
   *
   * 现场：玩家让角色去公司，角色答应「现在就动身」，却一动不动——因为世界是停的
   *（省 token 的默认策略），停着的世界不推进 tick，命令永远不执行，玩家看不到任何动作反馈。
   * 这个回调由组合根注入：收到玩家消息时把推进叫醒（只花 tick，不花模型调用）。
   */
  ensureRunning?: (() => void) | undefined
  /** 便利贴存储（玩家输入，进程内存）。 */
  notes: NoteStore
  /** SSE 通道的当前连接数（给诊断端点用）。 */
  streamClients?: () => number
  realtimeSeq?: () => number
}

type Json = Record<string, unknown>

/** 一条路由的结果：状态码 + 响应体（投影不碰 HTTP）。 */
interface ApiReply {
  status: number
  body: unknown
}

/** 处理器拿到的只读请求视图；需要 body 时才调用 readBody。 */
interface ApiRequest {
  ctx: RouteContext
  req: IncomingMessage
  url: URL
  path: string
  method: string
  body: () => Promise<Json>
}

type ApiHandler = (request: ApiRequest) => ApiReply | Promise<ApiReply>

interface ApiRoute {
  method?: string
  path: string | RegExp
  handle: ApiHandler
}

const WALLET = { balance: 128000, currency: 'CNY' }

/** 本地单机账号：token 由账号派生，进程生命周期内不变。 */
function sessionBody(ctx: RouteContext): Json {
  return {
    access_token: ctx.token(),
    refresh_token: ctx.token(),
    user_id: 'u-local',
    is_admin: true,
    locale: 'zh',
  }
}

/**
 * 短信消息 → 原版手机界面读的字段。
 *
 * R474：原版按 from_role_id === 当前角色 判断「这条是不是我说的」。
 * 玩家与角色共用同一个视图 id（viewerRoleId），对端因此用线程 id 代指。
 */
function messageOf(
  message: {
    messageRowId: number
    threadId: string
    senderRoleId: string
    senderName: string
    content: string
    sentAt: string
    tick?: number | undefined
    isSelf: boolean
  },
  viewerId: string,
  peerRoleId: string,
): Json {
  const peerId = peerRoleId === viewerId ? 'thread:' + peerRoleId : peerRoleId
  return {
    message_id: message.messageRowId,
    message_row_id: message.messageRowId,
    thread_id: message.threadId,
    from_role_id: message.isSelf ? viewerId : peerId,
    to_role_id: message.isSelf ? peerId : viewerId,
    from_name: message.isSelf ? '我' : message.senderName,
    to_name: '',
    media_type: 'text',
    read_at: message.sentAt,
    sender_role_id: message.senderRoleId,
    sender_name: message.senderName,
    content: message.content,
    // R689：短信气泡上的时间是**游戏历**。原来直接用现实 ISO，前端按 0001-01-01 原点换算，
    // 于是显示成「第739961天」——2026 年距 0001 年的天数。有 tick 就换算，没有才退回原值。
    sent_at: message.tick === undefined ? message.sentAt : gameSentAtOf(message.tick),
    is_self: message.isSelf,
  }
}

/** 短信路由里的「我」：配置优先，空则落到世界第一个角色（与原版快照一致）。 */
/** R689：世界 tick → 游戏历 ISO（与前端 pr() 同一原点 0001-01-01）。 */
function gameSentAtOf(tick: number): string {
  return gameClockOf(tick * TICKS_PER_GAME_MINUTE).currentDatetime
}

function smsViewerId(ctx: RouteContext): string {
  if (ctx.opts.viewerRoleId !== '') return ctx.opts.viewerRoleId
  return ctx.getWorld()?.agents[0]?.id ?? ''
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

function readBody(req: IncomingMessage): Promise<Json> {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 1_000_000) raw = raw.slice(0, 1_000_000)
    })
    req.on('end', () => {
      try {
        const parsed: unknown = raw === '' ? {} : JSON.parse(raw)
        resolve(typeof parsed === 'object' && parsed !== null ? (parsed as Json) : {})
      } catch {
        resolve({})
      }
    })
    req.on('error', () => resolve({}))
  })
}

/** 400：参数不合法（给机器码，前端能显示原因）。 */
function badRequest(code: string, message: string): ApiReply {
  return { status: 400, body: { detail: { code, message } } }
}

/** 日志响应：recent 与 catch-up 共用同一份投影，保证字段同源。 */
function logsBody(ctx: RouteContext, which: 'recent' | 'catchUp', query: URLSearchParams): Json {
  const world = ctx.getWorld()
  return logsOf({
    epoch: epochOf(world ?? { id: ctx.opts.worldId }),
    activities: world?.activities ?? [],
    logSeq: world?.logSeq,
    notices: logNoticesOf(world?.events ?? []),
    nameOf: (agentId) => world?.agents.find((agent) => agent.id === agentId)?.name ?? agentId,
    placeOf: (placeId) => world?.places?.find((place) => place.id === placeId) ?? null,
    query,
  })[which]
}

/** 世界快照：快照与 SSE connected 用同一份投影。 */
function snapshotOf(ctx: RouteContext): Json {
  const world = ctx.getWorld()
  return projectSnapshot(world as WorldLike, {
    ...ctx.opts,
    phone: ctx.sms.signal(),
    realtimeSeq: ctx.realtimeSeq?.(),
    notes: ctx.notes,
  })
}

/** 玩家商店的写操作（本镇没有商品体系，一律明确拒绝）。 */
const SHOP_MUTATIONS = [
  '/shop/apple/cancel',
  '/shop/apple/checkout',
  '/shop/apple/transaction',
  '/shop/boost',
  '/shop/cancel-checkout',
  '/shop/checkout',
  '/shop/entry-ticket',
  '/shop/items/use',
  '/shop/refresh',
]

/**
 * 分发表。顺序 = 匹配顺序：具体路径写在通配之前。
 */
const ROUTES: readonly ApiRoute[] = [
  {
    path: '/__slowvale/health',
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      return {
        status: 200,
        body: {
          ok: true,
          world: world === null ? null : { id: world.id, tick: world.tick, agents: world.agents.length },
          streamClients: ctx.streamClients?.() ?? 0,
        },
      }
    },
  },

  // ── 身份：本地单机，账号是配置里的固定值，token 只是占位 ──────────────
  {
    method: 'POST',
    path: '/auth/login',
    handle: async ({ ctx, body }) => {
      const input = await body()
      if (input['email'] !== ctx.account.email || input['password'] !== ctx.account.password) {
        return { status: 401, body: { detail: { code: 'invalid_credentials', message: '邮箱或密码错误' } } }
      }
      return { status: 200, body: sessionBody(ctx) }
    },
  },
  { path: '/auth/refresh', handle: ({ ctx }) => ({ status: 200, body: sessionBody(ctx) }) },
  // 本地单机只有配置里的固定账号：注册/删号明确拒绝，不假装成功。
  { method: 'POST', path: '/auth/register', handle: () => ({ status: 200, body: projectRegisterRefusal() }) },
  { method: 'POST', path: '/auth/delete-account', handle: () => ({ status: 200, body: projectDeleteAccountRefusal() }) },
  {
    path: '/auth/me',
    handle: ({ ctx }) => ({
      status: 200,
      body: {
        user_id: 'u-local',
        email: ctx.account.email,
        is_admin: true,
        locale: 'zh',
        display_name: 'Local',
        created_at: ctx.opts.startDate + 'T00:00:00Z',
        preferences: { locale: 'zh' },
      },
    }),
  },
  {
    method: 'POST',
    path: '/auth/select-role',
    handle: async ({ ctx, body }) => {
      // R570：这里原来只回显 id、没有真的切换观众角色，于是快照里的 viewer_role_id 永远是 agent-1。
      const input = await body()
      const wanted = String(input['role_id'] ?? ctx.opts.viewerRoleId)
      const known = ctx.getWorld()?.agents.some((agent) => agent.id === wanted) === true
      if (known) ctx.opts.viewerRoleId = wanted
      return { status: 200, body: { world_id: ctx.opts.worldId, role_id: known ? wanted : ctx.opts.viewerRoleId } }
    },
  },
  {
    path: '/config',
    handle: () => ({
      // 线上真实配置原样返回：这些键前端硬校验，自己拼总会漏。
      status: 200,
      body: {
        ...REAL_CONFIG,
        scene_by_place: { ...REAL_CONFIG.scene_by_place, ...sceneByPlace },
        // R597：城市地图的几何（节点位置 + 连线）。真实配置里没有这一块，缺了前端
        // 拿到空表 → 节点没名字、聚不出街区、点不动。
        world_map: worldMapOf(),
      },
    }),
  },

  // ── 目录：能力表 / 工位配方 / 单条详情 ─────────────────────────────────
  {
    method: 'GET',
    path: /^\/registry\/(items|recipes)$/,
    handle: ({ ctx, path }) => ({
      status: 200,
      body: projectRegistry(ctx.getWorld(), path.endsWith('/items') ? 'items' : 'recipes'),
    }),
  },
  {
    method: 'GET',
    path: /^\/registry\/[^/]+$/,
    handle: ({ ctx, path }) => ({ status: 200, body: projectRegistryEntry(ctx.getWorld(), path.slice('/registry/'.length)) }),
  },
  { method: 'POST', path: '/admission-invites/check', handle: () => ({ status: 200, body: { allowed: true } }) },

  // ── 问卷 / 推送 / 挂件（平台功能，本镇不支持）──────────────────────────
  { method: 'GET', path: '/survey/current', handle: () => ({ status: 200, body: projectSurveyCurrent() }) },
  { method: 'POST', path: '/survey/current/submit', handle: () => ({ status: 200, body: projectSurveySubmit() }) },
  { method: 'GET', path: '/push/devices', handle: () => ({ status: 200, body: projectPushDevices() }) },
  { method: 'POST', path: '/push/devices', handle: () => ({ status: 200, body: projectPushRegister() }) },
  {
    method: 'POST',
    path: /^\/push\/devices\/[^/]+\/opened$/,
    handle: ({ path }) => ({ status: 200, body: projectPushOpened(path.split('/')[3] ?? '') }),
  },
  { method: 'POST', path: '/widget/session', handle: () => ({ status: 200, body: projectWidgetSession() }) },

  // ── 商店（无商品体系：读给空态，写明确拒绝）────────────────────────────
  { method: 'POST', path: '/shop/overview', handle: () => ({ status: 200, body: projectShopOverview() }) },
  { method: 'GET', path: '/shop/entries', handle: () => ({ status: 200, body: projectShopEntries() }) },
  { method: 'GET', path: '/shop/orders', handle: () => ({ status: 200, body: projectShopOrders() }) },
  {
    method: 'GET',
    path: '/shop/month-card',
    handle: ({ url }) => ({ status: 200, body: projectShopMonthCard(url.searchParams.get('role_id')) }),
  },
  { method: 'POST', path: '/shop/energy', handle: () => ({ status: 200, body: projectShopEnergy() }) },
  ...SHOP_MUTATIONS.map((path): ApiRoute => ({
    method: 'POST',
    path,
    handle: () => ({ status: 200, body: projectShopMutation(path) }),
  })),

  // ── 玩家面板 ───────────────────────────────────────────────────────────
  { method: 'GET', path: '/game/player/shop', handle: () => ({ status: 200, body: projectPlayerShop() }) },
  {
    method: 'GET',
    path: '/game/player/stance',
    handle: ({ ctx, url }) => {
      const world = ctx.getWorld()
      return {
        status: 200,
        body: projectStance(world, url.searchParams.get('role_id') ?? ctx.opts.viewerRoleId),
      }
    },
  },
  {
    method: 'GET',
    path: '/game/player/interaction-quota',
    handle: () => ({ status: 200, body: projectInteractionQuota() }),
  },
  {
    method: 'GET',
    path: '/game/player/conversation',
    handle: ({ ctx, url }) => ({ status: 200, body: projectConversation(ctx.notes, url.searchParams.get('role_id')) }),
  },
  {
    method: 'POST',
    path: '/game/player/outfit-suggestion',
    handle: async ({ ctx, url, body }) => {
      const input = await body()
      const roleId = String(input['role_id'] ?? url.searchParams.get('role_id') ?? ctx.opts.viewerRoleId)
      return { status: 200, body: projectOutfitSuggestion(ctx.getWorld(), roleId) }
    },
  },
  {
    method: 'POST',
    path: '/game/player/personality-reset',
    handle: () => ({
      // 性格由世界字段派生（见 personality.ts）；没有可写入的持久层，就不假装能重置。
      status: 200,
      body: refused(CODES.noPersonalityReset, '性格由角色在世界里的状态派生，本镇不提供重置'),
    }),
  },
  {
    method: 'POST',
    path: '/game/player/sticky-note',
    handle: async ({ ctx, url, body }) => {
      const input = await body()
      const roleId = String(input['role_id'] ?? url.searchParams.get('role_id') ?? '')
      const content = typeof input['content'] === 'string' ? input['content'].trim() : ''
      if (content === '') return badRequest('empty_content', '便利贴内容不能为空')
      if (content.length > 140) return badRequest('content_too_long', '便利贴最长 140 字')
      const world = ctx.getWorld()
      const day = gameClockOf(world?.tick ?? 0).dayNumber
      const note = ctx.notes.post({ content, roleId, createdAt: new Date().toISOString(), dayNumber: day })
      return {
        status: 200,
        body: { world_id: ctx.opts.worldId, role_id: roleId || ctx.opts.viewerRoleId, action_id: note.action_id, note: { content: note.content, valid_through_day: note.valid_through_day } },
      }
    },
  },
  {
    method: 'POST',
    path: '/game/player/sticky-note/clear',
    handle: async ({ ctx, url, body }) => {
      const input = await body()
      const roleId = String(input['role_id'] ?? url.searchParams.get('role_id') ?? '')
      const cleared = ctx.notes.clear({ roleId, createdAt: new Date().toISOString() })
      return {
        status: 200,
        body: {
          world_id: ctx.opts.worldId,
          role_id: roleId || ctx.opts.viewerRoleId,
          action_id: cleared?.action_id ?? null,
          cleared: cleared !== null,
          code: CODES.noteCleared,
        },
      }
    },
  },
  {
    method: 'POST',
    path: '/game/player/urgent-message',
    handle: async ({ ctx, url, body }) => {
      // 紧急留言真的写进该角色的短信线程（会触发回复器），不是一句 ok:true。
      const input = await body()
      const world = ctx.getWorld()
      const peerId = String(input['role_id'] ?? url.searchParams.get('role_id') ?? '')
      const content = typeof input['content'] === 'string' ? input['content'].trim() : ''
      if (world === null || peerId === '' || content === '') {
        return badRequest('urgent_message_incomplete', '缺少世界 / 角色 / 内容')
      }
      const peer = world.agents.find((agent) => agent.id === peerId)
      const threadId = 'thread:' + peerId
      ctx.sms.ensureThread(peerId, peer?.name ?? peerId)
      await ctx.sms.send({
        threadId,
        senderRoleId: ctx.opts.viewerRoleId,
        senderName: '我',
        content,
        sentAt: new Date().toISOString(),
        tick: world.tick,
      })
      return {
        status: 200,
        body: { ok: true, action_id: 'urgent-' + String(world.tick), role_id: peerId, delivered: true, code: CODES.messageStored },
      }
    },
  },
  {
    method: 'POST',
    path: '/game/player/message',
    handle: async ({ ctx, body }) => {
      const input = await body()
      // 左下角聊天框发 {role_id, content}；短信界面发 {thread_id, content}。
      const rawThreadId = typeof input['thread_id'] === 'string' ? input['thread_id'] : ''
      const rawRoleId = typeof input['role_id'] === 'string' ? input['role_id'] : ''
      const threadId = rawThreadId !== '' ? rawThreadId : rawRoleId !== '' ? 'thread:' + rawRoleId : ''
      const content = typeof input['content'] === 'string' ? input['content'] : ''
      const world = ctx.getWorld()
      if (threadId === '' || content.trim() === '' || world === null) {
        return { status: 200, body: { ok: false, messages: [] } }
      }
      const peerId = threadId.startsWith('thread:') ? threadId.slice('thread:'.length) : ''
      if (peerId !== '') {
        const peer = world.agents.find((agent) => agent.id === peerId)
        ctx.sms.ensureThread(peerId, peer?.name ?? peerId)
      }
      await ctx.sms.send({
        threadId,
        senderRoleId: ctx.opts.viewerRoleId,
        senderName: '我',
        content,
        sentAt: new Date().toISOString(),
        tick: world.tick,
      })
      // R688：玩家发了话，先把世界叫醒——否则命令排进队列也永远不会被执行。
      try {
        ctx.ensureRunning?.()
      } catch (error: unknown) {
        ctx.log?.('[sms] 唤醒世界失败：' + String(error))
      }
      const threadRoleId = threadId.startsWith('thread:') ? threadId.slice(7) : ''
      const thread = ctx.sms.get(threadId)
      const viewerId = smsViewerId(ctx)
      return {
        status: 200,
        body: {
          ok: true,
          messages: (thread?.messages ?? []).map((message) => messageOf(message, viewerId, thread?.peerRoleId ?? threadRoleId)),
        },
      }
    },
  },
  {
    method: 'POST',
    path: '/game/player/wallet/sync',
    handle: () => ({ status: 200, body: projectWalletSync(WALLET) }),
  },
  {
    method: 'POST',
    path: '/game/player/wallet/pay',
    handle: () => ({
      // 本镇没有支付通道：明确拒绝，不假装扣款成功。
      status: 200,
      body: refused(CODES.noPayment, '本镇没有支付通道，钱包不会扣款'),
    }),
  },
  {
    method: 'POST',
    path: '/game/report',
    handle: async ({ ctx, body }) => {
      const input = await body()
      const roleId = typeof input['role_id'] === 'string' ? input['role_id'] : null
      const reason = typeof input['reason'] === 'string' ? input['reason'] : null
      ctx.log?.('[slowvale] report role=' + String(roleId) + ' reason=' + String(reason))
      return {
        status: 200,
        body: projectReportReceipt({ roleId, reason, now: new Date().toISOString(), seq: Date.now() }),
      }
    },
  },

  // ── 角色档案：记忆 / 变化 ───────────────────────────────────────────────
  {
    method: 'GET',
    path: '/game/role-memories',
    handle: ({ ctx, url }) => ({
      status: 200,
      body: projectRoleMemories(ctx.getWorld(), ctx.opts, {
        role_id: url.searchParams.get('role_id'),
        kind: url.searchParams.get('kind'),
        before_day: url.searchParams.get('before_day'),
        before_id: url.searchParams.get('before_id'),
      }),
    }),
  },
  {
    method: 'GET',
    path: '/game/role-changes',
    handle: ({ ctx, url }) => ({
      status: 200,
      body: projectRoleChanges(ctx.getWorld(), ctx.opts, {
        role_id: url.searchParams.get('role_id'),
        days: url.searchParams.get('days'),
      }),
    }),
  },

  // ── 世界与角色 ─────────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/world/list',
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      return { status: 200, body: { worlds: world === null ? [] : [projectWorldCard(world, ctx.opts)] } }
    },
  },
  {
    method: 'GET',
    path: /^\/world\/[^/]+\/info$/,
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      const card = world === null ? {} : projectWorldCard(world, ctx.opts)
      return {
        status: 200,
        // 角色页真正读的是这里的 roles（不是 /role/list）。
        body: { ...card, roles: world === null ? [] : world.agents.map((agent) => projectRoleCard(world, agent, ctx.opts)) },
      }
    },
  },
  {
    method: 'GET',
    path: /^\/world\/[^/]+\/bulletins$/,
    handle: ({ ctx }) => ({ status: 200, body: projectBulletins(ctx.getWorld()) }),
  },
  { method: 'POST', path: '/world/create', handle: () => ({ status: 200, body: projectWorldCreateRefusal() }) },
  {
    method: 'GET',
    path: /^\/role\/world\/[^/]+\/characters$/,
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      return {
        status: 200,
        body: { roles: world === null ? [] : world.agents.map((agent) => projectRoleCard(world, agent, ctx.opts)) },
      }
    },
  },
  {
    method: 'GET',
    path: '/role/creation-tags',
    handle: () => ({ status: 200, body: { dimensions: personalityDimensions() } }),
  },
  {
    method: 'GET',
    path: '/role/list',
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      return {
        status: 200,
        body: { roles: world === null ? [] : world.agents.map((agent) => projectRoleCard(world, agent, ctx.opts)) },
      }
    },
  },
  { method: 'POST', path: '/role/create', handle: () => ({ status: 200, body: projectRoleCreateRefusal() }) },
  {
    method: 'POST',
    path: /^\/role\/[^/]+\/delete$/,
    handle: ({ path }) => ({ status: 200, body: projectRoleDeleteRefusal(path.split('/')[2] ?? '') }),
  },

  // ── 世界状态：进游戏的两条命脉 ─────────────────────────────────────────
  {
    method: 'GET',
    path: '/game/state/world',
    handle: ({ ctx }) => {
      if (ctx.getWorld() === null) return { status: 503, body: { detail: { code: 'no_world', message: '世界还没起来' } } }
      return { status: 200, body: snapshotOf(ctx) }
    },
  },
  {
    method: 'GET',
    path: '/game/state/scene',
    handle: ({ ctx, url }) => {
      const world = ctx.getWorld()
      if (world === null) return { status: 503, body: { detail: { code: 'no_world', message: '世界还没起来' } } }
      const requested = url.searchParams.get('scene')
      const sceneOpts = requested === null ? ctx.opts : { ...ctx.opts, scene: requested }
      return {
        status: 200,
        body: projectScene(world, { ...sceneOpts, phone: ctx.sms.signal(), realtimeSeq: ctx.realtimeSeq?.(), notes: ctx.notes }),
      }
    },
  },

  // ── 短信 ───────────────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/game/phone/sms/threads',
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      for (const agent of world?.agents ?? []) {
        if (agent.id === ctx.opts.viewerRoleId) continue
        ctx.sms.ensureThread(agent.id, agent.name)
      }
      // R474：原版列表读 preview.*（缺 preview 会直接整块崩）。
      const threads = ctx.sms.list().filter((thread) => thread.messages.length > 0).map((thread) => {
        const last = thread.messages[thread.messages.length - 1]
        return {
          thread_id: thread.threadId,
          peer_role_id: thread.peerRoleId,
          peer_name: thread.peerName,
          last_message: thread.lastContent,
          // R689：线程列表上的时间也走游戏历（同 messageOf 的理由）。
          last_sent_at: last?.tick === undefined ? thread.lastSentAt : gameSentAtOf(last.tick),
          unread_count: thread.unread,
          preview: {
            message_id: last?.messageRowId ?? null,
            content: last?.content ?? '',
            media_type: 'text',
            from_me: last?.isSelf ?? false,
            sent_at: last?.tick === undefined ? (last?.sentAt ?? '') : gameSentAtOf(last.tick),
          },
        }
      })
      return { status: 200, body: { threads, unread_total: ctx.sms.unreadTotal() } }
    },
  },
  {
    method: 'GET',
    path: '/game/phone/sms/thread',
    handle: ({ ctx, url }) => {
      const threadId = url.searchParams.get('thread_id') ?? ''
      ctx.sms.markRead(threadId)
      const thread = ctx.sms.get(threadId)
      if (thread === null) {
        return { status: 200, body: { thread_id: threadId, peer_name: null, messages: [], has_more: false, next_before_message_id: null } }
      }
      const viewerId = smsViewerId(ctx)
      return {
        status: 200,
        body: {
          thread_id: thread.threadId,
          peer_name: thread.peerName,
          messages: thread.messages.map((message) => messageOf(message, viewerId, thread.peerRoleId)),
          has_more: false,
          next_before_message_id: null,
        },
      }
    },
  },

  // ── 日志 / 回顾 ────────────────────────────────────────────────────────
  { method: 'GET', path: '/game/logs/recent', handle: ({ ctx, url }) => ({ status: 200, body: logsBody(ctx, 'recent', url.searchParams) }) },
  { method: 'GET', path: '/game/logs/catch-up', handle: ({ ctx, url }) => ({ status: 200, body: logsBody(ctx, 'catchUp', url.searchParams) }) },
  {
    // R616：城市地图的在场名单。shapes.ts 里原本写死空数组，导致场所详情"现在没有人在这里"。
    method: 'GET',
    path: '/game/map/presences',
    handle: ({ ctx }) => {
      const world = ctx.getWorld()
      return { status: 200, body: world === null ? { presences: [] } : presencesForMap(world) }
    },
  },
  {
    method: 'GET',
    path: '/game/recap',
    handle: ({ ctx, url }) => ({ status: 200, body: projectRecap(ctx.getWorld(), ctx.opts, url.searchParams.get('role_id')) }),
  },

  // ── 角色档案 / 关系 / 市场 ──────────────────────────────────────────────
  {
    method: 'GET',
    path: '/game/role-profile',
    handle: ({ ctx, url }) => {
      const world = ctx.getWorld()
      const wanted = url.searchParams.get('role_id') ?? ctx.opts.viewerRoleId
      const agent = world === null ? null : (world.agents.find((candidate) => candidate.id === wanted) ?? world.agents.find((candidate) => candidate.id === ctx.opts.viewerRoleId) ?? world.agents[0] ?? null)
      // R570：档案复用角色卡再补字段（手写第二份会漏 world_id）。
      const profile = agent === null || world === null ? {} : {
        ...projectRoleCard(world, agent, ctx.opts),
        display_name: agent.name,
        money: 128000,
        wallet: WALLET,
        finance: { money: 128000, balance: 128000, transactions: [] },
        assets: { items: [], entries: [] },
        attributes: {},
        attribute_effects: { sources: [], totals: {} },
        titles: [],
        memories: [],
        changes: [],
      }
      return {
        status: 200,
        body: {
          world_id: ctx.opts.worldId,
          world_name: world?.name ?? ctx.opts.worldId,
          role_id: agent === null ? null : agent.id,
          role: profile,
          attribute_effects: { sources: [], totals: {} },
          memories: [],
          changes: [],
          relationship: { friends: [], blocked: [] },
        },
      }
    },
  },
  { method: 'GET', path: '/game/blocks', handle: () => ({ status: 200, body: { blocked_role_ids: [] } }) },
  { method: 'GET', path: '/game/market', handle: ({ ctx }) => ({ status: 200, body: projectMarket(ctx.getWorld()) }) },
  {
    method: 'GET',
    path: '/game/relationship-map',
    handle: ({ ctx }) => ({ status: 200, body: projectRelationshipMap(ctx.getWorld(), ctx.opts.viewerRoleId) }),
  },
  {
    method: 'POST',
    path: '/game/stream-ticket',
    handle: ({ ctx }) => ({ status: 200, body: { ticket: ctx.token() } }),
  },
]

function matches(pattern: string | RegExp, path: string): boolean {
  return typeof pattern === 'string' ? pattern === path : pattern.test(path)
}

/** 处理一个 /api 请求。返回是否已处理（false 时交给静态层）。 */
export async function handleApi(
  ctx: RouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  if (!url.pathname.startsWith('/api')) return false
  const path = url.pathname.slice(4) || '/'
  const method = (req.method ?? 'GET').toUpperCase()
  let bodyPromise: Promise<Json> | null = null
  const body = (): Promise<Json> => {
    bodyPromise ??= readBody(req)
    return bodyPromise
  }

  for (const route of ROUTES) {
    if (route.method !== undefined && route.method !== method) continue
    if (!matches(route.path, path)) continue
    const reply = await route.handle({ ctx, req, url, path, method, body })
    sendJson(res, reply.status, reply.body)
    return true
  }

  // 结构层：已知形状的端点一律给合法空结构。前端对空态有兜底，对缺字段没有。
  const shaped = shapeFor(method, path)
  if (shaped !== null) {
    sendJson(res, 200, shaped)
    return true
  }

  // 未登记：501 + code + allow 列表。不再回 200 + {}（那会让"做没做"无法判断）。
  const fallback = notImplemented(path)
  ctx.log?.('[slowvale] 未实现端点被请求：' + path)
  sendJson(res, fallback.status, fallback.body)
  return true
}

/** 诊断用：账本里登记过的路径（测试与 501 响应用同一份名单）。 */
export { ALLOWED_PATHS }
