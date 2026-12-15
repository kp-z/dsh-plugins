const EMPTY_STATE = Object.freeze({
  revision: 0,
  host: Object.freeze({ sessionId: '', workspace: Object.freeze({ id: '', path: '' }) }),
  selection: Object.freeze({ sessionId: '', taskId: '', filterViewId: '' }),
  overview: Object.freeze({ status: 'idle', error: '', data: null, revision: null, request: 0 }),
  sessionActivity: Object.freeze({}),
})

export const ACTIVITY_PATH = '/dsh-cove-task/api/sessions/activity'

function sameFields(left, right) {
  const keys = Object.keys(left)
  return keys.length === Object.keys(right).length && keys.every((key) => {
    const first = left[key], second = right[key]
    if (Object.is(first, second)) return true
    if (!first || !second || typeof first !== 'object' || typeof second !== 'object') return false
    const fields = Object.keys(first)
    return fields.length === Object.keys(second).length && fields.every((field) => Object.is(first[field], second[field]))
  })
}

function normalizeState(state) {
  const host = state && state.host || {}
  const workspace = host.workspace || {}
  const selection = state && state.selection || {}
  return {
    revision: Number(state && state.revision) || 0,
    host: {
      sessionId: typeof host.sessionId === 'string' ? host.sessionId : '',
      workspace: { id: typeof workspace.id === 'string' ? workspace.id : '', path: typeof workspace.path === 'string' ? workspace.path : '' },
    },
    selection: {
      sessionId: typeof selection.sessionId === 'string' ? selection.sessionId : '',
      taskId: typeof selection.taskId === 'string' ? selection.taskId : '',
      filterViewId: typeof selection.filterViewId === 'string' ? selection.filterViewId : '',
    },
    overview: state && state.overview && typeof state.overview === 'object' ? state.overview : EMPTY_STATE.overview,
    sessionActivity: state && state.sessionActivity && typeof state.sessionActivity === 'object' ? state.sessionActivity : {},
  }
}

export function createStateStore(initialState = EMPTY_STATE) {
  let state = normalizeState(initialState)
  const listeners = new Set()
  const selectors = new Set()
  const emit = () => {
    for (const listener of listeners) listener()
    for (const item of selectors) {
      const next = item.select(state)
      if (Object.is(next, item.value)) continue
      item.value = next
      item.listener(next)
    }
  }
  const commit = (next) => {
    if (next === state) return state
    const previous = state
    state = Object.freeze({
      ...next,
      host: next.host === previous.host ? previous.host : Object.freeze({ ...next.host, workspace: next.host.workspace === previous.host.workspace ? previous.host.workspace : Object.freeze({ ...next.host.workspace }) }),
      selection: next.selection === previous.selection ? previous.selection : Object.freeze({ ...next.selection }),
      overview: next.overview === previous.overview ? previous.overview : Object.freeze({ ...next.overview }),
      sessionActivity: next.sessionActivity === previous.sessionActivity ? previous.sessionActivity : Object.freeze({ ...next.sessionActivity }),
      revision: previous.revision + 1,
    })
    emit()
    return state
  }
  const update = (patch) => {
    if (!patch || typeof patch !== 'object') return state
    const next = {
      ...state,
      ...patch,
      overview: patch.overview ? { ...state.overview, ...patch.overview } : state.overview,
      host: patch.host ? { ...state.host, ...patch.host, workspace: patch.host.workspace ? { ...state.host.workspace, ...patch.host.workspace } : state.host.workspace } : state.host,
      selection: patch.selection ? { ...state.selection, ...patch.selection } : state.selection,
    }
    const domains = ['host', 'selection', 'overview', 'sessionActivity']
    if (domains.every((key) => sameFields(state[key], next[key]))) return state
    return commit(next)
  }
  const updateOverview = (patch) => {
    const value = typeof patch === 'function' ? patch(state.overview) : patch
    if (!value || typeof value !== 'object') return state
    return update({ overview: { ...state.overview, ...value } })
  }
  const replaceSessionActivity = (rows) => {
    const next = Object.create(null)
    for (const item of Array.isArray(rows) ? rows : []) {
      if (!item || typeof item.id !== 'string' || !item.id) continue
      next[item.id] = { alive: item.alive === true, phase: item.phase || 'idle', turn: Number(item.turn) || 0, unread: item.unread === true, ...(typeof item.pending === 'string' ? { pending: item.pending } : {}) }
    }
    const current = state.sessionActivity
    const keys = Object.keys(next)
    const previousKeys = Object.keys(current)
    if (keys.length === previousKeys.length && keys.every((key) => {
      const a = current[key], b = next[key]
      return a && b && a.alive === b.alive && a.phase === b.phase && a.turn === b.turn && a.unread === b.unread && a.pending === b.pending
    })) return state
    return update({ sessionActivity: next })
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    subscribeSelector(select, listener) {
      const item = { select, listener, value: select(state) }
      selectors.add(item)
      return () => selectors.delete(item)
    },
    update,
    updateOverview,
    replaceSessionActivity,
  }
}

export function useStateSnapshot(React, store, selector) {
  const useState = React && React.useState
  const useEffect = React && React.useEffect
  if (typeof useState !== 'function' || typeof useEffect !== 'function') throw new Error('useStateSnapshot requires React hooks')
  return useStoreSnapshot(useState, useEffect, store, selector)
}

export function useStoreSnapshot(useState, useEffect, store, selector = (value) => value) {
  if (typeof useState !== 'function' || typeof useEffect !== 'function' || !store) throw new Error('useStoreSnapshot requires hooks and a store')
  const [snapshot, setSnapshot] = useState(() => selector(store.getSnapshot()))
  useEffect(() => {
    const update = () => setSnapshot(selector(store.getSnapshot()))
    const unsubscribe = store.subscribe(update)
    update()
    return unsubscribe
  }, [store, selector])
  return snapshot
}
