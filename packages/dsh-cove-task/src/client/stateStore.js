const EMPTY_STATE = Object.freeze({
  revision: 0,
  host: Object.freeze({ sessionId: '', workspace: Object.freeze({ id: '', path: '' }) }),
  selection: Object.freeze({ sessionId: '', taskId: '', filterViewId: '' }),
  sessions: Object.freeze({}),
})

export const ACTIVITY_PATH = '/dsh-cove-task/api/sessions/activity'

function normalizeState(state) {
  const host = state && state.host || {}
  const workspace = host.workspace || {}
  const selection = state && state.selection || {}
  const sessions = state && state.sessions || {}
  return {
    revision: Number(state && state.revision) || 0,
    host: {
      sessionId: typeof host.sessionId === 'string' ? host.sessionId : '',
      workspace: {
        id: typeof workspace.id === 'string' ? workspace.id : '',
        path: typeof workspace.path === 'string' ? workspace.path : '',
      },
    },
    selection: {
      sessionId: typeof selection.sessionId === 'string' ? selection.sessionId : '',
      taskId: typeof selection.taskId === 'string' ? selection.taskId : '',
      filterViewId: typeof selection.filterViewId === 'string' ? selection.filterViewId : '',
    },
    sessions: sessions && typeof sessions === 'object' ? sessions : {},
  }
}

export function createStateStore(initialState = EMPTY_STATE) {
  let state = normalizeState(initialState)
  const listeners = new Set()
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    update(patch) {
      const next = normalizeState({
        ...state,
        ...patch,
        host: patch && patch.host ? { ...state.host, ...patch.host } : state.host,
        selection: patch && patch.selection ? { ...state.selection, ...patch.selection } : state.selection,
        sessions: patch && patch.sessions ? patch.sessions : state.sessions,
      })
      const changed = JSON.stringify([state.host, state.selection, state.sessions]) !== JSON.stringify([next.host, next.selection, next.sessions])
      if (!changed) return state
      next.revision = state.revision + 1
      state = next
      listeners.forEach((listener) => listener())
      return state
    },
  }
}

export function useStateSnapshot(React, store) {
  const useState = React && React.useState
  const useEffect = React && React.useEffect
  if (typeof useState !== 'function' || typeof useEffect !== 'function') throw new Error('useStateSnapshot requires React hooks')
  return useStoreSnapshot(useState, useEffect, store)
}

export function useStoreSnapshot(useState, useEffect, store) {
  if (typeof useState !== 'function' || typeof useEffect !== 'function' || !store) throw new Error('useStoreSnapshot requires hooks and a store')
  const [snapshot, setSnapshot] = useState(() => store.getSnapshot())
  useEffect(() => {
    const update = () => setSnapshot(store.getSnapshot())
    const unsubscribe = store.subscribe(update)
    update()
    return unsubscribe
  }, [store])
  return snapshot
}
