import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runCommand } from '../../main/commands'
import { Engine } from './engine'

const show = JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))
/** 첫 네 씬으로 만든 순서 목록 */
function setup(auto?: number) {
  const e = new Engine(structuredClone(show))
  const s = e.show.scenes.slice(0, 5).map((x) => x.id)
  const row = (i: number) => ({ scene: s[i], fade: 0, ...(auto && { auto }) })
  e.setCuelist([0, 1, 2, 3].map(row))
  const on = () => s.findIndex((id) => e.faders[id] > 0)
  return { e, s, row, on }
}

describe('순서 목록을 고친 뒤의 지금 위치', () => {
  const cases: [string, number[], number][] = [ // 새 목록, [다음]에 켜질 씬(지금은 1번 씬)
    ['앞줄 빼기', [1, 2, 3], 2], ['뒤로 옮기기', [0, 2, 1, 3], 3], ['앞에 끼우기', [4, 0, 1, 2, 3], 2],
    ['지금 줄 빼기', [0, 2, 3], 2], ['지금 줄까지 모두 빼기', [2, 3], 2], ['뒷줄 빼기', [0, 1, 3], 3]
  ]
  it.each(cases)('%s', (_n, list, want) => {
    const { e, row, on } = setup()
    e.goNextCue(0); e.goNextCue(0)
    expect(on()).toBe(1)
    e.setCuelist(list.map(row))
    e.goNextCue(0)
    expect(on()).toBe(want)
  })
  it('페이드 시간만 고치면 그 자리 그대로', () => {
    const { e, row, on } = setup()
    e.goNextCue(0); e.goNextCue(0)
    e.setCuelist([row(0), { ...row(1), fade: 5 }, row(2), row(3)])
    e.goNextCue(0)
    expect(on()).toBe(2)
  })
})

describe('폰 [다음]과 노트북 미리보기', () => {
  it('노트북에서 올렸다 취소하거나 아직 적용 안 한 줄은 건너뛰지 않는다', () => {
    const { e, on } = setup()
    e.goNextCue(0)
    e.loadCue(1); e.cancel()
    expect(e.cue).toBe(0)
    e.loadCue(2)
    e.goNextCue(0)
    expect(on()).toBe(1)
  })
  it('손으로 골라 둔 씬은 미리보기에 남고, 순서로 올린 줄은 남지 않는다', () => {
    const { e, s, on } = setup()
    e.selectScene(s[4])
    e.goNextCue(0)
    expect([on(), e.previewFaders[s[4]], e.pending]).toEqual([0, 1, true])
    e.cancel(); e.loadCue(2)
    e.goNextCue(0)
    expect([on(), e.pending]).toEqual([1, false])
  })
})

describe('자동 진행을 멈추는 때', () => {
  it('기본 조명과 다른 씬 적용은 멈추고, 밝기만 고친 적용은 계속', () => {
    for (const [act, stops] of [
      [(e: Engine) => runCommand(e, { t: 'default' }, 1000), true],
      [(e: Engine, s: string[]) => { e.selectScene(s[4]); runCommand(e, { t: 'apply', fade: 0 }, 1000) }, true],
      [(e: Engine) => { e.setPreview([e.show.fixtures[0].id], 'dimmer', 9); runCommand(e, { t: 'apply', fade: 0 }, 1000) }, false]
    ] as const) {
      const { e, s } = setup(5)
      e.setAuto(0, true)
      act(e, s)
      expect(e.autoAt === null).toBe(stops)
    }
  })
  it('남은 줄이 없어지면 꺼지고, 나중에 줄을 추가해도 저절로 켜지지 않는다', () => {
    const { e, row, on } = setup(5)
    e.setAuto(0, true)
    e.setCuelist([row(0)])
    e.tickAuto(5000)
    expect(e.autoAt).toBeNull()
    e.setCuelist([row(0), row(1)])
    e.tickAuto(9000)
    expect(on()).toBe(0)
  })
})

it('이어가기는 켜 둔 블랙아웃을 풀지 않고 소리 반응·채널 시험을 끝낸다', () => {
  const { e } = setup()
  e.goNextCue(0)
  const old = e.snapshot()
  e.setBlackout(0, true); e.setSound(true); e.setChTest({ ch: 1, value: 9 })
  e.restore(old)
  expect([e.blackout, e.soundOn, e.chTest, e.liveCue]).toEqual([true, false, null, 0])
})
