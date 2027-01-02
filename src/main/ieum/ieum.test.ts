import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Engine } from '../../core/engine/engine'
import type { Show } from '../../core/engine/types'
import { startRemote } from '../remote/server'
import { runCommand } from '../commands'
import { openGate, type IeumBy } from './gate'
import { makeLight, type LightNow } from './light'

const starter: Show = JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))
const [A, B] = [{ id: 'U-01', name: '찬양' }, { id: 'U-02', name: '말씀' }]
const BY: IeumBy = { name: '봉사자A', role: 'volunteer', how: 'button' }

let now: LightNow
let notes: string[]
let light: ReturnType<typeof makeLight>
beforeEach(() => {
  const scene = (s: typeof A, dimmer: number) => ({ ...s, fade_seconds: 0, values: { '1-12': { dimmer } } })
  const show: Show = { ...structuredClone(starter), scenes: [scene(A, 200), scene(B, 100)], default_scene: B.id, cuelist: [] }
  now = { engine: new Engine(show), out: { enabled: true, connected: true }, editOpen: false, saveFailed: false, phoneFailed: false, autoScene: false, record: { on: true, error: '' } }
  notes = []
  light = makeLight(() => now, (t) => notes.push(t))
})
const dimmer = () => now.engine.output(9e9)['1-12']?.dimmer
const action = (id: string) => light.status().actions.find((a) => a.id === id)!

describe('이음길에 내주는 상태와 동작', () => {
  it('정해 둔 네 가지 동작만 있고, 씬 바꾸기와 블랙아웃은 한 번 더 묻는다', () => {
    const { actions } = light.status()
    expect(actions.map((a) => [a.id, a.auto, !!a.confirm])).toEqual([
      ['scene', false, true], ['default', false, false], ['blackout.on', false, true], ['blackout.off', false, true]
    ])
    expect(action('scene').params![0].options).toEqual([{ value: 'U-01', label: '찬양' }, { value: 'U-02', label: '말씀' }])
    now.autoScene = true
    expect(light.status().actions.filter((a) => a.auto).map((a) => a.id)).toEqual(['scene'])
  })

  it('씬은 바로 바뀌고, 조정하고 [적용]하지 않은 값은 나가지 않은 채 미리보기에 남는다', () => {
    const e = now.engine
    e.setPreview(['1-12'], 'red', 77)
    e.apply(0, 0) // 적용한 값: 씬을 바꾸면 사라짐(씬 버튼 → 기본 조명과 같음)
    e.setPreview(['1-12'], 'dimmer', 33) // 적용 안 한 값
    expect(light.run('scene', { scene: A.id }, BY)).toEqual({ ok: true, text: '「찬양」 씬으로 바꿨습니다.' })
    expect(dimmer()).toBe(200)
    expect(e.live).toEqual({})
    expect(e.preview).toEqual({ '1-12': { dimmer: 33 } })
    expect(light.status().headline).toBe('「찬양」')
    expect(notes).toEqual(['이음길 · 봉사자A: 「찬양」 씬으로 바꿨습니다.'])
    expect(light.run('scene', { scene: A.id }, BY)).toMatchObject({ ok: true, already: true })
    expect(notes).toHaveLength(1)
    // 이어서 다른 씬으로 바꿔도 남은 값은 나가지 않는다
    light.run('scene', { scene: B.id }, BY)
    expect([dimmer(), e.preview['1-12'].dimmer]).toEqual([100, 33])
  })

  it('적용 안 한 것이 없으면 씬을 바꾼 뒤에도 [적용] 대기가 생기지 않고, 자동 진행은 멈춘다', () => {
    const e = now.engine
    e.setPreview(['1-12'], 'red', 77)
    e.apply(0, 0)
    e.autoAt = 5
    light.run('scene', { scene: A.id }, BY)
    expect([e.pending, e.autoAt]).toEqual([false, null])
  })

  it('편집 모드에서 고치는 중이면 이음길·폰이 씬을 바꿔도 미리보기 바탕이 그대로다', () => {
    const e = now.engine
    e.editing = now.editOpen = true
    e.show.cuelist = [{ scene: B.id, fade: 0 }]
    e.selectScene(A.id)
    e.setPreview(['1-12'], 'shutter', 50)
    e.apply(0, 0)
    e.setPreview(['1-12'], 'dimmer_fine', 77)
    light.run('scene', { scene: B.id }, BY)
    expect([dimmer(), e.preview, e.previewFaders[A.id]]).toEqual([100, { '1-12': { shutter: 50, dimmer_fine: 77 } }, 1])
    light.run('scene', { scene: A.id }, BY)
    runCommand(e, { t: 'nextCue' }, 0)
    expect([dimmer(), e.previewFaders[A.id], e.previewFaders[B.id] ?? 0]).toEqual([100, 1, 0])
    e.saveScene('', { id: A.id })
    expect(e.show.scenes[0].values['1-12']).toMatchObject({ dimmer: 200, shutter: 50, dimmer_fine: 77 })
  })

  it('시간표는 블랙아웃이나 편집 모드 중에 씬을 바꾸지 않고, 사람이 누른 것은 된다', () => {
    const auto: IeumBy = { ...BY, how: 'auto' }
    now.engine.blackout = true
    expect(light.run('scene', { scene: A.id }, auto)).toMatchObject({ ok: false, text: expect.stringContaining('블랙아웃') })
    now.engine.blackout = false
    now.editOpen = true
    expect(light.run('scene', { scene: A.id }, auto)).toMatchObject({ ok: false, text: expect.stringContaining('편집 모드') })
    expect(light.run('scene', { scene: A.id }, BY)).toMatchObject({ ok: true })
  })

  it('상세 기록이 되고 있는지 알린다', () => {
    const record = () => light.status().metrics.find((m) => m.id === 'record')
    expect(record()).toEqual({ id: 'record', label: '로그 수집', value: '기록 중' })
    now.record = { on: true, error: '디스크가 가득 참' }
    expect(record()!.value).toBe('쓰지 못함')
    now.record.on = false
    expect(record()!.value).toBe('꺼짐')
  })

  it('전체 밝기가 0%면 아직 어둡다고 알린다', () => {
    now.engine.master = 0
    expect(light.status().level).toBe('warn')
    expect(light.run('scene', { scene: A.id }, BY)).toMatchObject({ ok: true, text: expect.stringContaining('0%') })
  })

  it('폰 [다음 씬]은 조명 찾기·채널 시험을 끝내고 바꾼다', () => {
    const e = now.engine
    e.show.cuelist = [{ scene: B.id, fade: 0 }]
    e.setChTest({ ch: 5, value: 255 })
    e.setFind(0, '1-12')
    runCommand(e, { t: 'nextCue' }, 0)
    expect([e.chTest, e.find, dimmer()]).toEqual([null, null, 100])
  })

  it('없는 씬과 모르는 동작은 거절하고 조명을 건드리지 않는다', () => {
    for (const params of [{}, { scene: 'U-99' }, { scene: ['U-01'] }]) expect(light.run('scene', params, BY)).toMatchObject({ ok: false })
    expect(light.run('output', {}, BY)).toMatchObject({ ok: false })
    expect([dimmer(), now.engine.blackout, notes]).toEqual([undefined, false, []])
  })

  it('기본 조명과 블랙아웃', () => {
    light.run('blackout.on', {}, BY)
    expect(light.status()).toMatchObject({ level: 'warn', headline: '블랙아웃' })
    expect([action('blackout.on').done, action('blackout.off').done]).toEqual([true, false])
    expect(light.run('blackout.on', {}, BY)).toMatchObject({ already: true })
    expect(light.run('scene', { scene: A.id }, BY)).toMatchObject({ ok: true, text: expect.stringContaining('아직 어둡습니다') })
    light.run('default', {}, BY)
    expect([now.engine.blackout, dimmer(), light.status().level]).toEqual([false, 100, 'ok'])
    expect(light.run('blackout.off', {}, BY)).toMatchObject({ already: true })
  })

  it('출력 대기이거나 장비와 끊겼으면 실제 조명은 그대로라고 답한다', () => {
    now.out = { enabled: false, connected: false }
    expect(light.status()).toMatchObject({ level: 'warn', alerts: [] })
    expect(light.run('scene', { scene: A.id }, BY).text).toContain('출력 대기라 실제 조명은 그대로')
    now.out = { enabled: true, connected: false }
    expect(light.run('blackout.on', {}, BY).text).toContain('끊겨 실제 조명은 그대로')
  })

  it('장비와 끊긴 지 3초부터 위험을 알리고, 이어지면 사라진다', () => {
    now.out = { enabled: true, connected: false }
    expect(light.status(1000)).toMatchObject({ level: 'warn', alerts: [] })
    expect(light.status(4000)).toMatchObject({ level: 'bad', alerts: [{ id: 'output', level: 'bad', at: 1000 }] })
    now.out = { enabled: true, connected: true }
    expect(light.status(5000)).toMatchObject({ level: 'ok', alerts: [] })
    now.saveFailed = now.phoneFailed = true
    light.status(6000)
    expect(light.status(9000)).toMatchObject({ level: 'warn', alerts: [{ id: 'show-file', at: 6000 }, { id: 'phone', at: 6000 }] })
  })

  it('조명을 찾거나 채널을 시험하는 동안 씬은 막고 블랙아웃은 된다', () => {
    now.engine.setFind(0, '1-12')
    expect([!!action('scene').blocked, !!action('default').blocked, !!action('blackout.on').blocked]).toEqual([true, true, false])
  })
})

describe('이음 창구', () => {
  let folder: string
  let gate: Awaited<ReturnType<typeof openGate>>
  beforeEach(async () => {
    folder = join(mkdtempSync(join(tmpdir(), 'bitgil-ieum-')), 'links')
    gate = await openGate({
      folder, version: '9.9.9', exe: 'C:\\앱\\빛길.exe', ui: 'http://127.0.0.1:1/app/?code=x',
      status: () => light.status(), run: (a, p, by) => light.run(a, p, by), fail: (err) => { throw err }
    })
  })
  afterEach(() => { gate.close(); rmSync(join(folder, '..'), { recursive: true }) })
  const card = () => JSON.parse(readFileSync(join(folder, 'bitgil.json'), 'utf-8'))
  const ask = (path: string, init: RequestInit = {}, token = card().token) =>
    fetch(`${card().url}/ieum/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } })
  const run = async (body: unknown) => (await ask('run', { method: 'POST', body: JSON.stringify(body) })).json()

  it('카드를 남기고, 끄면 주소와 열쇠를 지운다', () => {
    expect(card()).toMatchObject({ ieum: 1, id: 'bitgil', name: '빛길', version: '9.9.9', exe: 'C:\\앱\\빛길.exe', pid: process.pid })
    expect(card().url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    gate.close()
    expect(card()).toMatchObject({ url: '', token: '', pid: 0, exe: 'C:\\앱\\빛길.exe' })
    expect(card().ui).toBeUndefined()
    expect(readdirSync(folder)).toEqual(['bitgil.json'])
  })

  it('열쇠가 없거나 웹페이지가 보낸 것, 다른 이름의 주소, 너무 긴 글은 받지 않는다', async () => {
    expect((await ask('status')).status).toBe(200)
    expect((await fetch(`${card().url}/ieum/v1/status`)).status).toBe(401)
    expect((await ask('status', {}, 'x')).status).toBe(401)
    expect((await ask('status', { headers: { origin: 'http://127.0.0.1' } })).status).toBe(403)
    const evil = await new Promise((ok) => request(`${card().url}/ieum/v1/status`, { headers: { host: 'evil.test', authorization: `Bearer ${card().token}` } }, (r) => { r.resume(); ok(r.statusCode) }).end())
    expect(evil).toBe(403)
    expect((await ask('run', { method: 'POST', body: 'x'.repeat(70_000) })).status).toBe(413)
    expect((await ask('run', { method: 'POST', body: '{' })).status).toBe(400)
    expect((await ask('settings')).status).toBe(404)
    expect(await (await ask('journal?from=1&to=2')).json()).toEqual([])
  })

  it('모르는 동작, 보기 역할, 사람 없는 실행, 막힌 동작은 창구에서도 거절한다', async () => {
    const scene = { action: 'scene', params: { scene: A.id }, by: BY }
    for (const body of [null, { ...scene, action: 'output' }, { ...scene, by: undefined }, { ...scene, by: { ...BY, role: 'boss' } }, { ...scene, by: { ...BY, role: 'viewer' } }, { ...scene, by: { ...BY, how: 'auto' } }, { ...scene, params: null }])
      expect(await run(body).catch(() => ({ ok: false }))).not.toMatchObject({ ok: true })
    expect(dimmer()).toBeUndefined()
    now.autoScene = true
    expect(await run({ ...scene, by: { ...BY, how: 'auto' } })).toMatchObject({ ok: true })
    expect(await run({ action: 'blackout.on', params: {}, by: { ...BY, how: 'auto' } })).toMatchObject({ ok: false })
    now.engine.setFind(0, '1-12')
    expect(await run({ ...scene, params: { scene: B.id } })).toMatchObject({ ok: false, text: expect.stringContaining('시험하는 중') })
  })
})

it('연결 카드를 못 쓰면 될 때까지 다시 쓰고 실패는 한 번만 알린다', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bitgil-card-'))
  const file = join(dir, 'bitgil.json')
  mkdirSync(file) // 폴더가 막고 있어 바꿔치기가 실패한다
  let fails = 0
  const gate = await openGate({ folder: dir, version: '1', exe: '', ui: '', status: () => light.status(), run: () => ({ ok: true, text: '' }), fail: () => { fails++ } })
  try {
    await new Promise((r) => setTimeout(r, 1700))
    expect(fails).toBe(1)
    rmSync(file, { recursive: true })
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf-8')).pid).toBe(process.pid), 3000)
  } finally { gate.close(); rmSync(dir, { recursive: true }) }
})

it('이음길이 여는 화면은 이 컴퓨터 안에서만 열리고, 포트가 쓰이고 있으면 빈 포트로 연다', async () => {
  const none = () => { throw new Error() }
  const taken = createServer().listen(0, '127.0.0.1')
  await once(taken, 'listening')
  const used = (taken.address() as AddressInfo).port
  const r = startRemote({ code: () => 'abc', state: () => ({ edit: false }) as never, run: none, unlock: none, setup: none, editOpen: () => false, appDir: '.', api: () => 1, onError: none, host: '127.0.0.1', port: used })
  try {
    const port = await r.port
    expect([used, 8130]).not.toContain(port)
    expect((await fetch(`http://127.0.0.1:${port}/api/getState?code=abc`, { method: 'POST' })).status).toBe(200)
    expect((await fetch(`http://127.0.0.1:${port}/api/getState?code=abd`, { method: 'POST' })).status).toBe(401)
    // 127.0.0.2 도 이 컴퓨터지만 다른 주소다. 모든 주소(0.0.0.0)로 열었다면 붙는다
    await expect(fetch(`http://127.0.0.2:${port}/`)).rejects.toThrow()
  } finally { r.close(); taken.close() }
})
