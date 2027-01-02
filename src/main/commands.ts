import type { Engine, FaderMode } from '../core/engine/engine'
import type { CueStep, Effect, NamedColor, Venue } from '../core/engine/types'
import { cleanColors } from '../core/engine/color'
import { editFixture, editFixtureType, editVenue, swapFixtures, type FixtureEdit, type TypeEdit } from '../core/engine/patch'

/** 화면 → 메인으로 보내는 명령 */
export type Command =
  | { t: 'set'; ids: string[]; attr: string; value: number }
  | { t: 'selectScene'; id: string }
  | { t: 'clearManual'; ids?: string[]; attrs?: string[] }
  | { t: 'apply'; fade: number }
  | { t: 'cancel' }
  | { t: 'blackout'; on: boolean }
  | { t: 'master'; value: number }
  | { t: 'sound'; on: boolean; why?: string } // why = 마이크를 못 열어 저절로 껐을 때의 오류(기록용). 소리 반응 켜기/끄기(운영 모드에서도 가능)
  | { t: 'soundLevel'; factor: number; mic?: { rms: number; sens: number; floor: number; name: string } } // 화면이 마이크로 잰 밝기 배율(0~1), 초당 25번. mic 은 상세 기록에만
  | { t: 'effectRate'; value: number } // 효과 전체 속도 배율(0~3, 운영 모드에서도 가능)
  | { t: 'default' }
  | { t: 'defaultScene'; id: string } // 기본 조명으로 켤 씬 정하기(편집 모드)
  | { t: 'fader'; id: string; value: number }
  | { t: 'fadersDown' }
  | { t: 'faderMode'; mode: FaderMode }
  | { t: 'saveScene'; name: string; id?: string; temp?: boolean; thumb?: string } // thumb = 3D 미리보기 그림
  | { t: 'renameScene'; id: string; name: string }
  | { t: 'deleteScene'; id: string }
  | { t: 'setEffects'; id: string; effects: Effect[] } // 씬 효과 저장(편집 모드)
  | { t: 'effectDraft'; id: string | null; effects?: Effect[] } // 효과 편집 중 미리보기(null = 끝, 편집 모드)
  | { t: 'cue'; index: number }
  | { t: 'setCuelist'; list: CueStep[] }
  | { t: 'useCuelist'; index: number } // 다른 순서 목록 쓰기(other_cuelists 번호, 운영 모드에서도 가능)
  | { t: 'editCuelists'; op: 'new' | 'rename' | 'delete'; name?: string } // 순서 목록 만들기·이름·지우기(편집 모드)
  | { t: 'setColors'; list: NamedColor[] } // 색 팔레트의 내 색(운영 모드에서도 가능)
  | { t: 'nextCue' }
  | { t: 'prevCue' }
  | { t: 'autoCue'; on: boolean } // 순서 목록 자동 진행 시작(다음 줄부터 실제 조명)·멈춤
  | { t: 'find'; id: string | null }
  | { t: 'findSet'; attr: string; value: number | null } // 기능 점검: 찾는 조명 채널 값 바꾸기(null = Locate 로)
  | { t: 'chTest'; ch: number | null; value?: number }
  | { t: 'editFixture'; id: string; edit: FixtureEdit }
  | { t: 'swapFixtures'; a: string; b: string }
  | { t: 'editVenue'; venue: Venue }
  | { t: 'editFixtureType'; id: string; edit: TypeEdit }
  // 아래는 엔진이 아니라 출력·설정 명령(메인 index.ts 에서 처리)
  | { t: 'output'; on: boolean }
  | { t: 'dmxPort'; path: string }
  | { t: 'dmxType'; type: import('./dmx/enttec').DmxType }
  | { t: 'dmxTest'; secs: number } // 연결 시험(편집 모드). secs 0 = 지금 멈추고 결과 보기
  | { t: 'outputOnStart'; on: boolean }
  | { t: 'ieumAuto'; on: boolean } // 이음길 시간표가 씬을 저절로 바꾸게 할지(편집 모드)
  | { t: 'record'; on: boolean } // 상세 기록(로그 수집) 켜고 끄기. 이음길·소리지기와 함께 바뀐다(편집 모드)
  | { t: 'ui'; ui: unknown } // 노트북 화면이 지금 보이는 것을 알림. 상세 기록에만 쓰고 조명은 안 바뀐다
  | { t: 'autoUpdate'; on: boolean }
  | { t: 'pinEnabled'; on: boolean } // 편집 모드 PIN 사용(결과를 돌려줘야 해서 ipc 'edit:pinEnabled' 로 받는다)
  | { t: 'checkUpdate' } // 설정의 [지금 확인]
  | { t: 'resume'; on: boolean } // 갑자기 꺼졌던 뒤: 직전 조명 상태로 이어가기(true) / 처음 상태로(false). 운영 모드에서도 가능
  | { t: 'updateChoice'; choice: import('./updater').UpdateChoice } // 운영 모드에서도 가능
  | { t: 'remote'; on: boolean }
  | { t: 'remoteNewCode' } // 원격 접속 코드 새로 만들기(편집 모드)
  | { t: 'quality'; set: import('./quality').QualitySetting }

/** 쇼(씬 목록)를 바꾼 명령이면 'showChanged'를 돌려준다 → 메인이 파일에 저장 */
/** 조명 찾기·채널 시험이 켜져 있으면 씬이 바뀌어도 실제 조명은 안 바뀐다 */
function endTests(e: Engine, now: number) {
  e.setChTest(null)
  if (e.find) e.setFind(now, null)
}

export function runCommand(e: Engine, c: Command, now: number): 'showChanged' | void {
  switch (c.t) {
    case 'saveScene': e.saveScene(c.name, { id: c.id, temp: c.temp, thumb: c.thumb }); return 'showChanged'
    case 'renameScene': e.renameScene(c.id, c.name); return 'showChanged'
    case 'deleteScene': e.deleteScene(c.id); return 'showChanged'
    case 'setEffects': e.setEffects(c.id, c.effects); return 'showChanged'
    case 'effectDraft': return e.setEffectDraft(c.id ? { scene: c.id, effects: c.effects ?? [] } : null)
    case 'defaultScene':
      if (!e.show.scenes.some((s) => s.id === c.id)) throw new Error(`씬을 찾을 수 없음: ${c.id}`)
      e.show.default_scene = c.id
      return 'showChanged'
    case 'setCuelist': e.setCuelist(c.list); return 'showChanged'
    case 'useCuelist': e.useCuelist(c.index); return 'showChanged'
    case 'editCuelists':
      if (c.op === 'new') e.newCuelist(c.name ?? '')
      else if (c.op === 'rename') e.renameCuelist(c.name ?? '')
      else if (c.op === 'delete') e.deleteCuelist()
      return 'showChanged'
    case 'setColors': {
      const list = cleanColors(c.list)
      if (list.length) e.show.colors = list
      else delete e.show.colors // 다 지우면 쇼 파일에서도 뺀다
      return 'showChanged'
    }
    case 'editFixture': editFixture(e.show, c.id, c.edit); return 'showChanged'
    case 'swapFixtures': swapFixtures(e.show, c.a, c.b); return 'showChanged'
    case 'editVenue': editVenue(e.show, c.venue); return 'showChanged'
    case 'editFixtureType': editFixtureType(e.show, c.id, c.edit); return 'showChanged'
    case 'find': return e.setFind(now, c.id)
    case 'findSet': return e.setFindValue(c.attr, c.value)
    case 'chTest': return e.setChTest(c.ch === null ? null : { ch: c.ch, value: c.value ?? 255 })
    case 'cue': e.autoAt = null; return e.loadCue(c.index) // 손으로 고르면 자동 진행은 멈춤
    case 'nextCue': endTests(e, now); return e.goNextCue(now)
    case 'prevCue': endTests(e, now); return e.goPrevCue(now)
    case 'autoCue': return e.setAuto(now, c.on)
    case 'set': return e.setPreview(c.ids, c.attr, c.value)
    case 'selectScene': return e.selectScene(c.id)
    case 'clearManual': return e.clearManual(c.ids, c.attrs)
    case 'apply':
      // 다른 씬을 켜면 손으로 고른 것이므로 자동 진행은 멈춘다(밝기·색만 고친 것은 계속)
      if (e.show.scenes.some((s) => e.faders[s.id] > 0 !== e.previewFaders[s.id] > 0)) e.autoAt = null
      return e.apply(now, c.fade)
    case 'cancel': return e.cancel()
    case 'blackout': return e.setBlackout(now, !!c.on)
    case 'master': if (Number.isFinite(c.value)) e.master = Math.max(0, Math.min(1, c.value)); return
    case 'sound': return e.setSound(c.on)
    case 'soundLevel': return e.setSoundLevel(now, c.factor)
    case 'effectRate': return e.setEffectRate(now, c.value)
    case 'fader': return e.setFader(now, c.id, c.value)
    case 'fadersDown': for (const s of e.show.scenes) e.setFader(now, s.id, 0); return
    case 'faderMode': e.faderMode = c.mode === 'preview' ? 'preview' : 'live'; return
    case 'default': {
      endTests(e, now)
      // 기본 조명 = 쇼 파일 default_scene(설정에서 고름), 안 정했거나 지워졌으면 첫 씬
      const scene = e.show.scenes.find((s) => s.id === e.show.default_scene) ?? e.show.scenes[0]
      if (scene) e.goScene(now, scene.id)
      e.blackout = false
      e.autoAt = null // 잠시 뒤 다음 줄로 저절로 넘어가지 않게
      e.setSound(false) // 기본 조명 = 안전한 처음 상태(설교 중 소리 반응이 켜져 있던 사고도 이걸로 끝)
    }
  }
}
