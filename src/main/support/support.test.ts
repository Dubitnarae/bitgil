import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../../core/engine/engine'
import type { State } from '../../renderer/src/api'
import { runCommand, type Command } from '../commands'
import { makeProposal } from './proposal'
import { makeSupport } from './support'

const starter = JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))
const NAME = '김집사 특송'
const CODE = '482915'

let engine: Engine, dir: string, editOpen: boolean, ran: Command[], failures: number, tries: number, lose: () => void, closed: number
let sup: ReturnType<typeof makeSupport>
let looks: number, logged: string[]

beforeEach(() => {
  engine = new Engine(structuredClone(starter))
  engine.show.scenes[0].name = NAME
  dir = mkdtempSync(join(tmpdir(), 'bitgil-sup-'))
  writeFileSync(join(dir, 'index.html'), '<html><head></head></html>')
  editOpen = false; ran = []; failures = tries = closed = looks = 0
  logged = [`씬 ${NAME} 오류 C:\\Users\\Hong Gil\\AppData\\x.js`]
  sup = makeSupport({
    openTunnel: async (port, onLost) => {
      tries++
      if (failures-- > 0) throw new Error('연결이 끊김')
      lose = onLost
      return { url: `http://127.0.0.1:${port}`, close: () => { closed++ } }
    },
    appDir: dir,
    docs: 'D:\\홍길동\\문서함',
    state: () => ({
      frame: [0, 255, 7], previewOut: {}, live: {}, phone: { text: `이음길 · 봉사자A: ${NAME}`, at: 1 }, support: sup.state(), editMode: editOpen, pinEnabled: true, pinSet: true, master: 1, blackout: false, sound: null, saveError: '',
      output: { enabled: true, connected: false, port: '', error: '장치 없음' },
      remote: { on: true, code: CODE, urls: ['http://192.168.0.9:8130'], error: '', clients: 0 }
    }) as unknown as State,
    show: () => engine.show, showRev: () => 3,
    extra: async () => { looks++; return { windows: '10.0.26100', error_log: logged } },
    run: (cmds) => cmds.forEach((c) => { ran.push(c); runCommand(engine, c, 0) }),
    editOpen: () => editOpen, log: () => {}, retryMs: 1
  })
})
afterEach(() => { sup.stop(); rmSync(dir, { recursive: true }) })

async function begin(names = false) {
  expect(await sup.start('조명이 안 켜져요', names)).toBe('')
  const [url, key] = sup.url().split('/#')
  const ask = async (path: string, body?: unknown, auth = key) => {
    const r = await fetch(url + path, { headers: { authorization: `Bearer ${auth}` }, ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }) })
    const text = await r.text()
    return { status: r.status, text, body: JSON.parse(text) }
  }
  const propose = (...commands: unknown[]) => ask('/support', { tool: 'propose', input: { title: '고치기', reason: '겹쳐서', commands } })
  return { url, key, ask, propose }
}

describe('원격 지원', () => {
  it('열쇠가 맞아야 읽고, 화면 파일 말고는 아무 문도 없다', async () => {
    const { url, key, ask } = await begin()
    expect((await ask('/support', undefined, 'x')).status).toBe(401)
    expect((await ask('/live', undefined, '')).status).toBe(401)
    expect(await (await fetch(url + '/')).text()).toContain('bridge.js')
    expect((await fetch(url + '/..%2f..%2fpackage.json')).status).toBe(404)
    for (const path of ['/api/send', '/cmd?c=next', '/unlock?pin=1234', '/setup', '/live']) expect((await ask(path, [{ t: 'default' }])).status).toBe(405)
    expect(ran).toEqual([])
    expect(JSON.stringify(sup.state())).not.toContain(key) // 폰 원격 화면으로도 가는 값
    const live = (await ask('/live?rev=-1')).body
    expect(live.show.fixtures.length).toBe(engine.show.fixtures.length)
    expect((await ask('/live?rev=3')).body.show).toBeUndefined()
    expect(sup.state()!.watching).toBe(true)
    expect((await ask('/support', { tool: 'say', input: { text: 'x'.repeat(70_000) } })).status).toBe(413)
  })

  it('접속 코드·컴퓨터 사용자 이름은 늘 빼고, 씬 이름은 고른 때만 보낸다', async () => {
    const hidden = await begin()
    const scene = { t: 'selectScene', id: engine.show.scenes[0].id }
    const texts = [(await hidden.propose(scene)).text, (await hidden.ask('/support')).text, (await hidden.ask('/live?rev=-1')).text, await sup.file(false)]
    expect(sup.state()!.chat.at(-1)!.proposal!.lines[0]).toContain(NAME) // 현장에는 이름으로 보임
    for (const t of texts) for (const secret of [NAME, CODE, '192.168', 'Hong Gil']) expect(t).not.toContain(secret)
    expect((await hidden.ask('/support')).body.dmx_nonzero).toEqual({ 2: 255, 3: 7 })
    sup.stop()
    const shown = (await (await begin(true)).ask('/support')).text
    expect(shown).toContain(NAME)
    for (const secret of [CODE, '192.168', 'Hong Gil']) expect(shown).not.toContain(secret)
  })

  it('제안은 현장에서 적용해야 실행되고, 편집 모드 규칙을 지킨다', async () => {
    const { propose } = await begin()
    const f = engine.show.fixtures[0]
    const old = f.address
    const r = await propose({ t: 'editFixture', id: f.id, edit: { address: 401 } })
    expect(r.body.result).toMatchObject({ needs_edit_mode: true, lines: [`조명 ${f.id}: DMX 주소 ${old} → 401`] })
    const id = r.body.result.id
    expect(ran).toEqual([])
    expect(sup.answer(id, true)).toContain('편집 모드')
    editOpen = true
    f.address = 300 // 그사이 현장에서 고침
    expect(sup.answer(id, true)).toContain('그사이')
    expect(ran).toEqual([])
    f.address = old
    expect(sup.answer(id, true)).toBe('')
    expect(f.address).toBe(401)
    expect(sup.answer(id, true)).toContain('이미')
    expect(ran.length).toBe(1)
    const no = (await propose({ t: 'blackout', on: true })).body.result.id
    expect(sup.answer(no, false)).toBe('')
    expect(sup.state()!.chat.at(-1)!.proposal!.status).toBe('rejected')
    expect(ran.length).toBe(1)
    for (let i = 0; i < 5; i++) expect((await propose({ t: 'default' })).status).toBe(200)
    expect((await propose({ t: 'default' })).status).toBe(400) // 답 없는 제안은 5개까지
  })

  it('못 열면 두 번 더 해 보고, 기다리는 사이 끝내면 바로 닫는다', async () => {
    failures = 2
    await begin()
    expect(tries).toBe(3)
    expect(await sup.start('또', false)).toContain('이미')
    sup.stop()
    failures = 9; tries = 0
    expect(await sup.start('x', false)).toContain('연결이 끊김')
    expect([tries, sup.state()]).toEqual([3, null])
    failures = 0; closed = 0
    const opening = sup.start('x', false)
    sup.stop()
    expect(await opening).toBe('')
    expect(sup.state()).toBeNull()
  })

  it('끝내거나 끊기거나 한 시간이 지나면 닫힌다', async () => {
    const { ask } = await begin()
    sup.stop()
    expect(closed).toBe(1)
    await expect(ask('/support')).rejects.toThrow()
    await begin()
    lose()
    expect(sup.state()).toBeNull()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await sup.start('x', false)
      vi.advanceTimersByTime(3600_000)
    } finally { vi.useRealTimers() }
    expect(sup.state()).toBeNull()
  })
})

describe('원격 지원이 조명과 개인 정보를 지키는지', () => {
  it('한꺼번에 여러 번 읽어도 장비 확인은 한 번, 쇼 전체는 1초에 한 번만 만든다', async () => {
    const { ask } = await begin()
    const all = await Promise.all(Array.from({ length: 10 }, () => ask('/support')))
    expect([all.every((r) => r.status === 200), looks]).toEqual([true, 1])
    const live = await Promise.all(Array.from({ length: 10 }, () => ask('/live?rev=-1')))
    expect(live.filter((r) => r.body.show).length).toBe(1)
    expect(live.every((r) => r.body.state)).toBe(true)
  })

  it('어떤 이름과 글이 있어도 답은 바른 JSON 이다', async () => {
    const { ask } = await begin()
    engine.show.scenes[0].name = '"'
    engine.show.scenes[1].name = 'error'
    await ask('/support', { tool: 'say', input: { text: 'C:\\Users\n다음 "줄"' } })
    expect((await ask('/support')).body).toMatchObject({ windows: '10.0.26100', error_log: [expect.any(String)] })
    expect(JSON.parse(await sup.file(false)).error_log).toHaveLength(1)
  })

  it('누른 사람 이름, 바꾸기 전 씬 이름, 내부 주소, 문서 폴더 경로도 보내지 않는다', async () => {
    const { ask, propose } = await begin()
    await propose({ t: 'selectScene', id: engine.show.scenes[0].id })
    engine.show.scenes[0].name = '새 이름'
    logged = [`${NAME} dial 192.168.0.9:443 172.20.1.2 10.1.2.3`, 'D:\\홍길동\\문서함\\빛길\\show.bitgil.json', 'file:///D:/홍길동/문서함/빛길']
    const text = (await ask('/support')).text + (await ask('/live?rev=-1')).text
    for (const secret of [NAME, '새 이름', '봉사자A', '192.168', '172.20', '10.1.2', '홍길동']) expect(text).not.toContain(secret)
    expect(sup.state()!.chat.at(-1)!.proposal!.lines[0]).toContain(NAME)
  })

  it('10분이 지난 제안은 적용하지 않고 거절만 된다', async () => {
    const { propose } = await begin()
    const id = (await propose({ t: 'blackout', on: true })).body.result.id
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 601_000 })
    try {
      expect(sup.answer(id, true)).toContain('10분')
      expect(ran).toEqual([])
      expect(sup.answer(id, false)).toBe('')
    } finally { vi.useRealTimers() }
  })

  it('이미 바뀐 자리 바꾸기를 다시 적용하지 않는다', async () => {
    editOpen = true
    const { propose } = await begin()
    const [a, b] = engine.show.fixtures
    const c = { t: 'swapFixtures', a: a.id, b: b.id }
    const id = (await propose(c)).body.result.id
    runCommand(engine, c as Command, 0)
    expect(sup.answer(id, true)).toContain('그사이')
  })
})

describe('제안 검사', () => {
  const make = (...commands: unknown[]) => makeProposal(starter, { title: 'a', reason: 'b', commands })
  it('허락한 명령과 바른 값만 받고 쇼는 안 바꾼다', () => {
    const before = JSON.stringify(starter)
    const id = starter.fixtures[0].id
    const bad: unknown[] = [
      null, {}, { t: 'remote', on: true }, { t: 'pinEnabled', on: false }, { t: 'deleteScene', id: starter.scenes[0].id }, { t: 'autoUpdate', on: false },
      { t: 'master', value: 2 }, { t: 'master', value: '1' }, { t: 'output', on: 'no' }, { t: 'sound', on: true }, { t: 'dmxPort', path: 'C:\\x' }, { t: 'dmxType', type: 'toString' }, { t: 'dmxTest', secs: 99999 },
      { t: 'find', id: '없음' }, { t: 'chTest', ch: 1.5 }, { t: 'chTest', ch: 513 }, { t: 'set', ids: [id], attr: '없음', value: 1 },
      { t: 'editFixture', id, edit: {} }, { t: 'editFixture', id, edit: { address: 600 } }, { t: 'editFixture', id, edit: { address: 5, type: 'x' } }, { t: 'editFixture', id, edit: { verified: 'false' } },
      { t: 'dmxType', type: ['udmx'] },
      ...[{ address: '0x40' }, { address: '5' }, { position: null }, { position: { x: 1, y: 2 } }, { position: { x: 1, y: 2, z: '3' } }, { aim: {} }, { direction: ['down'] }].map((edit) => ({ t: 'editFixture', id, edit })),
      ...[{ beam_deg: { 0: 1, 1: 90 } }, { beam_deg: [1, 90, '글'] }, { beam_deg: [1] }, { pan_deg: true }, { tilt_deg: '90' }].map((edit) => ({ t: 'editFixtureType', id: starter.fixture_types[0].id, edit }))
    ]
    for (const c of bad) expect(() => make(c), JSON.stringify(c)).toThrow()
    expect(() => make()).toThrow()
    expect(() => makeProposal(starter, undefined)).toThrow()
    const p = make({ t: 'output', on: true }, { t: 'chTest', ch: 5 }, { t: 'swapFixtures', a: id, b: starter.fixtures[1].id })
    expect([p.lines.length, p.needsEdit]).toEqual([3, true])
    expect(make({ t: 'master', value: 0.5 }).needsEdit).toBe(false)
    expect(make(
      { t: 'editFixture', id, edit: { address: 401, position: { x: 1, y: 2, z: 3 }, aim: null, direction: 'down' } },
      { t: 'editFixtureType', id: starter.fixture_types[0].id, edit: { beam_deg: [10, 30], pan_invert: true } }
    ).lines).toHaveLength(2)
    expect(JSON.stringify(starter)).toBe(before)
  })
})
