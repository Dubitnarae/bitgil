// 이음길에 내주는 빛길의 상태와 동작. 출력 켜기·끄기, 편집 모드, 조명 찾기, 씬 저장, 설정은 내주지 않는다.
import type { Engine } from '../../core/engine/engine'
import { runCommand } from '../commands'
import { no, type IeumBy, type IeumResult, type IeumStatus } from './gate'

/** 출력을 막 켜서 장비를 찾는 동안에는 끊겼다고 알리지 않는다 */
const ALERT_AFTER_MS = 3000

export interface LightNow {
  engine: Engine
  out: { enabled: boolean; connected: boolean }
  editOpen: boolean
  saveFailed: boolean
  phoneFailed: boolean
  /** 설정: 이음길 시간표가 씬을 저절로 바꿔도 되는지 */
  autoScene: boolean
  /** 상세 기록 상태 */
  record: { on: boolean; error: string }
}

export function makeLight(get: () => LightNow, note: (text: string) => void) {
  const since = new Map<string, number>() // 문제가 시작된 때

  function alerts(s: LightNow, now: number): IeumStatus['alerts'] {
    const found = [
      s.out.enabled && !s.out.connected && { id: 'output', level: 'bad' as const, text: '조명 장비와 끊겨 조명이 바뀌지 않습니다. USB 선을 확인해 주세요.' },
      s.saveFailed && { id: 'show-file', level: 'warn' as const, text: '쇼 파일을 저장하지 못했습니다. 빛길 화면에서 이유를 확인해 주세요.' },
      s.phoneFailed && { id: 'phone', level: 'warn' as const, text: '폰 원격을 열지 못했습니다. 빛길 설정에서 이유를 확인해 주세요.' }
    ].filter((x) => !!x)
    for (const id of since.keys()) if (!found.some((f) => f.id === id)) since.delete(id)
    for (const f of found) if (!since.has(f.id)) since.set(f.id, now)
    return found.map((f) => ({ ...f, at: since.get(f.id)! })).filter((f) => now - f.at >= ALERT_AFTER_MS)
  }

  function sceneNow({ engine: e }: LightNow) {
    const [top] = Object.entries(e.faders).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
    const scene = e.show.scenes.find((s) => s.id === top?.[0])
    // 「」 안은 이음길의 원격 지원이 가린다(씬 이름에 사람 이름이 있을 수 있음)
    if (scene) return `「${scene.name}」`
    return Object.keys(e.live).length ? '손으로 조정한 조명' : '켜진 씬 없음'
  }

  function status(now = Date.now()): IeumStatus {
    const s = get()
    const { engine: e, out } = s
    const list = alerts(s, now)
    const master = `${Math.round(e.master * 100)}%`
    const testing = !!(e.find || e.chTest)
    const blocked = testing ? '빛길에서 조명을 찾거나 채널을 시험하는 중입니다.' : undefined
    const off = !out.enabled || !out.connected
    return {
      level: list.some((a) => a.level === 'bad') ? 'bad' : list.length || off || e.blackout || e.master === 0 || s.editOpen ? 'warn' : 'ok',
      headline: e.blackout ? '블랙아웃' : testing ? '조명 시험 중' : sceneNow(s),
      detail: [
        !out.enabled ? '출력 대기: 빛길에서 [출력 켜기]를 눌러야 나갑니다' : out.connected ? '출력 중' : '장비와 끊김',
        `전체 밝기 ${master}`,
        ...(s.editOpen ? ['편집 모드 열림'] : [])
      ].join(' · '),
      metrics: [
        { id: 'master', label: '전체 밝기', value: master, bar: e.master },
        { id: 'record', label: '로그 수집', value: !s.record.on ? '꺼짐' : s.record.error ? '쓰지 못함' : '기록 중' }
      ],
      alerts: list,
      actions: [
        {
          id: 'scene', label: '씬 바꾸기', auto: s.autoScene, blocked,
          confirm: '고른 씬으로 실제 조명이 바로 바뀝니다. 진행할까요?',
          params: [{ id: 'scene', label: '씬', type: 'choice', options: e.show.scenes.map((x) => ({ value: x.id, label: x.name })) }]
        },
        { id: 'default', label: '기본 조명', auto: false, blocked },
        { id: 'blackout.on', label: '블랙아웃', auto: false, done: e.blackout, confirm: '예배당 조명이 모두 꺼집니다. 진행할까요?' },
        { id: 'blackout.off', label: '블랙아웃 풀기', auto: false, done: !e.blackout, confirm: '꺼 둔 조명이 다시 켜집니다. 진행할까요?' }
      ]
    }
  }

  /** 되기는 했지만 예배당에서 보이지 않는 이유. 됐다고만 답하면 조명이 바뀐 줄 안다 */
  function unseen({ engine: e, out }: LightNow) {
    if (!out.enabled) return ' 빛길이 출력 대기라 실제 조명은 그대로입니다.'
    if (!out.connected) return ' 조명 장비와 끊겨 실제 조명은 그대로입니다.'
    if (e.blackout) return ' 블랙아웃이 켜져 있어 아직 어둡습니다.'
    return e.master === 0 ? ' 전체 밝기가 0%라 아직 어둡습니다.' : ''
  }

  function run(action: string, params: Record<string, unknown>, by: IeumBy, now = Date.now()): IeumResult {
    const s = get()
    const e = s.engine
    const done = (text: string, already = false): IeumResult => {
      if (!already) note(`이음길 · ${by.name}: ${text}`)
      // 블랙아웃을 켠 답에 '아직 어둡습니다'를 붙이지 않는다
      return { ok: true, text: text + (action === 'blackout.on' && s.out.enabled && s.out.connected ? '' : unseen(s)), ...(already && { already }) }
    }
    if (action === 'scene') {
      const scene = e.show.scenes.find((x) => x.id === params.scene)
      if (!scene) return no('빛길에 없는 씬입니다. 다시 골라 주세요.')
      // 비상 때나 노트북에서 고치는 중에는 사람 없이 바꾸지 않는다
      if (by.how === 'auto' && e.blackout) return no('블랙아웃 중이라 자동으로 바꾸지 않았습니다.')
      if (by.how === 'auto' && s.editOpen) return no('빛길 편집 모드가 열려 있어 자동으로 바꾸지 않았습니다.')
      if (e.isOnly(scene.id)) return done(`이미 「${scene.name}」 씬입니다.`, true)
      e.cutTo(now, scene.id)
      return done(`「${scene.name}」 씬으로 바꿨습니다.`)
    }
    if (action === 'default') {
      if (!e.show.scenes.length) return no('기본 조명으로 켤 씬이 없습니다.')
      runCommand(e, { t: 'default' }, now)
      return done('기본 조명을 켰습니다.')
    }
    const on = action === 'blackout.on'
    if (!on && action !== 'blackout.off') return no('모르는 동작입니다.')
    if (e.blackout === on) return done(on ? '이미 블랙아웃입니다.' : '블랙아웃이 아닙니다.', true)
    if (on) e.setBlackout(now, true)
    else e.blackout = false
    return done(on ? '블랙아웃을 켰습니다.' : '블랙아웃을 풀었습니다.')
  }

  return { status, run }
}
