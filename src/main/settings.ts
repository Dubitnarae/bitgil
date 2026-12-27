import { app } from 'electron'
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { FaderMode } from '../core/engine/engine'
import type { QualitySetting } from './quality'
import type { DmxType } from './dmx/enttec'

export interface Settings {
  faderMode: FaderMode
  /** DMX 인터페이스 포트(예: COM5). 빈 값이면 자동 찾기 */
  dmxPort: string
  /** 인터페이스 종류: pro(Enttec Pro 호환, 기본) 또는 open(Open DMX·Lixada 등 FTDI) */
  dmxType: DmxType
  /** 프로그램을 켜자마자 실제 장비로 출력할지(기본: 출력 대기) */
  outputOnStart: boolean
  /** 이음길 시간표가 사람 없이 씬을 바꿔도 되는지(기본: 안 됨) */
  ieumAuto: boolean
  /** 편집 모드 PIN 해시('소금:해시'). 빈 값 = 아직 안 정함 */
  pinHash: string
  /** 편집 모드 PIN 사용(기본 켬). 끄면 노트북·폰 모두 PIN 없이 편집 모드가 열린다 */
  pinEnabled: boolean
  /** 폰 원격 켜기(기본 끔: 켜면 같은 Wi-Fi에서 접속 가능) */
  remoteOn: boolean
  /** 폰 원격 접속 코드(6자리). 빈 값이면 처음 켤 때 만든다 */
  remoteCode: string
  /** 업데이트 확인(기본 켬): 하루 한 번 새 버전을 확인해 묻는다 → 고르면 받아 두고 끌 때 설치 */
  autoUpdate: boolean
  /** 마지막으로 업데이트를 확인한 날('YYYY-MM-DD') */
  lastUpdateCheck: string
  /** 사용자가 [이 버전 건너뛰기]를 고른 버전(그보다 새 버전이 나오면 다시 알림) */
  skipVersion: string
  /** 화면 품질(기본 자동: 컴퓨터 사양으로 고름) */
  quality: QualitySetting
}

const DEFAULTS: Settings = { faderMode: 'live', dmxPort: '', dmxType: 'pro', outputOnStart: false, ieumAuto: false, pinHash: '', pinEnabled: true, remoteOn: false, remoteCode: '', autoUpdate: true, lastUpdateCheck: '', skipVersion: '', quality: 'auto' }
const dir = () => join(app.getPath('appData'), '빛길')
const file = () => join(dir(), 'settings.json')

const bak = () => file() + '.bak'

function read(path: string): Settings {
  const v = JSON.parse(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''))
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('설정 형식이 아님')
  return { ...DEFAULTS, ...v }
}

/** 깨진 설정은 직전 저장본(.bak)으로 켜고 tell 로 알린다. 파일이 아예 없으면 처음 켠 것(또는 PIN 을 잊어 지운 것)이라 기본값 */
export function loadSettings(tell: (text: string, err?: unknown) => void = () => {}): Settings {
  if (!existsSync(file())) return { ...DEFAULTS }
  try { return read(file()) } catch (err) {
    try { renameSync(file(), join(dir(), 'settings.깨짐.json')) } catch { /* 그대로 둠 */ }
    try {
      const s = read(bak())
      tell('설정 파일이 깨져 직전 저장본으로 켰습니다. 마지막에 바꾼 설정이 빠졌을 수 있습니다.', err)
      return s
    } catch {
      tell('설정 파일이 깨져 처음 설정으로 켰습니다. 편집 모드 → 설정에서 DMX 인터페이스 종류와 PIN 을 다시 정해 주세요.', err)
      return { ...DEFAULTS }
    }
  }
}

/** 임시 파일에 쓰고 디스크까지 내려간 뒤 바꿔치기(저장 중 정전에도 파일이 깨지지 않게). 읽히는 직전 파일은 .bak 으로 */
export function saveSettings(s: Settings) {
  mkdirSync(dir(), { recursive: true })
  const tmp = file() + '.tmp'
  const fd = openSync(tmp, 'w')
  try { writeSync(fd, JSON.stringify(s, null, 2)); fsyncSync(fd) } finally { closeSync(fd) }
  try { read(file()); copyFileSync(file(), bak()) } catch { /* 아직 없거나 깨진 파일은 남기지 않는다 */ }
  renameSync(tmp, file())
}
