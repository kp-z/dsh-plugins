/**
 * 性格维度（R569）：`GET /api/role/creation-tags` 的投影。
 *
 * ## 为什么需要这个文件
 * 前端「角色信息 → 性格」页读这条接口，拿 `dimensions` 渲染四张性格卡。
 * 我们不提供它时，服务端兜底回 `{}`，前端 `Ce.dimensions.filter(...)` 抛错，
 * 面板显示「加载性格失败，请稍后重试」——接口本身 200，所以从网络面板看不出问题。
 *
 * ## 契约（从前端产物里读出来的，不是猜的）
 * - 维度 key **必须是** temperament / social / conduct / voice 之一：
 *   前端 `Ft()` 查一张固定表（红/蓝/绿/黄），未登记直接 throw；
 * - 每个维度 `personality: true`（前端只保留这类维度）；
 * - `options[].card` 必须像 { label, gist, traits[], quotes[], facts[], accent, cost, mood }；
 * - 角色身上通过 `basic_info.background_card[维度key] = 选项value` 指回自己的选择。
 *
 * ## 数据从哪来（不编）
 * 四个维度各自锚在角色真实字段上：
 * - temperament  ← traits.diligence（干劲）
 * - conduct      ← traits.duty（守约）
 * - social       ← needs.social（社交需求）
 * - voice        ← role（lead / engineer / researcher 三种干活方式对应的说话路数）
 * 选项是**分档**（低/中/高），文案描述这一档的行为倾向，不编具体人设。
 */

/** 角色身上与性格相关的可选字段（缺了就当作 0，不抛错）。 */
export interface PersonalitySource {
  readonly id: string
  readonly role?: string
  readonly traits?: Record<string, number> | null
  readonly needs?: Record<string, number> | null
}

interface Band {
  readonly value: string
  readonly label: string
  readonly gist: string
  readonly traits: string[]
  readonly quotes: string[]
}

interface Dimension {
  readonly key: string
  readonly name: string
  readonly mode: string
  readonly personality: boolean
  readonly options: { value: string; label: string; card: Record<string, unknown> }[]
}

/** 干劲档（型格）：描述投入程度。 */
const DRIVE_BANDS: Band[] = [
  { value: 'low', label: '淡', gist: '不太主动使劲，够用就停。', traits: ['松弛', '不争'], quotes: ['差不多就行', '这个我不急'] },
  { value: 'mid', label: '常', gist: '该干的时候干，也会留力。', traits: ['稳当', '随事'], quotes: ['先把手上这件做完', '看情况'] },
  { value: 'high', label: '浓', gist: '不干完不踏实，会自己加码。', traits: ['投入', '较真'], quotes: ['这个还差一点', '我再过一遍'] },
]

/** 守约档（处世）：描述答应之后怎么兑现。 */
const DUTY_BANDS: Band[] = [
  { value: 'low', label: '松', gist: '答应了也可能往后放，先看当下。', traits: ['随性', '不背包袱'], quotes: ['先这样吧', '回头再说'] },
  { value: 'mid', label: '稳', gist: '答应了就记着，按顺序兑现。', traits: ['守信', '按部就班'], quotes: ['我记着了', '排到我就做'] },
  { value: 'high', label: '紧', gist: '答应的事办不成会难受，宁可提前做。', traits: ['重诺', '提前量'], quotes: ['这个我今晚就弄完', '别让人等'] },
]

/** 社交档（交际）：描述对「有人在旁边」的需求强弱。 */
const SOCIAL_BANDS: Band[] = [
  { value: 'low', label: '静', gist: '一个人待着更舒服，能不聊就不聊。', traits: ['独处', '少话'], quotes: ['我先把手上这件做完', '不用等我'] },
  { value: 'mid', label: '和', gist: '有事就说话，没事各干各的。', traits: ['随和', '不黏'], quotes: ['有事叫我', '顺路一起'] },
  { value: 'high', label: '热', gist: '憋久了会主动找人搭话。', traits: ['主动', '话密'], quotes: ['聊两句？', '最近怎么样'] },
]

/** 0..1 → 档位。低档边界写死在这里，前端只按档位取文案。 */
function bandOf(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'mid'
  if (value < 0.45) return 'low'
  if (value < 0.72) return 'mid'
  return 'high'
}

/** 选项卡：四个维度同一套字段，前端 PersonalityCard 的 validator 逐字段要。 */
function cardOf(band: Band, accent: string, cost: number): Record<string, unknown> {
  return {
    label: band.label,
    gist: band.gist,
    traits: band.traits,
    quotes: band.quotes,
    facts: [],
    accent,
    cost,
    mood: null,
  }
}

const voiceBands: Band[] = [
  { value: 'lead', label: '拍板', gist: '短句、直接，先说结论再分工。', traits: ['果断', '压节奏'], quotes: ['先做这个', '卡在哪？'] },
  { value: 'engineer', label: '动手', gist: '先复现，再改；不爱讲道理。', traits: ['务实', '抠细节'], quotes: ['我先复现一下', '本地过不了'] },
  { value: 'researcher', label: '求证', gist: '先查清楚，再下结论。', traits: ['谨慎', '留余地'], quotes: ['我不确定，先查一下', '这里有个反例'] },
]

/** 四个维度的目录（与前端固定表一一对应）。 */
export function personalityDimensions(): Dimension[] {
  const mk = (key: string, name: string, accent: string, bands: Band[]): Dimension => ({
    key,
    name,
    mode: 'single',
    personality: true,
    options: bands.map((band, index) => ({
      value: band.value,
      label: band.label,
      card: cardOf(band, accent, index + 1),
    })),
  })
  return [
    mk('temperament', '型格', 'red', DRIVE_BANDS),
    mk('conduct', '处世', 'green', DUTY_BANDS),
    mk('social', '交际', 'blue', SOCIAL_BANDS),
    mk('voice', '声口', 'yellow', voiceBands),
  ]
}

/** 角色当前的性格指向（`basic_info.background_card`）。 */
export function backgroundCardOf(agent: PersonalitySource): Record<string, string> {
  return {
    temperament: bandOf(agent.traits?.diligence),
    conduct: bandOf(agent.traits?.duty),
    social: bandOf(agent.needs?.social),
    voice: voiceOf(agent.role),
  }
}

function voiceOf(role: string | undefined): string {
  if (role === 'lead') return 'lead'
  if (role === 'researcher') return 'researcher'
  return 'engineer'
}