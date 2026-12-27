import { Engine } from '../../core/engine/engine'
import type { Fixture, Show, Vec3 } from '../../core/engine/types'
import { runCommand, type Command } from '../commands'
import { allowedInOperation } from '../editmode'

/** 원격 지원이 보낸 제안. lines 는 승인하는 사람이 볼 글이라, 보낸 쪽 설명을 믿지 않고 명령에서 직접 만든다 */
export interface Proposal { title: string; reason: string; lines: string[]; needsEdit: boolean; cmds: Command[] }

/** 제안할 수 있는 명령(Claude 가 /support 에서 읽는 설명). 여기 없는 명령은 거절한다 */
export const PROPOSABLE = [
  '{"t":"output","on":true|false} 출력 켜기/끄기',
  '{"t":"blackout","on":true|false}',
  '{"t":"master","value":0~1} 전체 밝기',
  '{"t":"default"} 기본 조명',
  '{"t":"sound","on":false} 소리 반응 끄기',
  '{"t":"effectRate","value":0~3} 효과 속도',
  '{"t":"selectScene","id":"씬"} 미리보기에만',
  '{"t":"set","ids":["1-1"],"attr":"dimmer","value":0~255} 미리보기에만',
  '{"t":"dmxType","type":"pro|open|udmx"} (편집 모드)',
  '{"t":"dmxPort","path":"COM5 또는 빈 값=자동"} (편집 모드)',
  '{"t":"dmxTest","secs":10~600} 연결 시험, 그동안 출력이 켜짐 (편집 모드)',
  '{"t":"find","id":"1-1"|null} 이 조명만 켜기/끝 (편집 모드)',
  '{"t":"chTest","ch":1~512|null,"value":0~255} 이 채널만 내보내기/끝 (편집 모드)',
  '{"t":"editFixture","id":"1-1","edit":{"address","position","direction","verified","aim" 중 바꿀 것}} (편집 모드)',
  '{"t":"swapFixtures","a":"1-1","b":"1-2"} 자리 바꾸기 (편집 모드)',
  '{"t":"editFixtureType","id":"종류","edit":{"beam_deg","pan_deg","tilt_deg","zoom_wide_at_0","pan_invert","tilt_invert" 중 바꿀 것}} (편집 모드)',
  '{"t":"defaultScene","id":"씬"} 기본 조명 씬 정하기 (편집 모드)'
]

const DMX = { pro: 'Enttec Pro 호환', open: 'Open DMX', udmx: 'uDMX' }
const FIELD: Record<string, string> = {
  address: 'DMX 주소', position: '위치', direction: '설치 방향', verified: '확인됨 표시', aim: '조준점',
  beam_deg: '빛 각도', pan_deg: '팬 범위', tilt_deg: '틸트 범위', zoom_wide_at_0: '줌 0 = 넓게', pan_invert: '팬 반대로', tilt_invert: '틸트 반대로'
}
const FIXTURE_EDIT = ['address', 'position', 'direction', 'verified', 'aim']
const TYPE_EDIT = ['beam_deg', 'pan_deg', 'tilt_deg', 'zoom_wide_at_0', 'pan_invert', 'tilt_invert']
const DIRECTION: Record<Fixture['direction'], string> = { down: '아래로', up: '위로', aimed: '한 곳을 겨눔', pan_tilt: '무빙' }

function bad(what: string): never { throw new Error(`제안할 수 없습니다: ${what}`) }
const bool = (v: unknown) => (typeof v === 'boolean' ? v : bad(`켜기/끄기 값이 이상함 ${v}`))
const num = (v: unknown, lo: number, hi: number) =>
  typeof v === 'number' && v >= lo && v <= hi ? v : bad(`값은 ${lo}~${hi} 사이여야 함: ${v}`)

const shown = (key: string, v: unknown): string => {
  if (v === undefined || v === null || v === false) return '없음'
  if (v === true) return '켬'
  if (key === 'direction') return DIRECTION[v as Fixture['direction']] ?? String(v)
  if (Array.isArray(v)) return v.join('~') + '도'
  if (typeof v === 'object') { const p = v as Vec3; return `(${p.x}, ${p.y}, ${p.z})` }
  return String(v)
}

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
const isPoint = (v: unknown) => !!v && typeof v === 'object' && ['x', 'y', 'z'].every((k) => isNum((v as Record<string, unknown>)[k]))
/** 값의 종류. 틀린 종류를 받으면 승인하는 사람이 보는 글과 실제로 저장되는 값이 달라질 수 있다 */
const KIND: Record<string, (v: unknown) => boolean> = {
  address: isNum, pan_deg: isNum, tilt_deg: isNum,
  position: isPoint, aim: (v) => v === null || isPoint(v),
  direction: (v) => typeof v === 'string' && Object.hasOwn(DIRECTION, v),
  beam_deg: (v) => Array.isArray(v) && v.length === 2 && v.every(isNum)
}

/** 고칠 항목을 '전 → 후' 글로. 허락한 항목이 아니면 거절 */
function edits(old: object, edit: unknown, allowed: string[]) {
  const list = Object.entries(edit && typeof edit === 'object' ? edit : {})
  if (!list.length) bad('고칠 항목이 없음')
  return list.map(([k, v]) => {
    if (!allowed.includes(k)) bad(`고칠 수 없는 항목 ${k}`)
    if (KIND[k] ? !KIND[k](v) : typeof v !== 'boolean') bad(`${FIELD[k]} 값이 이상함`)
    return `${FIELD[k]} ${shown(k, (old as Record<string, unknown>)[k])} → ${shown(k, v)}`
  }).join(', ')
}

function describe(show: Show, c: Command): string {
  const scene = (id: unknown) => { const s = show.scenes.find((x) => x.id === id) ?? bad(`없는 씬 ${id}`); return `'${s.name}'(${s.id})` }
  const fixture = (id: unknown) => show.fixtures.find((x) => x.id === id) ?? bad(`없는 조명 ${id}`)
  switch (c?.t) {
    case 'output': return bool(c.on) ? '출력 켜기 — 실제 조명으로 나갑니다' : '출력 끄기(대기) — 조명 신호가 멈춥니다'
    case 'blackout': return bool(c.on) ? '블랙아웃 — 조명이 모두 꺼집니다' : '블랙아웃 해제'
    case 'master': return `전체 밝기를 ${Math.round(num(c.value, 0, 1) * 100)}%로`
    case 'default': return '기본 조명 켜기'
    case 'sound': return bool(c.on) ? bad('소리 반응은 끄기만 됨') : '소리 반응 끄기'
    case 'effectRate': return `효과 전체 속도를 ${num(c.value, 0, 3)}배로`
    case 'selectScene': return `미리보기에 씬 ${scene(c.id)} 올리기 — 실제 조명은 그대로`
    case 'set': {
      if (!Array.isArray(c.ids) || !c.ids.length) bad('조명을 안 고름')
      if (new Set(c.ids).size !== c.ids.length) bad('같은 조명이 두 번 있음')
      for (const id of c.ids) {
        const type = show.fixture_types.find((t) => t.id === fixture(id).type)
        if (!type?.channels.some((ch) => ch.attr === c.attr)) bad(`조명 ${id}에 없는 항목 ${c.attr}`)
      }
      return `미리보기에서 조명 ${c.ids.join(', ')}의 ${c.attr} 값을 ${num(c.value, 0, 255)}(으)로 — 실제 조명은 그대로`
    }
    case 'dmxType': return `DMX 인터페이스 종류를 ${typeof c.type === 'string' && Object.hasOwn(DMX, c.type) ? DMX[c.type] : bad(`종류 ${c.type}`)}(으)로`
    case 'dmxPort': return typeof c.path === 'string' && /^(COM\d{1,3})?$/.test(c.path) ? `DMX 포트를 ${c.path || '자동 찾기'}(으)로` : bad(`포트 ${c.path}`)
    case 'dmxTest': return `연결 시험 ${num(c.secs, 10, 600)}초 — 그동안 출력이 켜집니다`
    case 'find': return c.id === null ? '조명 찾기 끝' : `조명 찾기: ${fixture(c.id).id}만 켜고 나머지는 끕니다`
    case 'chTest': return c.ch === null ? '채널 시험 끝' : `채널 시험: ${num(c.ch, 1, 512)}번 채널만 ${num(c.value ?? 255, 0, 255)}(으)로 내보내고 나머지는 끕니다`
    case 'editFixture': return `조명 ${c.id}: ${edits(fixture(c.id), c.edit, FIXTURE_EDIT)}`
    case 'swapFixtures': { // 지금 자리를 같이 적어야 그사이 바뀐 것을 알아챈다(두 번 바꾸면 제자리)
      const at = (id: unknown) => { const f = fixture(id); return `${f.id} ${shown('position', f.position)}` }
      return `조명 ${at(c.a)}와(과) ${at(c.b)}의 자리 바꾸기`
    }
    case 'editFixtureType': {
      const type = show.fixture_types.find((t) => t.id === c.id) ?? bad(`없는 조명 종류 ${c.id}`)
      return `조명 종류 '${type.label}': ${edits(type, c.edit, TYPE_EDIT)}`
    }
    case 'defaultScene': return `기본 조명을 씬 ${scene(c.id)}(으)로`
    default: return bad(`모르는 명령 ${(c as { t?: unknown } | null)?.t}`)
  }
}

/** 제안을 검사하고 승인 화면에 보일 글을 만든다. 쇼 사본에 차례로 해 보므로 틀린 값은 여기서 걸리고 실제 쇼는 안 바뀐다 */
export function makeProposal(show: Show, input: { title?: unknown; reason?: unknown; commands?: unknown } | undefined): Proposal {
  const text = (v: unknown, what: string, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : bad(`${what} 없음`))
  const title = text(input?.title, '제목(title)', 100)
  const reason = text(input?.reason, '이유(reason)', 500)
  const cmds = input?.commands
  if (!Array.isArray(cmds) || !cmds.length || cmds.length > 10) return bad('명령(commands)은 1~10개')
  const trial = new Engine(structuredClone(show))
  const lines = cmds.map((c: Command) => {
    const line = describe(trial.show, c)
    runCommand(trial, c, 0)
    return line
  })
  return { title, reason, lines, needsEdit: cmds.some((c: Command) => !allowedInOperation(c, show)), cmds }
}
