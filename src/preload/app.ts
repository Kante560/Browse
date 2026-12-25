import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  AccessState,
  AppInfo,
  LayoutId,
  Profile,
  ProfilePatch,
  ProxyCheckResult,
  ProxyInput,
  Rect,
  SessionCommand,
  SessionState,
  SyncActionInfo,
  SyncResult,
  SyncState,
  UpdateState
} from '@shared/types'

export type UpdateResult = { ok: true; profile: Profile } | { ok: false; error: string }

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, v: T): void => cb(v)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  info: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),

  profiles: {
    list: (): Promise<Profile[]> => ipcRenderer.invoke('profiles:list'),
    create: (): Promise<Profile> => ipcRenderer.invoke('profiles:create'),
    update: (id: string, patch: ProfilePatch): Promise<UpdateResult> => ipcRenderer.invoke('profiles:update', id, patch),
    /** Look up the exit IP/location through a proxy (null = no proxy). Blank password = saved one. */
    checkProxy: (id: string, proxy: ProxyInput | null): Promise<ProxyCheckResult> =>
      ipcRenderer.invoke('profiles:checkProxy', id, proxy),
    /** Asks the user to confirm; resolves true if deleted. */
    remove: (id: string): Promise<boolean> => ipcRenderer.invoke('profiles:delete', id),
    /** Asks the user to confirm; resolves true if cleared. */
    clearData: (id: string): Promise<boolean> => ipcRenderer.invoke('profiles:clearData', id),
    /** Opens the native Rename / Clear / Delete menu for a profile. */
    menu: (id: string): Promise<void> => ipcRenderer.invoke('profiles:menu', id),
    onChanged: (cb: (list: Profile[]) => void) => subscribe('profiles:changed', cb),
    onRename: (cb: (id: string) => void) => subscribe('profiles:rename', cb),
    onEdit: (cb: (id: string) => void) => subscribe('profiles:edit', cb)
  },

  sync: {
    get: (): Promise<SyncState> => ipcRenderer.invoke('sync:get'),
    set: (enabled: boolean): void => ipcRenderer.send('sync:set', enabled),
    setMaster: (id: string): void => ipcRenderer.send('sync:setMaster', id),
    pause: (id: string, paused: boolean): void => ipcRenderer.send('sync:pause', id, paused),
    dryRun: (on: boolean): void => ipcRenderer.send('sync:dryRun', on),
    confirmRisky: (on: boolean): void => ipcRenderer.send('sync:confirmRisky', on),
    /** Answer a held risky click: repeat it in the other tiles, or skip it. */
    decide: (pendingId: number, repeat: boolean): void => ipcRenderer.send('sync:decide', pendingId, repeat),
    /** Send one tile (or all, with null) to the master's current page. */
    catchUp: (id: string | null): void => ipcRenderer.send('sync:catchUp', id),
    riskyWords: (): Promise<string[]> => ipcRenderer.invoke('sync:riskyWords'),
    setRiskyWords: (words: string[]): Promise<string[]> => ipcRenderer.invoke('sync:setRiskyWords', words),
    onState: (cb: (s: SyncState) => void) => subscribe('sync:state', cb),
    onResult: (cb: (r: SyncResult) => void) => subscribe('sync:result', cb),
    onAction: (cb: (a: SyncActionInfo) => void) => subscribe('sync:action', cb)
  },

  update: {
    state: (): Promise<UpdateState> => ipcRenderer.invoke('update:state'),
    install: (): void => ipcRenderer.send('update:install'),
    onState: (cb: (s: UpdateState) => void) => subscribe('update:state', cb)
  },

  ui: {
    /** Menu/keyboard shortcuts handled by the UI. */
    onCommand: (cb: (c: { type: 'layout'; layout: LayoutId } | { type: 'activity' }) => void) => subscribe('ui:command', cb)
  },

  terms: {
    get: (): Promise<{ version: string; accepted: boolean }> => ipcRenderer.invoke('terms:get'),
    accept: (version: string): Promise<boolean> => ipcRenderer.invoke('terms:accept', version),
    decline: (): Promise<void> => ipcRenderer.invoke('terms:decline')
  },

  access: {
    get: (): Promise<AccessState> => ipcRenderer.invoke('access:get'),
    signIn: (key: string): void => ipcRenderer.send('access:signIn', key),
    retry: (): void => ipcRenderer.send('access:retry'),
    onState: (cb: (s: AccessState) => void) => subscribe('access:state', cb),
    onMessage: (cb: (text: string) => void) => subscribe('access:message', cb)
  },

  settings: {
    layout: (): Promise<LayoutId> => ipcRenderer.invoke('settings:layout'),
    setLayout: (l: LayoutId): void => ipcRenderer.send('settings:setLayout', l)
  },

  session: {
    navigate: (id: string, input: string): void => ipcRenderer.send('session:navigate', id, input),
    command: (id: string, cmd: SessionCommand): void => ipcRenderer.send('session:command', id, cmd),
    setBounds: (id: string, rect: Rect | null): void => ipcRenderer.send('session:bounds', id, rect),
    onState: (cb: (s: SessionState) => void) => subscribe('session:state', cb)
  }
}

export type ZyncApi = typeof api

contextBridge.exposeInMainWorld('zync', api)
