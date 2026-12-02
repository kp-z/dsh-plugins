/**
 * hostTheme：明暗判定必须看宿主**渲染后的令牌**，而不是类名 / color-scheme。
 * 钉住的回归：自定义主题「令牌是深色、color-scheme 还是 light」时，配置抽屉整片发白。
 */
import assert from 'node:assert/strict'
import { hostIsDark, luminanceOf, surfaceIsDark, watchHostTheme } from '../src/client/hostTheme.js'

/* 假元素：只带 ownerDocument.defaultView.getComputedStyle。 */
function fakeElement({ background = 'rgba(0, 0, 0, 0)', origin = 'light' } = {}) {
  const view = {
    getComputedStyle: () => ({ backgroundColor: background }),
  }
  return { nodeType: 1, ownerDocument: { defaultView: view, origin } }
}

/* 假宿主文档：给令牌和背景色，其余按需补。 */
function fakeDoc({ vars = {}, background = 'rgba(0, 0, 0, 0)', prefersDark = false, observer = null } = {}) {
  const style = {
    getPropertyValue: (name) => vars[name] ?? '',
    backgroundColor: background,
  }
  const element = { tag: 'body' }
  const view = {
    getComputedStyle: (target) => (target ? style : style),
    matchMedia: (query) => ({ matches: query.includes('dark') ? prefersDark : false }),
  }
  if (observer) view.MutationObserver = observer
  return { defaultView: view, body: element, documentElement: element }
}

const darkTokens = {
  '--dsw-alias-label-primary': 'rgb(249, 250, 251)',
  '--dsw-alias-bg-base': 'rgb(21, 21, 23)',
}
const lightTokens = {
  '--dsw-alias-label-primary': 'rgb(15, 17, 21)',
  '--dsw-alias-bg-base': 'rgb(255, 255, 255)',
}

let failures = 0
function check(name, fn) {
  try { fn(); console.log('ok   ' + name) } catch (error) { failures += 1; console.error('FAIL ' + name + ': ' + error.message) }
}

check('亮度解析：#rrggbb / #rgb / rgb() / rgba() 白与黑', () => {
  assert.ok(Math.abs(luminanceOf('#ffffff') - 1) < 1e-9)
  assert.equal(luminanceOf('#000'), 0)
  assert.ok(Math.abs(luminanceOf('#fff') - 1) < 1e-9)
  assert.ok(Math.abs(luminanceOf('rgb(249, 250, 251)') - 0.978) < 0.01)
  assert.ok(Math.abs(luminanceOf('rgb(21, 21, 23)') - 0.083) < 0.01)
})

check('亮度解析：透明 / 空值 / 无法识别的颜色 = 不表态（null）', () => {
  assert.equal(luminanceOf('rgba(0, 0, 0, 0)'), null, '全透明不能当成黑色')
  assert.equal(luminanceOf('transparent'), null)
  assert.equal(luminanceOf(''), null)
  assert.equal(luminanceOf('color-mix(in oklab, #fff 50%, transparent)'), null)
})

check('暗色令牌 + color-scheme 仍是 light（自定义主题） → 判成暗色', () => {
  /* 这正是用户截图里的场景：宿主是深色，但 .dark 类 / color-scheme 都没给对。 */
  assert.equal(hostIsDark(fakeDoc({ vars: darkTokens, prefersDark: false })), true)
})

check('浅色令牌 → 判成浅色；系统偏好暗色也不改结论（令牌优先）', () => {
  assert.equal(hostIsDark(fakeDoc({ vars: lightTokens, prefersDark: true })), false)
})

check('令牌缺省（旧宿主）→ 退到 body 实底背景色', () => {
  assert.equal(hostIsDark(fakeDoc({ background: 'rgb(18, 20, 26)' })), true)
  assert.equal(hostIsDark(fakeDoc({ background: 'rgb(240, 242, 247)' })), false)
})

check('令牌与背景都读不到 → 才问 prefers-color-scheme', () => {
  assert.equal(hostIsDark(fakeDoc({ prefersDark: true })), true)
  assert.equal(hostIsDark(fakeDoc({ prefersDark: false })), false)
})

check('surfaceIsDark：以元素自己画出来的底色为准（用户实测：抽屉深、body 令牌浅）', () => {
  assert.equal(surfaceIsDark(fakeElement({ background: 'rgb(35, 35, 36)' })), true)
  assert.equal(surfaceIsDark(fakeElement({ background: '#ffffff' })), false)
  /* 这块面不表态时（透明）交回调用方回退令牌 */
  assert.equal(surfaceIsDark(fakeElement({ background: 'rgba(0, 0, 0, 0)' })), null)
  assert.equal(surfaceIsDark(null), null)
  assert.equal(surfaceIsDark({}), null)
})

check('没有 document（node / SSR）→ 浅色，不抛异常', () => {
  assert.equal(hostIsDark(null), false)
  assert.equal(hostIsDark({}), false)
})

check('watchHostTheme：主题没变不回调，变了才回调，退订后不再回调', () => {
  const listeners = []
  class FakeObserver {
    constructor(fn) { listeners.push(fn) }
    observe() {}
    disconnect() { this.closed = true }
  }
  const vars = { ...lightTokens }
  const doc = fakeDoc({ vars, observer: FakeObserver })
  const seen = []
  const stop = watchHostTheme((dark) => seen.push(dark), doc)
  listeners[0]()
  assert.deepEqual(seen, [], '结论没变不该回调')
  /* 宿主切成暗色：令牌换成深色的那组 */
  for (const [name, value] of Object.entries(darkTokens)) vars[name] = value
  listeners[0]()
  assert.deepEqual(seen, [true])
  stop()
  assert.equal(listeners.length, 1)
})

check('watchHostTheme：没有 document 时返回可调用的停止函数', () => {
  const stop = watchHostTheme(() => {}, null)
  assert.equal(typeof stop, 'function')
  stop()
})

if (failures) {
  console.error('\nhostTheme.mjs: ' + failures + ' failed')
  process.exit(1)
}
console.log('\nhostTheme.mjs: all passed')
