/**
 * 内容 → 世界对象的实例化（BACKLOG M1-5）。
 *
 * 这一层是**内容库与模拟内核之间唯一的翻译层**。
 *
 * 它的存在本身就是解耦的证据：内容库里的 `StationEntry`（相对坐标、能力枚举、皮肤 token）
 * 到这里变成模拟真正消费的 `Station`（绝对锚点、算好的 slot）。模拟内核从头到尾不知道
 * "内容包"是什么东西，也不知道 Kenney 是谁——它只看见一座已经摆好的小镇。
 *
 * ## 分层
 *
 *   domain/  （纯类型 + 纯函数，不认识内容）
 *      ↑
 *   content/ （内容库：类型、校验、注册表、内置包、本文件的实例化）
 *      ↑
 *   world/   （createWorld：把内容装配成一个可 step() 的 World）
 *
 * 依赖**单向向上**，没有环。加新东西时按这个方向放。
 */
import type {
  StationPart, Agent, District, Station, Task, Vec2 } from '../domain/types.js'
import type { Rng } from '../domain/rng.js'
import { slotsFor } from '../domain/constants.js'
import { boundsCenter } from '../domain/geometry.js'
import type { DistrictEntry, RosterEntry, StationEntry, TaskSetEntry } from './kinds.js'

/**
 * 矩形中心。
 *
 * 实现已归位到 `domain/geometry.ts` 的 `boundsCenter`——那里才是它的家
 * （纯几何，不该让调用方为了一个中心点去 import 内容层）。这里保留名字，
 * 因为内容层内部读起来"地块中心"比"边界中心"更顺。
 */
export const districtCenter = boundsCenter

/** 内容条目 → District。基本是直通，只是把 bounds 深拷贝一份，避免实例之间共享引用。 */
export function instantiateDistrict(entry: DistrictEntry): District {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    bounds: { min: { ...entry.bounds.min }, max: { ...entry.bounds.max } },
    ground: entry.ground,
    groundModel: entry.groundModel ?? null,
  }
}

/**
 * 内容条目 → Station。
 *
 * 解析 `relativeTo`：给了就是"相对该地块中心的偏移"，否则坐标按绝对值用。
 * 地块不存在时**抛错**而不是悄悄按绝对值处理——那样站点会跑到地图外面，
 * 而报错里能直接说清是哪个地块没找到。
 */
export function instantiateStation(entry: StationEntry, districts: ReadonlyMap<string, District>, placeId: string): Station {
  let anchor: Vec2 = { ...entry.anchor }
  if (entry.relativeTo !== null) {
    const home = districts.get(entry.relativeTo)
    if (!home) {
      throw new Error(
        `站点 "${entry.id}" 声明 relativeTo="${entry.relativeTo}"，但这个地块不在场景里。` +
          `场景中的地块：${[...districts.keys()].join(' / ') || '（无）'}`,
      )
    }
    const c = districtCenter(home.bounds)
    anchor = { x: c.x + entry.anchor.x, z: c.z + entry.anchor.z }
  }
  // `props` 有就用它，否则退回单件 `model`（老内容包不用改）。
  // **不给两者都生效的语义**：那样"我加了个显示器"到底加没加上，只能靠读渲染器代码才知道。
  //
  // R62 起还有**第三种**写法：两种都不给。这是给"**底图已经把家具画好了**"的场景用的
  //（原版办公室的 24 个座位就是这样：桌子和椅子在 `map` 的图块里，站点只声明"人在哪、能干什么"）。
  // 所以这里不再把"没有外观"当错误——渲染器拿不到部件就画色块回退，那是它的事。
  // ⚠️ 校验器（`validate.ts`）与我改这里时**必须同步**，否则会出现
  // "校验放行、实例化抛"的错配（我第一版就是这样，真机 `stations: 0` 才发现）。
  const declared = Array.isArray(entry.props) && entry.props.length > 0
  const parts: StationPart[] = declared
    ? entry.props!.map((part) => ({
        modelId: part.model,
        dx: part.offset?.x ?? 0,
        dy: part.offset?.y ?? 0,
        dz: part.offset?.z ?? 0,
        rotationY: part.rotationY ?? 0,
      }))
    : entry.model !== undefined && entry.model !== ''
      ? [{ modelId: entry.model, dx: 0, dy: 0, dz: 0, rotationY: 0 }]
      : []
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    placeId,
    district: entry.district,
    anchor,
    capacity: entry.capacity,
    // 领域层的 `model` 保留给"单件站点"（渲染之外还有人读它，比如诊断输出）。
    // 组合站点没有单件模型，用首页部件顶上——**不留空串**，否则界面上会出现一个空名字。
    model: parts[0]?.modelId ?? '',
    parts,
    capabilities: [...entry.capabilities],
    // 内容声明了人站哪就用它（"椅子在哪，人就站哪"），否则按容量摊一排。
    slots:
      entry.slots !== undefined && entry.slots.length > 0
        ? entry.slots.map((v) => ({ x: v.x, z: v.z }))
        : slotsFor(entry.capacity),
  }
}

/** 内容条目 → 一队 Agent。 */
export function instantiateAgents(
  roster: RosterEntry,
  spawn: Vec2,
  maxAgents: number,
  rng: Rng,
  /** 场景默认外观（`SceneEntry.agentModel`）。席位自己声明了 `appearance` 就用它自己的。 */
  defaultAppearance: string,
  /** 这批角色所在的场所。 */
  placeId: string,
): Agent[] {
  const seats = roster.seats.slice(0, Math.max(0, maxAgents))
  return seats.map((seat, i) => ({
    id: `agent-${i + 1}`,
    name: seat.name,
    placeId,
    role: seat.role,
    palette: seat.palette,
    // 席位声明的外观优先；没声明就用场景默认。于是"某个人换一张脸"是改内容。
    modelId: seat.appearance ?? defaultAppearance,
    state: 'idle' as const,
    position: { ...spawn },
    // 初始朝向**固定朝下（面向观众）**，不再 `rng.range(0, 2π)`——那会让开局 8 个人
    // 东一个西一个地乱转，看起来像"随机出来的残局"。真正的朝向由 `world/create.ts`
    // 在分配歇脚点后改成"面向房间中心"，这里只是兜底（没有歇脚点时也体面）。
    facing: Math.PI / 2,
    station: null,
    targetStation: null,
    path: [],
    carrying: null,
    // 歇脚点在 `world/create.ts` 里按广场地块的几何分配——**内容层不认识布局**，
    // 它只负责"有哪些角色"。这里给 null，装配层再填。
    hangout: null,
    llm: seat.model ?? { provider: '', model: '', reasoningEffort: null },
    // R497：没声明就用中庸值；差异化由内容写。
    traits: seat.traits ?? { diligence: 0.5, duty: 0.5 },
    boundAgentId: null,
    // R477：开局给一点个体差异（同 seed 可复现），但都从"还行"开始。
    needs: {
      energy: 80 + rng.range(-8, 8),
      hunger: 80 + rng.range(-8, 8),
      social: 80 + rng.range(-8, 8),
    },
  }))
}

/**
 * 任务集 → 一组 Task。
 *
 * 两段映射，容易写错，所以集中在这里：
 * 1. `key` → 全局实例 id（`task-<n>`），保证不同任务集之间也不会撞 id；
 * 2. `dependsOn: ['design']` → `blockedBy: ['task-3']`。
 *
 * 一律落 `status: 'pending'`——**只有 `sim/ready.ts` 能把它变成 `ready`**。
 * 建世界时不做依赖求值，避免出现第二个判断依赖的地方。
 */
export function instantiateTasks(
  set: TaskSetEntry,
  startIndex: number,
  tick: number,
  /**
   * 这是第几批（1 起）。第二批起标题会带上批次号（M6-15，R45）。
   *
   * R36 真机：小铁自己指出"同一套流水线派两次，新旧工单标题一模一样，靠标题认工单会认错"
   * （task-11/12/13 vs task-1/2/3）。**内容库里的标题不变**——批次是实例的属性，
   * 不是内容的属性；改内容会让"同一套活"在不同批次里看起来是两套活。
   */
  batch = 1,
): Task[] {
  const idOf = new Map<string, string>()
  set.tasks.forEach((t, i) => idOf.set(t.key, `task-${startIndex + i}`))
  const suffix = batch <= 1 ? '' : ` #${batch}`

  return set.tasks.map((t, i) => ({
    id: `task-${startIndex + i}`,
    key: t.key,
    set: set.id,
    ordinal: startIndex + i,
    suggestedRole: t.role,
    title: `${t.title}${suffix}`,
    description: t.description,
    status: 'pending' as const,
    owner: null,
    station: null,
    requires: [...t.requires],
    blockedBy: t.dependsOn.map((k) => idOf.get(k)).filter((v): v is string => v !== undefined),
    progress: 0,
    // R581：还没跑过，用量从"没记到"开始。
    usage: null,
    attemptId: null,
    acceptance: t.acceptance,
    estimateTicks: t.estimateTicks,
    createdAtTick: tick,
    finishedAtTick: null,
      // D41：内容库实例化出来的单还没接到团队；live 模式下由同步把 externalId 补上。
      externalId: null,
      output: null,
      failureReason: null,
  }))
}
