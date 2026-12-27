import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { Engine } from '../core/engine/engine'
import { runCommand } from './commands'
import { allowedInOperation } from './editmode'

const show = JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))

describe('기본 조명 씬', () => {
  it('정하면 쇼에 저장되고 [기본 조명]이 그 씬을 켠다', () => {
    const e = new Engine(structuredClone(show))
    const id = e.show.scenes[2].id
    expect(runCommand(e, { t: 'defaultScene', id }, 0)).toBe('showChanged')
    expect(e.show.default_scene).toBe(id)
    e.blackout = true
    runCommand(e, { t: 'sound', on: true }, 0)
    expect(allowedInOperation({ t: 'sound', on: true }, e.show)).toBe(true) // 찬양 중 운영 모드에서 켬
    runCommand(e, { t: 'default' }, 0)
    expect(e.blackout).toBe(false)
    expect(e.soundOn).toBe(false) // 기본 조명은 소리 반응도 끈다
    expect(e.currentFaders(10_000)[id]).toBe(1)
  })
  it('없는 씬은 거부, 운영 모드에서는 막힘', () => {
    const e = new Engine(structuredClone(show))
    expect(() => runCommand(e, { t: 'defaultScene', id: 'X' }, 0)).toThrow()
    expect(allowedInOperation({ t: 'defaultScene', id: 'P1-01' }, e.show)).toBe(false)
  })
})

describe('비상 버튼', () => {
  it('블랙아웃을 켠 직후의 끄기는 무시하고, 조금 뒤에는 꺼진다', () => {
    const e = new Engine(structuredClone(show))
    runCommand(e, { t: 'blackout', on: true }, 10_000)
    runCommand(e, { t: 'blackout', on: true }, 10_600) // 둘이 같이 눌러도 처음 켠 때부터 센다
    runCommand(e, { t: 'blackout', on: false }, 10_600)
    expect(e.blackout).toBe(true)
    runCommand(e, { t: 'blackout', on: false }, 10_700)
    expect(e.blackout).toBe(false)
  })
  it('기본 조명은 조명 찾기·채널 시험을 끝내고, 정한 씬이 없어졌으면 첫 씬을 켠다', () => {
    const e = new Engine(structuredClone(show))
    e.show.default_scene = '없는 씬'
    e.setFind(0, e.show.fixtures[0].id)
    e.setChTest({ ch: 5, value: 255 })
    runCommand(e, { t: 'default' }, 1000)
    expect([e.find, e.chTest]).toEqual([null, null])
    expect(e.currentFaders(60_000)[e.show.scenes[0].id]).toBe(1)
  })
})
