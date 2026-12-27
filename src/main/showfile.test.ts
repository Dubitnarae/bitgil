import { describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Show } from '../core/engine/types'
import { BACKUP_DIR, listBackups, loadShowFile, openShow, parseShow, restoreBackup, saveShowFile, SHOW_FILE } from './showfile'

const starter = 'data/starter-show.bitgil.json'
const starterShow = (): Show => JSON.parse(readFileSync(starter, 'utf-8'))

describe('쇼 파일 저장', () => {
  it('파일이 없으면 시작 데이터를 읽고, 저장하면 그 파일을 읽는다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const show = loadShowFile(dir, starter)
    expect(show.scenes.length).toBeGreaterThan(0)
    show.name = '바꾼 이름'
    saveShowFile(dir, show)
    expect(loadShowFile(dir, starter).name).toBe('바꾼 이름')
    expect(readdirSync(dir)).not.toContain(SHOW_FILE + '.tmp')
  })

  it('저장할 때마다 이전 파일을 백업하고 최근 10개와 그날 첫 백업을 남긴다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const show = { name: '0' } as Show
    for (let i = 0; i <= 13; i++) {
      show.name = String(i)
      saveShowFile(dir, show, new Date(2026, 10, 8, 12, 0, i))
    }
    const backups = readdirSync(join(dir, BACKUP_DIR)).sort()
    expect(backups.length).toBe(11)
    // 마지막 백업 = 마지막 저장 직전 파일(12), 최근 10개 중 가장 오래된 것 = 3, 그날 첫 백업 = 0
    expect(JSON.parse(readFileSync(join(dir, BACKUP_DIR, backups[10]), 'utf-8')).name).toBe('12')
    expect(JSON.parse(readFileSync(join(dir, BACKUP_DIR, backups[1]), 'utf-8')).name).toBe('3')
    expect(JSON.parse(readFileSync(join(dir, BACKUP_DIR, backups[0]), 'utf-8')).name).toBe('0')
  })
  it('하루에 많이 저장해도 최근 14일의 날짜별 첫 백업은 남고, 더 오래된 것은 지운다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const save = (d: number, i: number) => saveShowFile(dir, { name: `${d}일-${i}` } as Show, new Date(2026, 10, d, 12, 0, i))
    for (const d of [1, 6, 7, 13, 20]) for (let i = 0; i < 12; i++) save(d, i)
    const names = readdirSync(join(dir, BACKUP_DIR)).sort().map((n) => JSON.parse(readFileSync(join(dir, BACKUP_DIR, n), 'utf-8')).name)
    // 20일 기준 14일 = 7~20일. 날짜별 첫 백업 = 그 전 저장일의 마지막 쇼
    expect(names).toEqual(['6일-11', '7일-11', '13일-11', ...Array.from({ length: 10 }, (_, i) => `20일-${i + 1}`)])
  })
  it('쇼 파일이 깨졌으면 가장 최근 백업으로 연다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const show = { ...starterShow(), name: 'A' }
    saveShowFile(dir, show, new Date(2026, 10, 8, 12, 0, 0))
    show.name = 'B'
    saveShowFile(dir, show, new Date(2026, 10, 8, 12, 0, 1)) // 백업 = A
    writeFileSync(join(dir, SHOW_FILE), '{깨진 파일')
    const notes: string[] = []
    expect(loadShowFile(dir, starter, (text) => notes.push(text)).name).toBe('A')
    expect(notes).toEqual([expect.stringContaining('백업(2026-11-08 12:00:01)')])
    // 깨진 파일은 따로 두어, 다음 저장 때 백업으로 들어가지 않는다
    saveShowFile(dir, show)
    expect(readdirSync(join(dir, BACKUP_DIR))).toHaveLength(1)
    expect(readdirSync(dir).filter((n) => n.startsWith('깨진 쇼'))).toHaveLength(1)
  })
  it('쇼 파일만 없어졌으면 백업으로 열고 알린다. 처음 켤 때와 정상일 때는 알리지 않는다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const notes: string[] = []
    const load = () => loadShowFile(dir, starter, (text) => notes.push(text))
    load()
    saveShowFile(dir, { ...starterShow(), name: 'A' })
    writeFileSync(join(dir, SHOW_FILE), '\uFEFF' + readFileSync(join(dir, SHOW_FILE), 'utf-8')) // 메모장으로 저장한 파일
    expect(load().name).toBe('A')
    expect(notes).toEqual([])
    saveShowFile(dir, { ...starterShow(), name: 'B' })
    unlinkSync(join(dir, SHOW_FILE))
    expect(load().name).toBe('A')
    expect(notes).toHaveLength(1)
  })
  it('저장이 실패하는 동안 백업이 밀려나지 않는다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const show = starterShow()
    for (let i = 0; i < 3; i++) saveShowFile(dir, show, new Date(2026, 10, 8, 12, 0, i))
    const before = readdirSync(join(dir, BACKUP_DIR))
    // 쇼 파일 자리에 지울 수 없는 것이 있어 바꿔치기가 안 되는 상황
    chmodSync(join(dir, SHOW_FILE), 0o444)
    let failed = 0
    for (let i = 10; i < 25; i++) try { saveShowFile(dir, show, new Date(2026, 10, 8, 12, 0, i)) } catch { failed++ }
    chmodSync(join(dir, SHOW_FILE), 0o666)
    expect(failed).toBe(15)
    expect(readdirSync(join(dir, BACKUP_DIR))).toEqual(before)
  })
})

describe('쇼 파일 가져오기 검사', () => {
  it('빛길 쇼는 통과, 다른 JSON·깨진 파일은 막는다', () => {
    const text = readFileSync(starter, 'utf-8')
    expect(parseShow(text).scenes.length).toBeGreaterThan(0)
    expect(() => parseShow('{"scenes":[]}')).toThrow('빛길 쇼 파일이 아닙니다')
    expect(() => parseShow('{깨짐')).toThrow()
  })
  const broken = (f: (s: any) => void) => { const s: any = starterShow(); f(s); return JSON.stringify(s) }
  it.each<[string, (s: any) => void]>([
    ['빈 칸이 든 목록', (s) => { s.fixture_types = [null] }],
    ['빈 조명', (s) => { s.fixtures.push(null) }],
    ['공간 없음', (s) => { s.venue = {} }],
    ['값 없는 씬', (s) => { delete s.scenes[0].values }],
    ['쓸 수 없는 조명 이름', (s) => { s.fixtures[0].id = 'toString' }],
    ['쓸 수 없는 채널 이름', (s) => { s.scenes[0].values['1-1'] = { valueOf: 1 } }]
  ])('켤 수 없는 쇼는 거절: %s', (_n, f) => { expect(() => parseShow(broken(f))).toThrow('빛길 쇼 파일이 아닙니다') })
  it('객체의 기본 이름을 키로 쓴 파일은 거절', () => {
    expect(() => parseShow(readFileSync(starter, 'utf-8').replace('"venue"', '"__proto__": {}, "venue"'))).toThrow('쓸 수 없는 이름')
  })
  it('뺄 수 있는 것은 빼고 연다(없는 씬, 이상한 숫자·효과)', () => {
    const s = parseShow(broken((s) => {
      s.cuelist = [{ scene: '없음', fade: 1 }, { scene: 'P1-01', fade: '<b>' }]
      s.default_scene = '없음'
      s.scenes[0].values['1-1'].dimmer = null
      s.scenes[1].effects = [{ type: 'wave' }]
    }))
    expect(s.cuelist).toEqual([{ scene: 'P1-01', fade: 0 }])
    expect(s.default_scene).toBeUndefined()
    expect('dimmer' in s.scenes[0].values['1-1']).toBe(false)
    expect(s.scenes[1].effects).toBeUndefined()
  })
  it('시작 쇼는 검사를 거쳐도 그대로다', () => { expect(openShow(readFileSync(starter, 'utf-8'))).toEqual(starterShow()) })
})

describe('백업 되돌리기', () => {
  it('목록은 최근 것 먼저, 되돌리면 그 쇼가 되고 지금 쇼는 백업으로 남는다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bitgil-'))
    const show = (name: string, n: number) => ({ ...starterShow(), name, scenes: starterShow().scenes.slice(0, n) })
    saveShowFile(dir, show('가', 1), new Date(2026, 10, 1, 9, 0, 0))
    saveShowFile(dir, show('나', 2), new Date(2026, 10, 2, 9, 0, 0))
    saveShowFile(dir, show('다', 3), new Date(2026, 10, 3, 9, 0, 0))
    writeFileSync(join(dir, BACKUP_DIR, 'show-20261101-000000000.bitgil.json'), '깨짐')
    const list = listBackups(dir)
    expect(list.map((b) => [b.when, b.scenes])).toEqual([['2026-11-03 09:00:00', 2], ['2026-11-02 09:00:00', 1], ['2026-11-01 00:00:00', -1]])
    expect(restoreBackup(dir, list[1].name, new Date(2026, 10, 4, 9, 0, 0)).name).toBe('가')
    expect(loadShowFile(dir, starter).name).toBe('가')
    expect(listBackups(dir)[0].scenes).toBe(3) // 되돌리기 직전 쇼(다)
    expect(() => restoreBackup(dir, '../show.bitgil.json')).toThrow()
    expect(() => restoreBackup(dir, list[2].name)).toThrow()
  })
})
