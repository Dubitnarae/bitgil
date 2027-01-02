import type { Values } from '../../core/engine/types'
import type { Command } from '../../main/commands'
import type { FaderMode } from '../../core/engine/engine'

export interface State {
  live: Values
  preview: Values
  previewOut: Values
  faders: Record<string, number>
  previewFaders: Record<string, number>
  faderMode: FaderMode
  pending: boolean
  cue: number // 순서 목록에서 마지막으로 미리보기에 올린 줄(-1 = 시작 전)
  autoAt: number | null // 자동 진행: 다음 줄로 넘어갈 시각(null = 꺼짐)
  find: string | null // 조명 찾기 중인 조명(null = 찾기 아님)
  chTest: { ch: number; value: number } | null // 채널 시험 중인 채널(null = 아님)
  master: number
  sound: number | null // 소리 반응 켜짐이면 지금 전체 밝기에 곱하는 배율(0~1), 꺼짐 = null
  effectRate: number // 효과 전체 속도 배율(1 = 저장한 속도 그대로, 0 = 멈춤)
  blackout: boolean
  resume: { at: number } | null // 갑자기 꺼졌던 뒤 이어갈 기록(at = 마지막 기록 시각)
  fading: boolean
  output: {
    enabled: boolean // 출력 켜짐(false = 출력 대기)
    connected: boolean
    port: string // 지금 연결된 포트
    error: string
    preferred: string // 설정한 포트, 빈 값 = 자동
    type: import('../../main/dmx/enttec').DmxType
    onStart: boolean
    test: { endsAt: number; offAfter: boolean; result: string } // 연결 시험: endsAt 0 = 안 하는 중, offAfter = 끝나면 출력이 꺼짐, result = 마지막 결과
  }
  frame: number[]
  ieumAuto: boolean // 설정: 이음길 시간표가 씬을 저절로 바꿔도 됨
  saveError: string
  startNote: string // 쇼·설정 파일을 못 읽어 다른 것으로 켰을 때의 설명(빈 값 = 정상)
  version: string
  update: {
    text: string // 상단에 보일 상태(빈 값 = 알릴 것 없음)
    notice: { version: string; notes: string } | null // 켤 때 찾은 새 버전
    on: boolean // 설정: 자동 업데이트
    lastCheck: string // 마지막 확인 날
  }
  quality: { set: import('../../main/quality').QualitySetting; used: import('../../main/quality').Quality; cores: number; memGB: number }
  record: { on: boolean; error: string } // 상세 기록(로그 수집)
  editMode: boolean // false = 운영 모드
  pinSet: boolean
  pinEnabled: boolean // false = PIN 없이 편집 모드가 열림
  phone: { text: string; at: number } // 폰에서 마지막으로 누른 것(at = 시각, 0 = 아직 없음)
  support: import('../../main/support/support').SupportState | null // 원격 지원 중이 아니면 null
  closing: boolean // 출력 중에 창을 닫으려 해서 묻는 중
  remote: { on: boolean; code: string; urls: string[]; error: string; clients: number }
}

declare global {
  interface Window {
    bitgil: {
      getShow(): Promise<import('../../core/engine/types').Show>
      getState(): Promise<State>
      listPorts(): Promise<{ path: string; manufacturer?: string }[]>
      udmxDriverState(): Promise<import('../../main/dmx/udmx').DriverState>
      udmxInstallDriver(): Promise<string> // 빈 문자열 = Zadig 를 열었다 닫음
      send(cmd: Command): void
      unlock(pin: string): Promise<boolean>
      setPin(pin: string, current?: string): Promise<boolean>
      pinEnabled(on: boolean, pin?: string): Promise<boolean> // 끌 때는 현재 PIN 필요
      lock(): Promise<void>
      xhdImport(): Promise<string>
      xhdExport(): Promise<string>
      showExport(): Promise<string>
      showImport(): Promise<string>
      backupList(): Promise<{ name: string; when: string; scenes: number }[]> // scenes -1 = 깨진 백업
      backupRestore(name: string): Promise<string> // 성공하면 빛길이 다시 켜짐
      startSupport(problem: string, names: boolean): Promise<string> // 빈 문자열 = 됨, 아니면 오류 문구(아래도 같음)
      stopSupport(): Promise<unknown>
      supportUrl(): Promise<string> // 열쇠가 든 링크(빛길 노트북에서만)
      supportSay(text: string): Promise<string>
      supportAnswer(id: number, yes: boolean): Promise<string>
      supportSave(names: boolean): Promise<string> // 진단 파일로 저장
      closeAnswer(yes: boolean): Promise<unknown> // 출력 중에 창을 닫을지(빛길 노트북에서만)
      remote?: boolean // 폰 원격·이음길 창에서 연 화면
      supportView?: boolean // 원격 지원으로 들어온 개발자 브라우저(보기 전용)
      onState(cb: (s: State) => void): () => void
      onShow(cb: (s: import('../../core/engine/types').Show) => void): () => void
    }
  }
}

export const send = (c: Command) => window.bitgil.send(c)
