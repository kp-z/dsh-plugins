#!/usr/bin/env node
/**
 * 安装后的收尾（幂等）：
 * 1) 把包名加进 profile 的 dsh.profile.bundles；
 * 2) 删掉 dsh-xcity 补丁层里那块**临时挂载**（R549）。不删的话，正式安装后同一个 id 会被加载两次，
 *    cordis 直接报重复、监控插件反而起不来。
 *
 * 用法：node ensure-bundle.mjs <profile> [xcityPatchPath]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const profile = process.argv[2] ?? "desktop"
const xcityPatch = process.argv[3] ?? ""
const file = join(homedir(), ".dsh", "profiles", profile, "package.json")
const name = "@kpeace/dsh-xcity-monitor"

const pkg = JSON.parse(readFileSync(file, "utf8"))
pkg.dsh ??= {}
pkg.dsh.profile ??= {}
const list = pkg.dsh.profile.bundles ?? []
if (!list.includes(name)) list.push(name)
pkg.dsh.profile.bundles = list
writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n")
console.log("bundles:", list.join(", "))

// 清掉临时挂载：从标记行到文件末尾（那块一直是文件最后一段）。
const marker = "# R549（用户要求）"
if (xcityPatch !== "" && existsSync(xcityPatch)) {
  const text = readFileSync(xcityPatch, "utf8")
  const at = text.indexOf(marker)
  if (at >= 0) {
    writeFileSync(xcityPatch, text.slice(0, at).replace(/\s+$/, "") + "\n")
    console.log("removed temporary insert from", xcityPatch)
  } else {
    console.log("no temporary insert found (ok)")
  }
}