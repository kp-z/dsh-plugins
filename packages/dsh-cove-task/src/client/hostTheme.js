/**
 * 宿主明暗判定（配置抽屉 / 侧栏 iframe 共用）。
 *
 * 流程号：
 *   ① 读宿主**渲染后**的令牌色，按亮度判明暗（label-primary / bg-base / layer-1）
 *   ② 令牌读不到 → 读 body 的实底背景色
 *   ③ 还读不到 → 才问 prefers-color-scheme
 *   ④ watchHostTheme：宿主换主题时回调（属性 / 内联样式变化 + 系统配色变化），值没变不回调
 *
 * 为什么不判 `.dark` 类或 `color-scheme`：宿主可能用 body[data-ds-dark-theme]、
 * 内联 color-scheme，或自定义主题**只覆盖令牌**（令牌深、color-scheme 却还是 light）。
 * 猜类名猜不中就退成浅色 —— 配置抽屉在暗色下整片发白就是这么来的。
 * 令牌是宿主真正画出来的颜色，是唯一可信的信号；面板自己的配色也守同一条
 * （见 docs/AUDIT-tab-pages-architecture.md §4）。
 *
 * 本模块在 node 里也能 import：不碰顶层 document，所有读写都走传入的 doc。
 */

/** 判据表：polarity=1 表示「这个令牌亮 → 暗色主题」（深色主题里主文字是浅色）。 */
const SIGNALS = [
  { name: '--dsw-alias-label-primary', polarity: 1 },
  { name: '--dsw-alias-bg-base', polarity: -1 },
  { name: '--dsw-alias-bg-layer-1', polarity: -1 },
]

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i
const RGB = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i

/**
 * 解析 #rgb / #rrggbb / rgb() / rgba() → 0..1 相对亮度。
 * 透明、空值、别的颜色空间一律返回 null（= 这个值不表态，交给下一个判据）。
 * @param {string} value 令牌或背景色的计算值
 * @returns {number|null} 亮度；null 表示判不了
 */
export function luminanceOf(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return null
  let r
  let g
  let b
  const hex = HEX.exec(text)
  if (hex) {
    const body = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
    r = parseInt(body.slice(0, 2), 16)
    g = parseInt(body.slice(2, 4), 16)
    b = parseInt(body.slice(4, 6), 16)
  } else {
    const rgb = RGB.exec(text)
    if (!rgb) return null
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4])
    if (!(alpha > 0.05)) return null
    r = Number(rgb[1])
    g = Number(rgb[2])
    b = Number(rgb[3])
  }
  if (![r, g, b].every((part) => Number.isFinite(part))) return null
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
}

/**
 * 读**某个元素自己画出来的底色**，判断明暗；读不到（透明 / 没渲染）返回 null。
 *
 * 这是最贴近「用户眼睛看到的东西」的判据：配置抽屉的底色是抽屉自己画出来的，
 * 它可能来自宿主令牌、皮肤覆盖、甚至浏览器扩展调的色 —— 而 `document.body` 上的令牌
 * 在这几种情况下都可能和眼睛看到的不一致（用户实测：抽屉是深色，iframe 里却是浅色）。
 * @param {Element} element 目标元素
 * @returns {boolean|null} 明暗；null 表示这块面不表态
 */
export function surfaceIsDark(element) {
  if (!element || element.nodeType !== 1) return null
  const view = element.ownerDocument && element.ownerDocument.defaultView
  if (!view || typeof view.getComputedStyle !== 'function') return null
  try {
    return luminanceOrNullToDark(view.getComputedStyle(element).backgroundColor)
  } catch (error) {
    return null
  }
}

/** 底色亮度 → 明暗；透明/读不到返回 null。 */
function luminanceOrNullToDark(color) {
  const luminance = luminanceOf(color)
  return luminance === null ? null : luminance < 0.5
}

/** 取宿主文档：没传就自己找；node 里没有 document 就返回 null（调用方降级成浅色）。 */
function resolveDoc(doc) {
  if (doc) return doc
  return typeof document === 'undefined' ? null : document
}

/** 一条判据 → true/false；读不到这个令牌就返回 null。 */
function readSignal(style, signal) {
  if (!style || typeof style.getPropertyValue !== 'function') return null
  const luminance = luminanceOf(style.getPropertyValue(signal.name))
  if (luminance === null) return null
  return signal.polarity === 1 ? luminance > 0.5 : luminance < 0.5
}

/**
 * 宿主现在是不是暗色。流程 ①→②→③ 依次尝试，全都判不了就当浅色。
 * @param {Document} [doc] 宿主文档（测试里传假 doc）
 * @returns {boolean}
 */
export function hostIsDark(doc) {
  const target = resolveDoc(doc)
  if (!target) return false
  try {
    const view = target.defaultView
    const element = target.body || target.documentElement
    /* ① 令牌色：宿主画出来的颜色，不受它用哪种机制切主题影响。 */
    if (view && typeof view.getComputedStyle === 'function' && element) {
      const style = view.getComputedStyle(element)
      for (const signal of SIGNALS) {
        const verdict = readSignal(style, signal)
        if (verdict !== null) return verdict
      }
    }
    /* ② body 的实底背景色（令牌缺省的旧宿主）。 */
    if (view && typeof view.getComputedStyle === 'function' && target.body) {
      const luminance = luminanceOf(view.getComputedStyle(target.body).backgroundColor)
      if (luminance !== null) return luminance < 0.5
    }
    /* ③ 系统配色（独立页 / 没有令牌的宿主）。 */
    if (view && typeof view.matchMedia === 'function') {
      return !!view.matchMedia('(prefers-color-scheme: dark)').matches
    }
  } catch (error) {
    /* 读不到就按浅色：宁可白一点，不能把面板画成看不见 */
  }
  return false
}

/**
 * 监听宿主主题变化。只在「明暗结论真的变了」时回调，避免无关属性抖动刷屏。
 * @param {(dark: boolean) => void} onChange 回调
 * @param {Document} [doc] 宿主文档（测试里传假 doc）
 * @returns {() => void} 停止监听
 */
export function watchHostTheme(onChange, doc) {
  const target = resolveDoc(doc)
  const notify = typeof onChange === 'function' ? onChange : () => {}
  if (!target) return () => {}
  const view = target.defaultView
  let last = hostIsDark(target)
  const push = () => {
    const next = hostIsDark(target)
    if (next === last) return
    last = next
    notify(next)
  }
  const stops = []
  try {
    const Observer = view && view.MutationObserver
    if (typeof Observer === 'function') {
      const observer = new Observer(push)
      for (const element of [target.documentElement, target.body]) {
        if (element) {
          observer.observe(element, {
            attributes: true,
            attributeFilter: ['class', 'style', 'data-ds-dark-theme', 'data-ds-theme-source'],
          })
        }
      }
      stops.push(() => observer.disconnect())
    }
  } catch (error) {
    /* 观察不了就只靠首帧，不影响面板自身兜底 */
  }
  try {
    if (view && typeof view.matchMedia === 'function') {
      const query = view.matchMedia('(prefers-color-scheme: dark)')
      if (query && typeof query.addEventListener === 'function') {
        query.addEventListener('change', push)
        stops.push(() => query.removeEventListener('change', push))
      }
    }
  } catch (error) {
    /* 同上 */
  }
  return () => { for (const stop of stops) { try { stop() } catch (error) { /* 已经停过 */ } } }
}
