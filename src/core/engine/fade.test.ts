import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Show } from './types'
import { Engine } from './engine'
import { buildFrame } from './frame'

const base: Show = JSON.parse(readFileSync('data/starter-show.bitgil.json', 'utf-8'))
// 2-1 = 11ch(셔터 0 = 열림), 1-1 = 무빙 워시(셔터 255 = 열림, 0 = 닫힘), 1-12 = 16비트 밝기
const make = () => new Engine({
  ...structuredClone(base),
  scenes: [
    { id: 'A', name: 'A', fade_seconds: 2, values: { '2-1': { dimmer: 255, red: 100 }, '1-1': { dimmer: 255, shutter: 255, pan: 100, tilt: 142, red: 50 }, '1-12': { dimmer: 255, dimmer_fine: 255 } } },
    { id: 'B', name: 'B', fade_seconds: 2, values: { '2-1': { dimmer: 255, red: 200 } } },
    { id: 'S', name: '스트로브', fade_seconds: 2, values: { '2-1': { dimmer: 255, red: 0, shutter: 90 } } },
    { id: 'C', name: 'C', fade_seconds: 2, values: { '3-4': { dimmer: 100 } } }
  ]
})
const on = (id: string) => { const e = make(); e.selectScene(id); e.apply(0, 0); return e }
const go = (e: Engine, id: string, now: number, s: number) => { e.selectScene(id); e.apply(now, s) }

describe('씬 전환', () => {
  it('두 씬에서 다 켜진 조명은 어두워지지 않고, 색은 서서히 바뀐다', () => {
    const e = on('A')
    go(e, 'B', 0, 2)
    const at = (t: number) => e.output(t)['2-1']
    for (const t of [0, 25, 500, 1000, 1999, 2000]) expect(at(t).dimmer).toBe(255)
    // t 를 되돌려 보면 끝난 페이드가 정리되므로 새로 만든다
    const f = on('A')
    go(f, 'B', 0, 2)
    expect([0, 1000, 2000].map((t) => f.output(t)['2-1'].red)).toEqual([100, 150, 200])
  })
  it('켜진 조명을 손으로 조금 고쳐 적용하면 지금 값에서 출발한다', () => {
    const e = on('A')
    e.setPreview(['2-1'], 'dimmer', 235)
    e.apply(0, 2)
    expect([0, 1000, 2000].map((t) => e.output(t)['2-1'].dimmer)).toEqual([255, 245, 235])
    e.clearManual()
    e.apply(3000, 2)
    expect([3000, 4000, 5000].map((t) => e.output(t)['2-1'].dimmer)).toEqual([235, 245, 255])
  })
  it('스트로브 씬에서 나오면 바로 멈춘다', () => {
    const e = on('S')
    go(e, 'B', 0, 2)
    expect(e.output(25)['2-1'].shutter).toBe(0)
  })
  it('무빙이 없는 씬으로 가면 셔터를 연 채 어두워지고, 방향은 끝난 뒤에도 그대로', () => {
    const e = on('A')
    e.frame(0)
    go(e, 'B', 0, 2)
    expect(e.output(1000)['1-1']).toMatchObject({ shutter: 255, tilt: 142, red: 50 })
    expect(e.output(1000)['1-1'].dimmer).toBeGreaterThan(100)
    e.frame(1000)
    const f = e.frame(5000), wash = e.show.fixtures.find((x) => x.id === '1-1')!
    expect(f[wash.address + 1]).toBe(142) // 틸트 = 3번째 채널
    expect(f[wash.address + 4]).toBe(0) // 밝기는 0
  })
  it('꺼진 무빙을 손으로 켜면 셔터·방향은 처음부터 새 값, 밝기만 올라간다. 닫는 셔터는 끝에', () => {
    const e = on('B')
    for (const [a, v] of [['dimmer', 255], ['shutter', 255], ['tilt', 150]] as const) e.setPreview(['1-1'], a, v)
    e.apply(0, 2)
    expect(e.output(25)['1-1']).toMatchObject({ shutter: 255, tilt: 150 })
    expect(e.output(1000)['1-1'].dimmer).toBe(128)
    e.output(2000)
    e.setPreview(['1-1'], 'shutter', 0)
    e.apply(3000, 2)
    expect(e.output(4900)['1-1'].shutter).toBe(255)
    expect(e.output(5000)['1-1'].shutter).toBe(0)
  })
  it('페이드 중 다른 페이더를 만지면 그 페이더만 바로, 전환은 끝까지 간다', () => {
    const e = on('A')
    go(e, 'B', 0, 4)
    e.setFader(1000, 'C', 1)
    expect(e.output(1000)['3-4'].dimmer).toBe(100)
    expect(e.currentFaders(1000)).toMatchObject({ A: 0.75, B: 0.25, C: 1 })
    expect(e.currentFaders(4000)).toMatchObject({ A: 0, B: 1, C: 1 })
    expect(e.pending).toBe(false)
  })
  it('페이드 중에 또 바꿔도 튀지 않고, 아무리 많이 겹쳐도 끝난다', () => {
    const e = on('A')
    go(e, 'B', 0, 2)
    const before = e.output(1000)['2-1'].red
    go(e, 'A', 1000, 2)
    expect(e.output(1000)['2-1'].red).toBe(before)
    for (let i = 0; i < 1000; i++) go(e, i % 2 ? 'A' : 'B', 1000 + i, 60)
    const t0 = performance.now()
    e.frame(3000)
    expect(performance.now() - t0).toBeLessThan(25)
    expect(e.output(70_000)['2-1'].red).toBe(100)
    expect(e.fading).toBe(false)
  })
  it('컴퓨터 시계가 뒤로 가면 페이드를 끝낸다', () => {
    const e = on('A')
    go(e, 'B', 100_000, 3)
    expect(e.output(40_000)['2-1']).toMatchObject({ dimmer: 255, red: 200 })
    expect(e.fading).toBe(false)
  })
})

describe('미리보기는 실제 조명을 바꾸지 않는다', () => {
  it('여러 씬이 켜져 있어도 씬 버튼·페이더로 겹친 순서가 실제에 새지 않고, 취소하면 돌아온다', () => {
    const e = make()
    e.setFader(0, 'A', 1)
    e.setFader(0, 'B', 1)
    const live = e.frame(0)
    e.selectScene('C')
    e.selectScene('A')
    expect(e.frame(0)).toEqual(live)
    e.cancel()
    expect(e.pending).toBe(false)
    e.faderMode = 'preview'
    e.setFader(0, 'A', 0)
    e.setFader(0, 'A', 1)
    expect(e.frame(0)).toEqual(live)
    expect(e.pending).toBe(true) // 순서만 바뀌어도 [적용]할 것이 있다
    e.apply(0, 0)
    expect(e.output(0)['2-1'].red).toBe(100)
  })
})

describe('밝기', () => {
  it('깜빡임 효과는 그 씬이 만든 밝기에만, 손으로 정한 밝기는 안 흔들린다', () => {
    const e = make()
    e.show.scenes[2].effects = [{ type: 'flash', fixtures: ['2-1'], size: 100, speed: 60, repeat: 1, spread: 0 }]
    e.setFader(0, 'A', 1)
    e.setFader(0, 'S', 0.01)
    expect([200, 700].map((t) => e.output(t)['2-1'].dimmer)).toEqual([255, 255])
    e.setFader(0, 'A', 0)
    e.setFader(0, 'S', 1)
    expect([200, 700].map((t) => e.output(t)['2-1'].dimmer)).toEqual([255, 0])
    e.setPreview(['2-1'], 'dimmer', 200)
    e.apply(0, 0)
    expect([200, 700].map((t) => e.output(t)['2-1'].dimmer)).toEqual([200, 200])
  })
  it('16비트 밝기를 손으로 0 으로 내리면 완전히 0', () => {
    const e = on('A')
    e.setPreview(['1-12'], 'dimmer', 0)
    e.apply(0, 0)
    const f = e.frame(0)
    expect([f[107], f[108]]).toEqual([0, 0])
  })
  it('주소가 겹쳐도 블랙아웃이면 모든 밝기 채널이 0', () => {
    const s = structuredClone(base)
    const a = s.fixtures.find((f) => f.id === '2-1')!
    s.fixtures.find((f) => f.id === '2-2')!.address = a.address + 4 // 2-2 빨강이 2-1 밝기 자리
    const v = { '2-1': { dimmer: 255 }, '2-2': { red: 255, dimmer: 255 } }
    expect(buildFrame(s, v)[a.address + 3]).toBe(255)
    expect(buildFrame(s, v, 1, true)[a.address + 3]).toBe(0)
  })
})
