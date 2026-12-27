import type { Show } from './types'
import { cleanCuelist, cleanThumb, Engine } from './engine'
import { cleanColors } from './color'
import { cleanEffects } from './effects'

const fail = (what: string): never => { throw new Error(`빛길 쇼 파일이 아닙니다 (${what})`) }
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** 목록이고 칸마다 { }인지 */
const list = (v: unknown, what: string): Record<string, any>[] => (Array.isArray(v) && v.every(isObj) ? v : fail(`${what} 목록이 이상함`))
const nums = (v: unknown, keys: string[], what: string) => { if (!isObj(v) || !keys.every((k) => isNum(v[k]))) fail(`${what} 값이 이상함`) }
/** id·채널 이름은 객체의 키로 쓰므로, 자바스크립트가 이미 쓰는 이름(toString 등)이면 안 된다 */
const key = (v: unknown, what: string) => { if (typeof v !== 'string' || !v || v in {}) fail(`${what} 이름이 이상함: ${v}`) }

/**
 * 파일에서 읽은 쇼를 검사하고 다듬는다. 없으면 프로그램이 멈추는 칸만 거절하고(예전 버전의 멀쩡한 쇼가 막히지 않게),
 * 없는 씬을 가리키는 순서 줄처럼 뺄 수 있는 것은 뺀다.
 */
export function cleanShow(s: any): Show {
  if (!isObj(s)) fail('내용 없음')
  for (const t of list(s.fixture_types, '조명 종류')) {
    key(t.id, '조명 종류')
    for (const c of list(t.channels, `조명 종류 ${t.id} 채널`)) { key(c.attr, '채널'); nums(c, ['offset'], `채널 ${c.attr}`) }
    if (!Array.isArray(t.beam_deg) || !isNum(t.beam_deg[0]) || !isNum(t.beam_deg[1])) fail(`조명 종류 ${t.id} 빛 각도가 이상함`)
  }
  for (const f of list(s.fixtures, '조명')) {
    key(f.id, '조명')
    nums(f, ['address'], `조명 ${f.id}`)
    nums(f.position, ['x', 'y', 'z'], `조명 ${f.id} 위치`)
    if (f.aim) nums(f.aim, ['x', 'y', 'z'], `조명 ${f.id} 조준점`)
  }
  const v = isObj(s.venue) ? s.venue : fail('공간 없음')
  nums(v.room, ['length_x', 'width_z', 'eave_height', 'ridge_height'], '방')
  nums(v.stage, ['z_from', 'z_to', 'height'], '무대')
  for (const t of list(v.seating_tiers, '좌석 단')) nums(t, ['z_from', 'z_to', 'height'], '좌석 단')
  for (const b of list(v.battens, '배튼')) nums(b, ['z', 'x_from', 'x_to', 'height'], '배튼')
  for (const p of list(v.props, '소품')) nums(p, ['x', 'z', 'w', 'd', 'h'], '소품')
  for (const t of list(v.text_panels, '글씨판')) nums(t, ['z_center', 'y_center'], '글씨판')
  s.groups = list(s.groups ?? [], '그룹').filter((g) => Array.isArray(g.members))
  for (const c of list(s.scenes, '씬')) {
    key(c.id, '씬')
    if (!isObj(c.values)) fail(`씬 ${c.id} 값 없음`)
    if (typeof c.name !== 'string') c.name = c.id
    c.fade_seconds = isNum(c.fade_seconds) ? Math.max(0, Math.min(60, c.fade_seconds)) : 2
    for (const [id, attrs] of Object.entries<any>(c.values)) {
      key(id, '조명')
      if (!isObj(attrs)) fail(`씬 ${c.id} 의 조명 ${id} 값이 이상함`)
      for (const [a, n] of Object.entries(attrs)) {
        key(a, '채널')
        if (isNum(n)) attrs[a] = Math.max(0, Math.min(255, Math.round(n)))
        else delete attrs[a]
      }
    }
    if (c.effects !== undefined) c.effects = cleanEffects(s as Show, c.effects)
    if (!c.effects?.length) delete c.effects
    if (c.thumb !== undefined && !cleanThumb(c.thumb)) delete c.thumb
  }
  const show = s as Show
  show.cuelist = cleanCuelist(show, list(s.cuelist, '순서'))
  if (s.other_cuelists) show.other_cuelists = list(s.other_cuelists, '다른 순서').map((o) => ({ name: String(o.name ?? ''), cuelist: cleanCuelist(show, o.cuelist) }))
  if (!show.scenes.some((c) => c.id === show.default_scene)) delete show.default_scene
  if (s.colors !== undefined) show.colors = Array.isArray(s.colors) ? cleanColors(s.colors) : []
  return show
}

/** 켜기 전에 씬마다 한 번씩 계산해 본다(오류가 나는 쇼로 켜지지 않게) */
export function tryShow(show: Show): Show {
  const e = new Engine(show)
  for (const s of show.scenes) {
    e.goScene(0, s.id)
    e.frame(100_000)
    e.previewOutput(100_000)
  }
  return show
}
