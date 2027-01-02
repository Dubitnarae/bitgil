// 빛길 전체(index.ts)를 가짜 Electron·임시 폴더로 켜고, 비밀값을 실제로 넣은 뒤 상세 기록을 본다.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { State } from '../renderer/src/api'
import { chunks, readChunk, stateAt } from './record'

const fake = vi.hoisted(() => ({
  root: '', app: new Map<string, (() => void)[]>(), ipc: new Map<string, (...a: unknown[]) => unknown>(),
  remote: [] as { port: Promise<number> }[], tunnelPort: 0
}))

vi.mock('electron', () => {
  class BrowserWindow {
    webContents = { send() {}, on() {}, reload() {} }
    on() {} removeMenu() {} loadFile() {} loadURL() {} destroy() {}
  }
  return {
    BrowserWindow,
    app: {
      requestSingleInstanceLock: () => true, isPackaged: false, getVersion: () => '9.9.9', getAppPath: () => process.cwd(), quit() {},
      getPath: (name: string) => join(fake.root, name), whenReady: async () => {},
      on: (name: string, f: () => void) => { fake.app.set(name, [...(fake.app.get(name) ?? []), f]) }
    },
    dialog: {}, powerSaveBlocker: { start: () => 1, stop() {} },
    ipcMain: { handle: (n: string, f: () => unknown) => fake.ipc.set(n, f), on: (n: string, f: () => unknown) => fake.ipc.set(n, f) }
  }
})
vi.mock('electron-updater', () => ({ autoUpdater: { on() {} } }))
// 이 컴퓨터에 꽂힌 진짜 장비를 열지 않게
vi.mock('serialport', () => ({ SerialPort: { list: async () => [{ path: 'COM77', manufacturer: '다른 장치' }] } }))
vi.mock('usb', () => ({ usb: { findDeviceByIds: async () => undefined } }))
vi.mock('./support/tunnel', () => ({ tunnelWith: () => async (port: number) => { fake.tunnelPort = port; return { url: 'https://secret-tunnel.trycloudflare.com', close() {} } } }))
// 켜져 있는 빛길의 8130·8131 과 겹치지 않게 빈 포트로
vi.mock('./remote/server', async (load) => {
  const real = await load<typeof import('./remote/server')>()
  return { ...real, startRemote: (o: Parameters<typeof real.startRemote>[0]) => { const r = real.startRemote({ ...o, port: 0 }); fake.remote.push(r); return r } }
})

const call = (name: string, ...args: unknown[]) => fake.ipc.get('api')!({}, name, ...args) as Promise<unknown>
const cmd = (c: object) => void fake.ipc.get('cmd')!({}, c)
const state = async () => (await call('getState')) as State
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
const folder = () => join(fake.root, 'appData', '빛길', 'logs', 'detail')
const card = () => JSON.parse(readFileSync(join(fake.root, 'appData', 'ieum', 'links', 'bitgil.json'), 'utf-8'))
const settings = () => JSON.parse(readFileSync(join(fake.root, 'appData', '빛길', 'settings.json'), 'utf-8'))

const secrets: string[] = []
let seen: { at: number; state: State }[]

beforeAll(async () => {
  fake.root = mkdtempSync(join(tmpdir(), 'bitgil-app-'))
  for (const d of ['appData', 'documents']) mkdirSync(join(fake.root, d))
  seen = []
  /** 조명이 멈춘 때의 실제 상태를 적어 둔다 */
  const look = async () => { await vi.waitFor(async () => expect((await state()).fading).toBe(false), 5000); await wait(300); seen.push({ at: Date.now(), state: await state() }); await wait(150) }
  await import('./index')
  await vi.waitFor(() => expect(card().url).not.toBe(''), 5000)

  // PIN
  expect(await call('setPin', '7391')).toBe(true)
  await call('lock')
  expect(await call('unlock', '8264')).toBe(false)
  expect(await call('unlock', '7391')).toBe(true)
  expect(await call('setPin', '5817', '7391')).toBe(true)
  expect(await call('pinEnabled', false, '5817')).toBe(true)
  expect(await call('pinEnabled', true)).toBe(true)
  secrets.push('7391', '8264', '5817', ...settings().pinHash.split(':'))

  // 노트북에서 조명
  const show = (await call('getShow')) as { scenes: { id: string }[] }
  cmd({ t: 'selectScene', id: show.scenes[3].id })
  cmd({ t: 'apply', fade: 0 })
  cmd({ t: 'master', value: 0.7 })
  cmd({ t: 'ui', ui: { view: 'live', dialog: 'unlock' } })
  cmd({ t: 'dmxPort', path: 'COM9' })
  await call('listPorts')
  await look()

  // 폰과 원격 화면
  secrets.push(settings().remoteCode)
  cmd({ t: 'remote', on: true })
  const code = (await state()).remote.code
  const base = `http://127.0.0.1:${await fake.remote.at(-1)!.port}`
  const post = (path: string, body?: unknown, c = code) => fetch(`${base}${path}${path.includes('?') ? '&' : '?'}code=${c}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
  expect((await post('/cmd?c=master&v=40', undefined, '918273')).status).toBe(401)
  expect((await post('/cmd?c=master&v=40')).status).toBe(204)
  expect((await post('/unlock?pin=6402')).status).toBe(403)
  expect((await post('/unlock?pin=5817')).status).toBe(204)
  expect((await post('/setup', { t: 'chTest', ch: 5, value: 99 })).status).toBe(204)
  await look()
  expect((await post('/api/send', [{ t: 'chTest', ch: null }])).status).toBe(200)
  secrets.push('918273', '6402')

  // 이음길
  const c = card()
  const run = await fetch(`${c.url}/ieum/v1/run`, { method: 'POST', headers: { authorization: `Bearer ${c.token}` }, body: JSON.stringify({ action: 'scene', params: { scene: show.scenes[5].id }, by: { name: '봉사자', role: 'admin', how: 'button' } }) })
  expect(await run.json()).toMatchObject({ ok: true })
  await fetch(`${c.url}/ieum/v1/status`, { headers: { authorization: 'Bearer wrong-token-value' } })
  secrets.push(c.token, new URL(c.ui).searchParams.get('code')!, 'wrong-token-value')
  await look()

  // 원격 지원
  expect(await call('startSupport', '조명이 안 켜짐', true)).toBe('')
  const url = (await call('supportUrl')) as string
  const ask = (key: string, body?: unknown) => fetch(`http://127.0.0.1:${fake.tunnelPort}/support`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}` }, body: body ? JSON.stringify(body) : undefined })
  secrets.push(url.split('#')[1], 'secret-tunnel', 'wrong-key')
  expect((await ask('wrong-key')).status).toBe(401)
  const asked = await (await ask(url.split('#')[1], { tool: 'propose', input: { title: '어둡게', reason: '시험', commands: [{ t: 'blackout', on: true }] } })).json()
  // 원격 지원 쪽에서 기록을 끄자고 할 수 없다
  expect((await ask(url.split('#')[1], { tool: 'propose', input: { title: '끄기', reason: '시험', commands: [{ t: 'record', on: false }] } })).status).toBe(400)
  expect(await call('supportAnswer', asked.result.id, true)).toBe('')
  await call('stopSupport')
  await look()

  cmd({ t: 'remoteNewCode' })
  secrets.push((await state()).remote.code)
  // 운영 모드에서는 기록을 끌 수 없다
  await call('lock')
  cmd({ t: 'record', on: false })
  await wait(100)
  expect(readdirSync(join(fake.root, 'appData', 'ieum'))).toEqual(['links'])
  for (const f of fake.app.get('will-quit')!) f()
}, 40_000)
afterAll(() => rmSync(fake.root, { recursive: true, force: true, maxRetries: 5 }))

const lines = () => chunks(folder()).flatMap(readChunk)

it('비밀값은 어디에도 적지 않는다', () => {
  const text = JSON.stringify(lines())
  expect(secrets.filter((s) => !s || s.length < 4)).toEqual([])
  // 네 자리·여섯 자리 숫자는 시각이나 측정값 속에 우연히 들어 있을 수 있어 앞뒤에 다른 숫자가 없을 때만 본다
  const found = secrets.filter((s) => new RegExp(/^\d+$/.test(s) ? `(?<![\\d.])${s}(?!\\d)` : s).test(text))
  expect(found).toEqual([])
})

it('기록에서 되살린 상태가 그때 화면에 보낸 실제 상태와 같다', () => {
  expect(seen.length).toBe(4)
  for (const { at, state: want } of seen) {
    const got = stateAt(folder(), at)!
    expect(got.dmx).toEqual(want.frame)
    expect([got['engine/faders'], got['engine/master'], got['engine/blackout'], got['engine/chTest']]).toEqual([want.faders, want.master, want.blackout, want.chTest])
    expect(got.out).toMatchObject({ type: want.output.type, enabled: want.output.enabled, error: want.output.error })
    expect((got.settings as { dmxPort: string }).dmxPort).toBe(want.output.preferred)
  }
  expect(seen[0].state.frame.some((v) => v > 0)).toBe(true)
  const dark = stateAt(folder(), seen[3].at)!
  expect(dark['engine/blackout']).toBe(true)
  expect(dark.ui).toEqual({ view: 'live', dialog: 'unlock' })
  expect(dark['ieum/status']).toMatchObject({ metrics: [{ id: 'master' }, { id: 'record', value: '기록 중' }] })
  for (const key of ['pc', 'show', 'edit', 'app', 'remote', 'ieum', 'phoneNote', 'update', 'quality', 'loop', 'out/stats']) expect(dark).toHaveProperty([key])
})

it('누른 곳과 결과가 순서대로 남는다', () => {
  const all = lines()
  const cmds = all.filter((l) => l.e === 'cmd').map((l) => l.d as { from: string; cmd: { t?: string; c?: string }; result?: string })
  expect(cmds.map((d) => [d.from, d.cmd.t ?? d.cmd.c])).toEqual([
    ['노트북', 'selectScene'], ['노트북', 'apply'], ['노트북', 'master'], ['노트북', 'dmxPort'], ['노트북', 'remote'],
    ['폰 127.0.0.1', 'master'], ['폰 127.0.0.1', 'chTest'], ['원격 화면 127.0.0.1', 'chTest'],
    ['원격 지원', 'blackout'], ['노트북', 'remoteNewCode'], ['노트북', 'record']
  ])
  expect(cmds.at(-1)!.result).toBe('운영 모드라 막음')
  expect(all.filter((l) => l.e === 'api.done' && (l.d as { name: string }).name === 'unlock').map((l) => (l.d as { from: string; result: boolean }))).toMatchObject([
    { from: '노트북', result: false }, { from: '노트북', result: true }, { from: '폰 127.0.0.1', result: false }, { from: '폰 127.0.0.1', result: true }
  ])
  expect(all.filter((l) => l.e === 'ieum').map((l) => l.d)).toMatchObject([{ action: 'scene', by: { name: '봉사자' }, result: { ok: true } }, { refused: 401 }])
  expect(all.filter((l) => l.e === 'remote').map((l) => l.d)).toMatchObject([{ ip: '127.0.0.1', what: '접속 코드 틀림' }])
  expect(all.filter((l) => l.e === 'support').map((l) => (l.d as { what: string }).what)).toEqual(['열쇠가 맞지 않아 거절', 'propose', 'propose'])
  expect(all.at(-1)!.end).toBe('quit')
})
