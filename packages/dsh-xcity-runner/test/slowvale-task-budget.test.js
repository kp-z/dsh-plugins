/**
 * 流程 1–4：派单 → 会话真的跑一轮 → 结果写回世界，以及**钱**的那道闸。
 *
 * 这里用**假会话端口**跑完整链路（不真打模型）：
 * 一个 `prompt` 端口冒充角色会话，按真机的事件顺序回放一轮
 * （`step/start` → `user/message`(带 requestId) → 写交付文件 + `xcity_report` → `turn/end`）。
 * 断言只看世界侧的事实：工单状态、`output`、活动账本。
 *
 * 为什么单开一个文件，而不是塞进 `slowvale-task-run.test.js`：
 * 那边钉的是"投递/开工/代次"的细则，这边钉的是**人能看见的结局**和**额度**，
 * 混在一起会让任何一处改动都得在两堆断言里找一个该改的。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { ContentRegistry, builtinPacks } from '../lib/content/index.js'
import { instantiateTasks } from '../lib/content/instantiate.js'
import { createWorld } from '../lib/world/create.js'
import { step } from '../lib/sim/step.js'
import { startActivity } from '../lib/sim/activity.js'
import { logsOf } from '../lib/adapters/slowvale/logs.js'
import { createTaskExecution, DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY } from '../lib/adapters/slowvale/task-execution.js'

const START_DATE = '2026-01-01'
const EVIDENCE = /\.xcity-results\/[a-f0-9]+\.md/

function makeWorld(taskSets, createdAt = START_DATE + 'T00:00:00.000Z') {
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  return createWorld({ content, scene: 'scene.default-town', createdAt, taskSets })
}

/** 世界侧的一次推进（与组合根同一个调用形状）。 */
function tickWith(world, runner) {
  return step(world, [], { sessionWorkers: runner.workers(world), idleAmbient: false })
}

/**
 * 走到"人已到站、正在 working"那一步。
 *
 * 先推一 tick 是必须的：工单建出来是 `pending`，要 `step` 里的 recomputeReady 才变 `ready`。
 */
async function walkToWork(world, runner) {
  tickWith(world, runner)
  await runner.heartbeat()
  for (let i = 0; i < 200; i += 1) tickWith(world, runner)
}

/**
 * 假会话：按真机事件顺序回放"投递 → 开工 → 回报"的一轮，并写下交付文件。
 *
 * `runnerOf()` 是取值函数而不是 runner 本身：这个 runner 在构造时还没赋值。
 */
function fakeTurn(world, runnerOf, cwd, sessionId, prompts, fills) {
  return async (request) => {
    const runner = runnerOf()
    prompts.push(request)
    const task = world.tasks.find((row) => row.id === request.taskId) ?? world.tasks.find((row) => row.owner !== null && row.status === 'in_progress')
    runner.observe(sessionId, 'step/start', { turn: prompts.length })
    runner.observe(sessionId, 'user/message', { source: { kind: 'user', rpcId: request.requestId } })
    if (fills === false) {
      // 模型答了话，但没写交付文件、没调 xcity_report —— 就是"口头做完"
      runner.observe(sessionId, 'turn/end', { turn: prompts.length })
      return
    }
    const evidence = request.content[0].text.match(EVIDENCE)[0]
    await mkdir(dirname(join(cwd, evidence)), { recursive: true })
    await writeFile(join(cwd, evidence), '盘点：3 张单，1 张卡在评审')
    const accepted = runner.report(sessionId, {
      taskId: task.id, status: 'done', summary: '盘点完了：3 张单，1 张卡在评审', evidence: [evidence],
    })
    assert.equal(accepted.accepted, true, '假会话的交付必须被接受：' + String(accepted.reason))
    runner.observe(sessionId, 'turn/end', { turn: prompts.length })
  }
}

function settleInto(commands) {
  return (_world, task, result) => {
    const identity = { taskId: task.id, attemptId: task.attemptId }
    commands.push('output' in result
      ? { kind: 'taskComplete', ...identity, output: result.output }
      : { kind: 'taskFail', ...identity, reason: result.reason })
    return true
  }
}

test('流程 1–3：派单 → 会话跑一轮 → 结果写回工单与活动账本（假会话端口）', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'xcity-work-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const world = makeWorld(['task.town-inspection'])
  const task = world.tasks[0]
  const worker = world.agents[0]
  const sessionId = 'fake-session'
  const prompts = []
  const commands = []
  let activityId = null

  let runner
  runner = createTaskExecution({
    world: () => world,
    cwd,
    start: (w, agent, claimed) => {
      startActivity(w, agent, { kind: 'work', ticks: 0, taskAttemptId: claimed.attemptId })
      activityId = world.activities.find((row) => row.taskAttemptId === claimed.attemptId)?.id ?? null
    },
    settle: settleInto(commands),
    sessions: () => new Map([[worker.id, sessionId]]),
    available: async () => true,
    prompt: fakeTurn(world, () => runner, cwd, sessionId, prompts),
  })
  t.after(() => runner.stop())

  // [1] 派单：只有"会话可用"的人能被派
  await walkToWork(world, runner)
  assert.equal(runner.workers(world).has(worker.id), true, '会话空闲时这个人才是候选')
  assert.equal(task.owner, worker.id)
  assert.equal(worker.state, 'working')

  // [2] 会话真的被调了一次（请求里带着工单与交付路径）
  await runner.heartbeat()
  assert.equal(prompts.length, 1, '一张单只该调一次会话')
  assert.match(prompts[0].requestId, /^xcity-task:/)
  assert.match(prompts[0].content[0].text, new RegExp(task.title))
  assert.match(prompts[0].content[0].text, EVIDENCE)

  // [3] 结果落进世界
  step(world, commands, { sessionWorkers: new Set(), idleAmbient: false })
  assert.equal(task.status, 'done')
  assert.match(task.output, /盘点完了/)
  assert.equal(task.failureReason, null)
  assert.equal(worker.carrying, null)

  // [4] 活动账本里有一条"做完了"
  const activity = world.activities.find((row) => row.id === activityId)
  assert.equal(activity.status, 'completed')
  const logs = logsOf({
    epoch: 'e', startDate: START_DATE, activities: world.activities, notices: [],
    nameOf: () => worker.name, placeOf: () => null,
  })
  const phases = logs.recent.entries.filter((entry) => entry.phase_id === activity.id)
  assert.deepEqual(phases.map((entry) => entry.phase.items[0].lifecycle), ['start', 'complete'])

  // [5] 再推几 tick 也不会重复调用（一单一轮）
  for (let i = 0; i < 50; i += 1) tickWith(world, runner)
  await runner.heartbeat()
  assert.equal(prompts.length, 1, '结单之后不许再投递同一张单')
})

test('流程 3：会话没交付就结束轮次 → 判 failed 并写明原因，不伪造完成', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'xcity-nodeliver-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const world = makeWorld(['task.town-inspection'])
  const task = world.tasks[0]
  const worker = world.agents[0]
  const commands = []
  const prompts = []
  let runner
  runner = createTaskExecution({
    world: () => world,
    cwd,
    start: () => {},
    settle: settleInto(commands),
    sessions: () => new Map([[worker.id, 'fake-session']]),
    available: async () => true,
    prompt: fakeTurn(world, () => runner, cwd, 'fake-session', prompts, false),
  })
  t.after(() => runner.stop())

  await walkToWork(world, runner)
  await runner.heartbeat()
  // R632：第一次没交卷 → 先催一次（多一条提示），催完仍不交才结案。
  assert.equal(prompts.length, 2, '投递 1 条 + 催交卷 1 条')
  assert.equal(commands.length, 1)
  assert.equal(commands[0].kind, 'taskFail')
  step(world, commands, { sessionWorkers: new Set(), idleAmbient: false })
  assert.equal(task.status, 'failed')
  assert.equal(task.output, null, '没交付就不许有结果文本')
  assert.match(task.failureReason, /未收到有效交付/)
})

test('流程 4：每角色每日额度用尽后不再派单、不再投递', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'xcity-budget-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const world = makeWorld(['task.town-inspection'])
  assert.ok(world.tasks.length >= 2, '这一套流水线至少两张单，才有"下一张"可派')
  const worker = world.agents[0]
  const prompts = []
  const commands = []
  let runner
  runner = createTaskExecution({
    world: () => world,
    cwd,
    start: () => {},
    settle: settleInto(commands),
    sessions: () => new Map([[worker.id, 'fake-session']]),
    available: async () => true,
    budget: { perRole: 1, global: 0 },
    now: () => Date.parse('2026-01-01T10:00:00.000Z'),
    prompt: fakeTurn(world, () => runner, cwd, 'fake-session', prompts),
  })
  t.after(() => runner.stop())

  await walkToWork(world, runner)
  await runner.heartbeat()
  step(world, commands, { sessionWorkers: new Set(), idleAmbient: false })
  assert.equal(prompts.length, 1)
  assert.equal(world.tasks[0].status, 'done')

  // 额度已经用光：第二张单确实变成 ready 了，但这个人不再进候选，也就不会被派出去
  for (let i = 0; i < 400; i += 1) tickWith(world, runner)
  assert.equal(world.tasks.some((row) => row.status === 'ready'), true, '还有 ready 的单在等')
  await runner.heartbeat()
  assert.equal(runner.workers(world).has(worker.id), false, '额度用尽的人不该再进候选')
  assert.equal(prompts.length, 1, '额度之外不许再调模型')
  assert.equal(world.tasks.filter((row) => row.owner === worker.id).length, 1, '第二张单没有派给他')
})

test('流程 4：换一天额度清零，人又能接单', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'xcity-budget-day-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const content = new ContentRegistry()
  content.loadAll(builtinPacks())
  const world = createWorld({
    content, scene: 'scene.default-town', createdAt: START_DATE + 'T00:00:00.000Z',
    taskSets: ['task.town-inspection'],
  })
  const worker = world.agents[0]
  const prompts = []
  const commands = []
  let now = Date.parse('2026-01-01T10:00:00.000Z')
  let runner
  runner = createTaskExecution({
    world: () => world,
    cwd,
    start: () => {},
    settle: settleInto(commands),
    sessions: () => new Map([[worker.id, 'fake-session']]),
    available: async () => true,
    budget: { perRole: 1, global: 0 },
    now: () => now,
    prompt: fakeTurn(world, () => runner, cwd, 'fake-session', prompts),
  })
  t.after(() => runner.stop())

  await walkToWork(world, runner)
  await runner.heartbeat()
  step(world, commands, { sessionWorkers: new Set(), idleAmbient: false })
  assert.equal(prompts.length, 1)

  // 同一批剩下的单会因为"一人一张"规则（R514）一直等别人——与额度无关，这里清掉，
  // 只留刚做完的那张，免得它把下一批的判据搅浑。
  world.tasks.splice(1)

  // 再派一批新单：**新批次**才有资格派给同一个人。
  // 这里按组合根的做法（content.require + instantiateTasks）手工落一批，省掉整个 runtime。
  world.tasks.push(...instantiateTasks(
    content.require('tasks', 'task.team-sync', '跨日额度测试用'),
    world.tasks.length + 1, world.tick, 2,
  ))

  // 第二天（UTC）：同一本账清零，人又能接单。
  // 先推一 tick 让新单从 pending 变 ready，否则 heartbeat 会因为"没有可派的单"提前返回。
  now = Date.parse('2026-01-02T00:10:00.000Z')
  tickWith(world, runner)
  await runner.heartbeat()
  assert.equal(runner.workers(world).has(worker.id), true, '跨日之后又能接单')
  for (let i = 0; i < 400; i += 1) tickWith(world, runner)
  await runner.heartbeat()
  assert.equal(prompts.length, 2, '第二天可以再跑一轮')
})

test('流程 4：不给额度参数时的默认是每角色 ' + DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY + ' 轮', () => {
  assert.equal(DEFAULT_TASK_CALLS_PER_ROLE_PER_DAY, 20)
})

test('R637：在途却没有在跑的轮次 → 过期判超时，不许永远挂着', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'xcity-orphan-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const world = makeWorld(['task.town-inspection'])
  const task = world.tasks[0]
  const worker = world.agents[0]
  const commands = []
  let clock = 0
  let runner
  runner = createTaskExecution({
    world: () => world,
    cwd,
    // 会话一直不可用：投递进不去，于是这条单永远没有"在跑的轮次"。
    available: async () => false,
    now: () => clock,
    start: () => {},
    settle: settleInto(commands),
    sessions: () => new Map([[worker.id, 'fake-session']]),
    prompt: async () => {},
  })
  t.after(() => runner.stop())

  // runner 自己不认识"谁在工作"：这里显式告诉世界"这个人在干活"，
  // 否则任务永远停在 ready，测的就不是孤儿单了。
  for (let i = 0; i < 200; i += 1) step(world, [], { sessionWorkers: new Set([worker.id]), idleAmbient: false })
  assert.equal(task.status, 'in_progress', '这条用例需要一个在途工单')

  clock += 1_000
  await runner.heartbeat()
  assert.equal(commands.filter((c) => c.kind === 'taskFail').length, 0, '刚开始挂着不该立刻判死')

  clock += 5 * 60 * 1000
  await runner.heartbeat()
  const fail = commands.find((c) => c.kind === 'taskFail')
  assert.ok(fail, '挂着超过上限必须判失败')
  assert.match(fail.reason, /始终没有在跑的轮次/)
})
