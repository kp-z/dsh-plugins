/**
 * 生成 `src/client/buildInfo.js`：把「这次构建对应哪个提交、什么时候」写进客户端。
 *
 * 为什么要它：这个插件反复出现「改了 → 重建了 → 用户刷新了 → 看起来没变」。
 * 光靠肉眼分不清「样式没生效」还是「跑的还是旧包」。所以在界面上放一个**可直接读的构建号**，
 * 一眼就能判断当前页面跑的是哪一次构建。
 *
 * 未提交时（+dirty）额外带一个**工作区内容指纹**：否则改了几个文件但还没提交，构建号一动不动，
 * 反而分不清「没重载」还是「没改到」。指纹只随内容变 —— 同一份源码反复构建，号是一样的。
 */
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url)
const rootPath = root.pathname
const run = (command) => execSync(command, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString()

let sha = 'dev'
/* 时间取**提交时间**而不是构建时间：否则每次 build 都会重写这个文件，
   工作区永远显示 modified（构建号本身反而变成噪音）。 */
let at = ''
try {
  sha = run('git rev-parse --short HEAD').trim()
  at = run("git log -1 --format=%cd --date=format:'%m-%d %H:%M'").trim()
} catch { /* 不是 git 仓库就用 dev */ }
if (!at) at = '未记录'
try {
  /* 本文件（buildInfo.js）本身是「被生成的改动」，必须排除在指纹之外：
     否则它会把自己的上一次指纹算进下一次，每次构建都换号，指纹就没意义了。 */
  const SELF = 'src/client/buildInfo.js'
  const dirty = run(`git status --porcelain --untracked-files=all -- . ':(exclude)${SELF}'`).trim()
  if (dirty) {
    /* 指纹 = 已跟踪文件的改动 + 未跟踪文件的内容（新文件也算「改了」）。 */
    let material = dirty + '\n'
    try { material += run(`git diff HEAD -- . ':(exclude)${SELF}'`) } catch { /* 首次提交等情况忽略 */ }
    try {
      for (const file of run('git ls-files --others --exclude-standard').split('\n').filter(Boolean)) {
        try { material += file + '\n' + readFileSync(join(rootPath, file), 'utf8') } catch { material += file + '\n' }
      }
    } catch { /* 忽略 */ }
    const fingerprint = createHash('sha1').update(material).digest('hex').slice(0, 6)
    sha = `${sha}+dirty.${fingerprint}`
  }
} catch { /* 忽略 */ }

const file = `/**
 * 构建号（自动生成，别手改）：scripts/stamp-build.mjs 在 build:client 前写入。
 * 界面上会显示它，用来判断「页面跑的是不是最新包」。
 */
export const BUILD_SHA = ${JSON.stringify(sha)}
export const BUILD_AT = ${JSON.stringify(at)}
export const BUILD_LABEL = ${JSON.stringify(`${sha} · ${at}`)}
`
writeFileSync(new URL('../src/client/buildInfo.js', import.meta.url), file)
console.log(`build stamp: ${sha} @ ${at}（提交时间）`)
