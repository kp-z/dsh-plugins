#!/usr/bin/env node
/** 把监控插件加进 profile 的 dsh.profile.bundles（幂等）。用法：node ensure-bundle.mjs <profile> */
import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const profile = process.argv[2] ?? "desktop"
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