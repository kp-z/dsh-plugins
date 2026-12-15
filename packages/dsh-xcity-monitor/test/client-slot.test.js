import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const client = readFileSync(new URL('../lib/client.iife.js', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('R170：仅依赖宿主 slots，注册可配对的全局入口和主区页面，并可卸载', () => {
  let entry
  runInNewContext(client, { window: { __ModuleLoader__: { load: (value) => { entry = value } } } })
  assert.equal(entry.id, pkg.name)
  const plugin = entry.factory((name) => {
    assert.equal(name, 'react')
    return { createElement: (type) => ({ type }) }
  })
  assert.deepEqual(Array.from(plugin.inject), ['slots'])
  assert.deepEqual(pkg.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-client-ui-sidebar'])
  for (const provider of pkg.dsh.client.inject) {
    assert.ok(provider.startsWith('@deepseek-ai/'), 'manifest inject 边必须指向 client provider 包')
    assert.notEqual(provider, 'slots', 'Cordis service 名不能冒充 client package edge')
  }

  const registrations = new Map()
  const disposers = []
  const slots = {
    inject(name, install) {
      const dispose = install()
      assert.equal(typeof dispose, 'function')
      return dispose
    },
    register(options, render) {
      const { name } = options
      registrations.set(name, { options, render })
      return () => registrations.delete(name)
    },
  }
  plugin.apply({ slots, effect: (install) => { disposers.push(install()) } })
  assert.deepEqual([...registrations.keys()].sort(), ['main', 'sidebar.panellist'])
  const nav = registrations.get('sidebar.panellist')
  const page = registrations.get('main')
  assert.equal(nav.options.id, 'xcity-monitor')
  assert.equal(nav.options.label(), '小镇监控')
  assert.equal(nav.render().type, 'svg')
  assert.equal(page.options.key, nav.options.id)
  assert.equal(page.render().type.name, 'Dashboard')
  disposers.forEach((dispose) => dispose())
  assert.equal(registrations.size, 0)
})
