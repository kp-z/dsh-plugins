/**
 * 把一句人话变成一条世界指令。
 *
 * 为什么要有这一层：短信/会话里的回复是自然语言，世界只认「去哪个地点、做什么」。
 * 这一层只做**词表匹配**（地点的 label 与常见别名），不做任何"智能推断"——
 * 匹配不到就返回 null，由调用方决定怎么回（比如请对方说得具体点）。
 *
 * 依据：地点清单来自 stage.ts 的 DEFAULT_CIRCUIT（这些 id 是前端规则表能命中的）。
 */

export interface Directive {
  /** work = 到工位干活；rest = 回家；visit = 只是过去待着。 */
  kind: 'work' | 'rest' | 'visit'
  placeId: string
  /** 命中的词，便于回执时说明"我是因为听到什么才这么做的"。 */
  matched: string
}

interface PlaceLike {
  id: string
  label: string
  asset: string
}

/** 每个地点额外认的别名（label 本身也会匹配）。 */
const ALIASES: Record<string, string[]> = {
  'place:office.tech_company_1': ['办公室', '公司', '上班', '工位', 'tech_company'],
  'place:residential.apartment_1': ['公寓', '家', '回去', '回家', '睡觉'],
  'place:residential.mini_market': ['便利店', '超市', '买东西'],
  'place:commercial.city_restaurant': ['餐馆', '吃饭', '餐厅'],
  'place:downtown.city_gym': ['健身房', '锻炼', '运动'],
  'place:outdoor.sunset_beach': ['海滩', '海边', '散步'],
}

const WORK_WORDS = ['工作', '上班', '干活', '打工']

/**
 * task-81：动作承诺的判据——承诺词与动作词要**挨在一起**，中间不许夹否定。
 *
 * 反例（不该算承诺）：「我马上不去了」（承诺词后紧跟"不"）、「就不去」。
 * 正例：「我这就去」「马上过去」「等我收拾一下就过去」「做完就去」。
 * 位置上限 4 个字：够接住「这就过去」「就动身过去」，又不会把两句话凑成一句。
 */
const COMMITMENT = /(?:这就|马上|立刻|现在就|一会(?:儿)?就|等下就|待会(?:儿)?就|回头就|[就便])[^。，,！!？?；;不没别]{0,4}?(?:去|过去|过来|到|出发|动身|出门)/

/**
 * task-81：模型回复里的**动作承诺**。
 *
 * 为什么不能直接复用 parseDirective：它只回答"这句话里点到哪个地方"，
 * 而"提到公司"不等于"答应现在去公司"。所以先过承诺判据，再取地点。
 *
 * 目标地点按可靠性取两层，取不到就返回 null（**不猜**）：
 * 1. 回复原文点名的地点（parseDirective，同一套词表）；
 * 2. 玩家这条短信点名的地点（调用方已解析好的 fallback）——"这就过去"的"过去"指的是那条短信里的地方。
 */
export function commitmentDirectiveOf(
  replyText: string,
  places: readonly PlaceLike[],
  fallback: Directive | null = null,
): Directive | null {
  if (!COMMITMENT.test(replyText)) return null
  return parseDirective(replyText, places) ?? fallback
}

/**
 * R596：玩家**明确的立刻命令**（「现在马上去公司」「立刻去健身房」）。
 *
 * 为什么要单独判：承诺是模型说了"我这就去"才动；而命令是玩家说了算——
 * 模型回"等我吃完"也不能让玩家白等。命中后由组合根**直接入队**，模型只负责叙述。
 * 判据保守：必须同时有"立刻类词"和"地点"，避免把闲聊（"我马上到家了"）当成命令。
 */
/**
 * R598：**位移命令**的句式判据。
 *
 * R596 用"立刻类词 + 地点"两个条件，结果把「马上给我看下 qviz_service 的目录地址」
 * 判成了命令——里面有"马上"、也有"公司"（当名词用），于是角色立刻跑去办公室，
 * 还把真正的回答吞掉了。真正要判的是**祈使位移**：立刻词与位移动词挨在一起。
 */
const MOVE_VERB = '(?:去|到|回|来|过去|过来|上班|待着|be at)'
const ORDER_PATTERNS: readonly RegExp[] = [
  // 「马上(立刻)去公司」「现在就回公寓」
  new RegExp('(?:立刻|马上|立即|现在就|现在立刻|赶紧|赶快|快点)[^。，,！!？?；;]{0,4}' + MOVE_VERB),
  // 「去公司，马上」「回公寓一趟」
  new RegExp(MOVE_VERB + '[^。，,！!？?；;]{0,6}(?:立刻|马上|立即|现在就|一趟)'),
]

/**
 * R598：问句/要信息的话**永远不是命令**。
 *
 * 「马上给我看下 X 的目录地址」「你马上去哪？」都带立刻词，但玩家要的是答案不是位移。
 * 判据宁可漏判（把命令当聊天，角色可能不动）也不要误判（把提问变成跑腿，还吞掉回答）。
 */
const ASKING = /(看下|看一下|看看|查一下|查查|告诉我|多少|在哪|地址|目录|路径|怎么样|是什么|为什么|帮我|能不能|可以吗|\?|？)/

export function explicitDirectiveOf(text: string, places: readonly PlaceLike[]): Directive | null {
  const input = text.trim()
  if (input === '') return null
  if (ASKING.test(input)) return null
  if (!ORDER_PATTERNS.some((pattern) => pattern.test(input))) return null
  return parseDirective(input, places)
}

export function parseDirective(text: string, places: readonly PlaceLike[]): Directive | null {
  const input = text.trim()
  if (input === '') return null

  let placeId: string | null = null
  let matched = ''
  for (const place of places) {
    const words = [place.label, ...(ALIASES[place.id] ?? [])]
    for (const word of words) {
      if (word !== '' && input.includes(word) && word.length > matched.length) {
        placeId = place.id
        matched = word
      }
    }
  }
  const workWord = WORK_WORDS.find((word) => input.includes(word))
  if (placeId === null && workWord !== undefined && places.some((place) => place.id === 'place:office.tech_company_1')) {
    placeId = 'place:office.tech_company_1'
    matched = workWord
  }
  if (placeId === null) return null

  const wantsWork = workWord !== undefined
  const kind: Directive['kind'] = wantsWork ? 'work' : placeId.includes('apartment') ? 'rest' : 'visit'
  return { kind, placeId, matched }
}

/**
 * 把指令翻成世界已经在用的命令。
 *
 * 关键点：**世界本来就有这个命令**（protocol 的 agentActivity），它已经会「按能力挑站点 →
 * findPath → state=walking」。这里不新造动作语义，只做映射，避免出现第二套"怎么去上班"的实现。
 *
 * @returns 命令；世界暂时做不到的（比如还没建模的地点）返回 null。
 */
export function directiveToCommand(
  directive: Directive,
  agentId: string,
  ticks = 60,
): { kind: 'agentActivity'; agentId: string; activity: 'work' | 'rest' | 'visit'; ticks: number; skill?: 'code'; placeId?: string | undefined } {
  // 城市里"去某地"是一等行为：任何地点都能去，到了就待着（必要时干活/休息）。
  // 之前只认办公室，别的地点一律 null——于是"去健身房"静默失效。
  const placeId = directive.placeId
  if (directive.kind === 'work' && placeId === 'place:office.tech_company_1') {
    return { kind: 'agentActivity', agentId, activity: 'work', ticks, skill: 'code', placeId }
  }
  if (directive.kind === 'rest') {
    return { kind: 'agentActivity', agentId, activity: 'rest', ticks, placeId }
  }
  return { kind: 'agentActivity', agentId, activity: 'visit', ticks, placeId }
}
