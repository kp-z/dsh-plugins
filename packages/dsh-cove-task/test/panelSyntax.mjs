/**
 * panel.html 的内联脚本必须先能编译。
 *
 * 为什么单独立一条：面板是静态文件、构建不参与，一个多余的 `}` 就让整页 JS 不执行，
 * 表现是「任务列表整个空了」，而且 node 侧冒烟测试全绿——15:58 真踩过这一次。
 * 这里只做编译，不跑逻辑：能在提交前把这类错误拦住。
 *
 * 跑法：node test/panelSyntax.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const html = readFileSync(new URL('../panel.html', import.meta.url), 'utf8')
const blocks = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1])
assert.ok(blocks.length > 0, 'panel.html 里没有内联脚本')

let failures = 0
blocks.forEach((source, index) => {
  try {
    /* 只编译不执行：语法错误会立刻抛 SyntaxError，带行号。 */
    new vm.Script(source, { filename: `panel.html#script${index}` })
  } catch (error) {
    failures += 1
    console.error(`✗ panel.html 第 ${index + 1} 段内联脚本编译失败：`)
    console.error(String((error && error.stack) || error).split('\n').slice(0, 4).map((line) => '    ' + line).join('\n'))
  }
})

if (failures > 0) {
  console.error(`\n${failures} 段脚本无法编译：面板会整页空白`)
  process.exitCode = 1
} else {
  console.log(`\n${blocks.length} 段内联脚本编译通过`)
  console.log('\nPANEL_SYNTAX_OK')
}
