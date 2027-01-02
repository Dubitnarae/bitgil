import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Engine } from '../core/engine/engine'
import type { Effect, Show } from '../core/engine/types'
import { runCommand, type Command } from './commands'
import { chunks, openRecord, readChunk, stateAt, writeSwitch } from './record'
import { makeRecording } from './recording'

const starter: Show = JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))
const START = new Date(2027, 0, 3, 10, 30).getTime()
const STEP = 25
const THUMB = (n: number) => `data:image/jpeg;base64,${'QUJD'.repeat(n)}`

let root: string
let folder: string
let clock: number
let errors: unknown[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bitgil-rec-'))
  folder = join(root, 'logs', 'detail')
  clock = START
  errors = []
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))

/** 늘 같은 차례로 나오는 마구잡이 수(실패를 다시 볼 수 있게) */
function dice(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, pick: <T>(list: T[]) => list[Math.floor(next() * list.length)] }
}

/** 기록에서 그때의 엔진을 만든다 */
function revive(state: Record<string, unknown>) {
  const inside = Object.entries(state).filter(([k]) => k.startsWith('engine/')).map(([k, v]) => [k.slice(7), v])
  return Object.assign(new Engine(state.show as Show), Object.fromEntries(inside))
}

/** 빛길 하나를 켜고 가짜 시계로 돌린다 */
function program(seed: number) {
  const { next, pick } = dice(seed)
  let diedAt = 0
  const engine = new Engine(structuredClone(starter))
  const rec = openRecord({ folder, shared: root, app: '빛길', version: '1.0.0', fail: (e) => errors.push(e), now: () => diedAt || clock, switched: (s) => recording.switched(s.on) })
  const recording = makeRecording(rec)
  recording.show(engine.show)
  const truth: { at: number; frame: number[]; live: string; preview: string; engine: string; show: Show }[] = []

  const scene = () => pick(engine.show.scenes).id
  const fixture = () => pick(engine.show.fixtures).id
  const effects = (): Effect[] => [{ type: pick(['wave', 'flash', 'color', 'circle'] as const), fixtures: engine.show.fixtures.map((f) => f.id), size: 100 * next(), speed: 300 * next(), repeat: 1 + 3 * next(), spread: 100 * next() }]
  const someCommand = (): Command => pick<() => Command>([
    () => ({ t: 'set', ids: [fixture(), fixture()], attr: pick(['dimmer', 'red', 'pan', 'tilt', 'shutter']), value: 255 * next() }),
    () => ({ t: 'selectScene', id: scene() }),
    () => ({ t: 'apply', fade: 6 * next() }),
    () => ({ t: 'apply', fade: 0 }),
    () => ({ t: 'cancel' }),
    () => ({ t: 'clearManual' }),
    () => ({ t: 'blackout', on: next() < 0.3 }),
    () => ({ t: 'master', value: next() }),
    () => ({ t: 'fader', id: scene(), value: next() }),
    () => ({ t: 'fadersDown' }),
    () => ({ t: 'default' }),
    () => ({ t: 'sound', on: next() < 0.6 }),
    () => ({ t: 'effectRate', value: 3 * next() }),
    () => ({ t: 'setEffects', id: scene(), effects: effects() }),
    () => ({ t: 'effectDraft', id: scene(), effects: effects() }),
    () => ({ t: 'effectDraft', id: null }),
    () => ({ t: 'setCuelist', list: [1, 2, 3, 4].map(() => ({ scene: scene(), fade: 3 * next(), auto: 1 + next() * 4 })) }),
    () => ({ t: 'cue', index: Math.floor(next() * 4) }),
    () => ({ t: 'nextCue' }),
    () => ({ t: 'autoCue', on: true }),
    () => ({ t: 'find', id: next() < 0.5 ? null : fixture() }),
    () => ({ t: 'findSet', attr: 'dimmer', value: 255 * next() }),
    () => ({ t: 'chTest', ch: next() < 0.7 ? null : 1 + Math.floor(next() * 512), value: 200 }),
    () => ({ t: 'saveScene', name: '시험', temp: true, thumb: THUMB(Math.ceil(next() * 50)) }),
    () => ({ t: 'faderMode', mode: pick(['live', 'preview'] as const) }),
    () => ({ t: 'editFixture', id: fixture(), edit: { verified: next() < 0.5 } })
  ])()

  return {
    engine, rec, recording, truth,
    /** 갑자기 꺼짐. 시험 안에서는 타이머가 살아 있으므로 시계를 세워 더 적지 못하게 한다 */
    die() { diedAt = clock },
    press(c: Command) {
      try {
        recording.cmd('노트북', c, () => { if (runCommand(engine, c, clock) === 'showChanged') recording.show(engine.show) })
      } catch { /* 지금 할 수 없는 명령도 섞여 있다. 기록에는 오류로 남는다 */ }
    },
    /** 출력 루프를 ms 만큼 */
    async run(ms: number, chance = 0) {
      for (const end = clock + ms; clock < end; clock += STEP) {
        if (next() < chance) this.press(someCommand())
        if (engine.soundOn) this.press({ t: 'soundLevel', factor: next(), mic: { rms: next(), sens: 50, floor: 40, name: '마이크' } })
        engine.tickAuto(clock)
        const frame = engine.frame(clock)
        recording.tick(performance.now(), engine, frame, {})
        // 0.1초 안의 마지막 값이 적히므로 그 자리에서 견준다
        if (clock % 100 === 75 && next() < 0.02) truth.push({
          at: clock, frame: [...frame], engine: JSON.stringify(engine.internals()), show: structuredClone(engine.show), // output 이 끝난 페이드를 지우므로 먼저
          live: JSON.stringify(engine.output(clock)), preview: JSON.stringify(engine.previewOutput(clock))
        })
        if (clock % 1000 === 0) await rec.tick()
      }
    }
  }
}

/** 기록만으로 그때의 쇼·엔진·512채널이 모두 같은지 */
function check(truth: ReturnType<typeof program>['truth']) {
  for (const want of truth) {
    const state = stateAt(folder, want.at)!
    expect(state.dmx).toEqual(want.frame)
    const e = revive(state)
    expect(e.internals()).toEqual(JSON.parse(want.engine))
    const noThumb = (s: Show) => ({ ...s, scenes: s.scenes.map((x) => ({ ...x, thumb: !!x.thumb })) })
    expect(noThumb(e.show)).toEqual(noThumb(want.show))
    expect([...e.frame(want.at)]).toEqual(want.frame)
    expect(e.output(want.at)).toEqual(JSON.parse(want.live))
    expect(e.previewOutput(want.at)).toEqual(JSON.parse(want.preview))
  }
}

test.each([1, 2])('마구 조작한 4분을 기록만으로 되살린다: 쇼·엔진 상태·512채널 (%i)', async (seed) => {
  const p = program(seed)
  await p.run(4 * 60_000, 0.03)
  p.rec.close()
  expect(errors).toEqual([])
  expect(p.truth.length).toBeGreaterThan(25)
  // 시험이 빈 조명만 견주고 통과하지 않게
  expect(p.truth.filter((t) => t.frame.some((v) => v > 0)).length).toBeGreaterThan(12)
  check(p.truth)
}, 60_000)

test('갑자기 꺼졌다 켜진 날도 앞뒤를 되살리고, 잃은 구간은 모르는 때로 나온다', async () => {
  const before = program(3)
  await before.run(90_000, 0.03)
  before.die()
  const diedAt = clock
  clock += 20_000
  const after = program(4)
  await after.run(30_000, 0.03)
  after.rec.close()
  check(before.truth.filter((t) => t.at < START + 60_000))
  check(after.truth)
  expect(stateAt(folder, diedAt - 5000)).toBeUndefined()
  expect(stateAt(folder, diedAt + 5000)).toBeUndefined()
  before.rec.close()
}, 60_000)

test('껐다 켜면 그사이 바뀐 것과 씬 그림까지 다시 적는다', async () => {
  const p = program(5)
  const jpeg = THUMB(9)
  p.press({ t: 'saveScene', name: '가', temp: true, thumb: jpeg })
  await p.run(3000)
  await writeSwitch(root, false, '이음길')
  await p.run(5000)
  p.press({ t: 'blackout', on: true })
  await p.run(3000)
  await writeSwitch(root, true, '빛길')
  await p.run(6000)
  p.rec.close()
  expect(stateAt(folder, START + 9000)).toBeUndefined()
  const state = stateAt(folder, clock - STEP)!
  expect(state['engine/blackout']).toBe(true)
  const id = (state.show as Show).scenes.at(-1)!.thumb
  const thumbs = chunks(folder).map((f) => readChunk(f).filter((l) => l.e === 'thumb').map((l) => l.d))
  expect(thumbs).toEqual([[{ id, jpeg }], [{ id, jpeg }]])
})

test('명령은 누른 곳과 결과까지 순서대로 적고, 마이크 값은 일이 아니라 상태로 적는다', () => {
  const rec = openRecord({ folder, shared: root, app: '빛길', version: '1', fail: (e) => errors.push(e), now: () => clock })
  const r = makeRecording(rec)
  r.cmd('노트북', { t: 'master', value: 0.5 }, () => undefined)
  expect(() => r.cmd('폰 1.2.3.4', { t: 'find', id: 'x' }, () => { throw new Error('없음') })).toThrow('없음')
  r.cmd('노트북', { t: 'saveScene', name: '가', thumb: THUMB(1000) }, () => '막음')
  r.cmd('노트북', { t: 'soundLevel', factor: 0.5, mic: { rms: 0.123456789, sens: 50, floor: 40, name: '내장' } }, () => undefined)
  r.cmd('원격 화면 1.2.3.4', null, () => undefined)
  rec.close()
  const lines = chunks(folder).flatMap(readChunk)
  expect(lines.filter((l) => l.e).map((l) => l.d)).toEqual([
    { from: '노트북', cmd: { t: 'master', value: 0.5 } },
    { from: '폰 1.2.3.4', cmd: { t: 'find', id: 'x' }, error: '없음' },
    { from: '노트북', cmd: { t: 'saveScene', name: '가', thumb: '(그림)' }, result: '막음' },
    { from: '원격 화면 1.2.3.4', cmd: null }
  ])
  expect(stateAt(folder, clock)).toEqual({ mic: { rms: 0.12346, sens: 50, floor: 40, name: '내장' } })
  expect(errors).toEqual([])
})
