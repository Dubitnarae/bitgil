import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { Engine } from '../core/engine/engine'
import { cleanEffects } from '../core/engine/effects'
import type { Show } from '../core/engine/types'
import { runCommand, type Command } from './commands'
import { allowedInOperation } from './editmode'
import { makeProposal } from './support/proposal'
import { PAGE } from './remote/page'

const show = (): Show => JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))
const run = (e: Engine, c: unknown) => runCommand(e, c as Command, 0)

describe('이상한 값이 와도 출력은 계속된다', () => {
  it('수동 조정 지우기는 쇼에 없는 이름을 건드리지 않는다', () => {
    const e = new Engine(show())
    run(e, { t: 'clearManual', ids: ['constructor', '__proto__'], attrs: ['entries', 'toString'] })
    expect(typeof Object.entries).toBe('function')
    expect(typeof Object.prototype.toString).toBe('function')
  })
  it('숫자가 아닌 밝기·페이더·순서 번호는 무시하거나 거절', () => {
    const s = show()
    s.cuelist = [{ scene: 'P1-01', fade: 0 }, { scene: 'P1-03', fade: 0 }]
    const e = new Engine(s)
    run(e, { t: 'master' })
    expect(e.master).toBe(1)
    run(e, { t: 'fader', id: 'P1-01' })
    expect(e.faders).toEqual({})
    expect(() => run(e, { t: 'cue', index: '0' })).toThrow()
    expect(e.cue).toBe(-1)
  })
  it('쇼에 있는 조명의 있는 채널만 조정된다', () => {
    const e = new Engine(show())
    run(e, { t: 'set', ids: ['1-1', '없음', '__proto__'], attr: 'dimmer', value: 10 })
    run(e, { t: 'set', ids: ['1-1'], attr: '없는채널', value: 10 })
    run(e, { t: 'set', ids: ['1-1'], attr: 'red' })
    expect(e.preview).toEqual({ '1-1': { dimmer: 10 } })
  })
  it('자동 진행이 없는 씬을 만나면 자동만 멈추고 출력은 계속', () => {
    const s = show()
    s.cuelist = [{ scene: 'P1-01', fade: 0, auto: 1 }, { scene: '없음', fade: 0 }]
    const e = new Engine(s)
    e.setPreview(['1-1'], 'dimmer', 7)
    e.setAuto(0, true)
    e.tickAuto(1000)
    expect(e.autoAt).toBeNull()
    expect(e.preview).toEqual({ '1-1': { dimmer: 7 } })
    expect(e.frame(1000).some((v) => v > 0)).toBe(true)
  })
  it('효과는 100개까지', () => {
    const e = { type: 'wave', fixtures: ['1-1'], size: 1, speed: 1, repeat: 1, spread: 1 } as const
    expect(cleanEffects(show(), Array(500).fill(e))).toHaveLength(100)
  })
  it('기구 초기화 채널은 운영 모드에서 못 바꾼다(위치 찍기의 미세 채널은 됨)', () => {
    const ok = (attr: string) => allowedInOperation({ t: 'set', ids: ['1-1'], attr, value: 1 }, show())
    expect(ok('reset')).toBe(false)
    expect(['dimmer', 'white', 'pan_fine', 'tilt_fine', 'shutter'].every(ok)).toBe(true)
  })
  it('같은 조명을 되풀이한 제안은 거절', () => {
    const p = (ids: string[]) => makeProposal(show(), { title: 'a', reason: 'b', commands: [{ t: 'set', ids, attr: 'dimmer', value: 1 }] })
    expect(p(['1-1']).lines).toHaveLength(1)
    expect(() => p(['1-1', '1-1'])).toThrow()
  })
  it('폰 화면은 쇼 파일에서 온 글을 모두 esc 로 넣는다', () => {
    expect(PAGE).not.toMatch(/\+(c\.fade|x\.id|x\.batten|f\.batten|o\.id|o\.batten)\+'/)
  })
})
