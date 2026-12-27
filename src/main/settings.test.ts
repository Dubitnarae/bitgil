import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { loadSettings, saveSettings } from './settings'

let home = ''
vi.mock('electron', () => ({ app: { getPath: () => home } }))
const file = () => join(home, '빛길', 'settings.json')
const notes: string[] = []
const load = () => loadSettings((text) => notes.push(text))
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'bitgil-')); mkdirSync(join(home, '빛길')); notes.length = 0 })

it('깨진 설정은 직전 저장본으로 켜고 알린다. 깨진 파일이 저장본을 덮지 않는다', () => {
  saveSettings({ ...load(), dmxType: 'udmx' })
  saveSettings({ ...load(), dmxType: 'udmx', dmxPort: 'COM5' })
  expect([load().dmxPort, notes]).toEqual(['COM5', []])
  writeFileSync(file(), Buffer.alloc(300)) // 정전 뒤 0으로 찬 파일
  const s = load()
  expect([s.dmxType, notes.length]).toEqual(['udmx', 1])
  expect(readdirSync(join(home, '빛길'))).toContain('settings.깨짐.json')
  saveSettings(s)
  writeFileSync(file(), '{반만')
  saveSettings(s)
  expect(JSON.parse(readFileSync(file() + '.bak', 'utf-8')).dmxType).toBe('udmx')
})
it('저장본도 없으면 기본값으로 켜고 알린다. 파일을 지운 것은 처음 상태로 본다', () => {
  writeFileSync(file(), '')
  expect([load().dmxType, notes.length]).toEqual(['pro', 1])
  expect([load().dmxType, notes.length]).toEqual(['pro', 1])
})
