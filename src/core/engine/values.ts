import type { FixtureType, Values } from './types'

export const clone = (v: Values): Values => JSON.parse(JSON.stringify(v))

/** 씬 병합: 씬에 있는 값만 덮어쓰고, 없는 조명·채널은 그대로 둔다(LTP). */
// shortcut: 씬을 한 번에 하나만 올리므로 HTP 겹침은 계산하지 않음, 여러 씬 동시 재생 기능을 만들 때 추가
export function merge(base: Values, over: Values): Values {
  const out = clone(base)
  for (const [id, attrs] of Object.entries(over)) out[id] = { ...out[id], ...attrs }
  return out
}

/** 16비트 채널 쌍(굵은 값 + 미세 값)은 하나로 합쳐 페이드해야 중간에 튀지 않는다. */
const FINE_PAIRS = ['dimmer', 'pan', 'tilt']

/** 한 조명의 값을 from → to 로 t(0~1)만큼 진행. fade:false 채널은 시작하자마자 바뀐다. */
export function lerpFixture(type: FixtureType, from: Record<string, number> = {}, to: Record<string, number> = {}, t: number) {
  const out: Record<string, number> = {}
  const fades = new Map(type.channels.map((c) => [c.attr, c.fade]))
  for (const attr of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const a = from[attr] ?? 0
    const b = to[attr] ?? a
    out[attr] = fades.get(attr) === false ? (t > 0 ? b : a) : Math.round(a + (b - a) * t)
  }
  for (const base of FINE_PAIRS) {
    const fine = base + '_fine'
    if (!fades.has(fine) || !(base in out)) continue
    const a = ((from[base] ?? 0) << 8) | (from[fine] ?? 0)
    const b = (((to[base] ?? from[base] ?? 0) << 8) | (to[fine] ?? from[fine] ?? 0))
    const v = Math.round(a + (b - a) * t)
    out[base] = v >> 8
    out[fine] = v & 255
  }
  return out
}

/** 고르는 채널: 중간값이 다른 뜻(스트로브·초기화·프로그램)이라 섞지 않고 한 번에 바꾼다. 쇼 파일의 fade 표시보다 우선 */
const SWITCH = new Set(['shutter', 'reset', 'macro', 'color_macro', 'auto', 'effect', 'dimmer_mode', 'id'])

/**
 * 완성된 두 조명 상태를 섞는다(씬 전환). 한쪽에만 값이 있을 때:
 * - 밝기는 없는 쪽을 0(꺼짐)으로
 * - 새 상태에 없는 색·방향은 지금 값 유지(어두워지는 동안 색이 변하거나 돌지 않게)
 * - 꺼져 있던 조명의 색·방향은 처음부터 새 값(켜지면서 돌거나 색이 변하지 않게)
 */
export function mixFixture(type: FixtureType, from: Record<string, number> = {}, to: Record<string, number> = {}, t: number) {
  const a = { ...from }, b = { ...to }
  for (const v of [a, b]) for (const base of FINE_PAIRS) if (base in v) v[base + '_fine'] ??= v[base] // value16 과 같은 규칙
  const lit = value16(from, 'dimmer') > 0
  for (const attr of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const dim = attr === 'dimmer' || attr === 'dimmer_fine'
    b[attr] ??= dim ? 0 : a[attr]
    a[attr] ??= dim || lit ? 0 : b[attr]
  }
  const out = lerpFixture(type, a, b, t)
  for (const attr of SWITCH) if (attr in out) out[attr] = b[attr]
  if ('shutter' in out) {
    // 열림은 바로, 닫힘은 페이드가 끝날 때(빛이 페이드 없이 뚝 꺼지지 않게). 새 상태에 셔터 값이 없으면 연다(스트로브가 남지 않게)
    const open = type.shutter_open_at_255 ? 255 : 0
    const next = to.shutter ?? open
    out.shutter = next === 255 - open ? a.shutter : next
  }
  for (const base of FINE_PAIRS) if (!type.channels.some((c) => c.attr === base + '_fine')) delete out[base + '_fine']
  return out
}

/** 16비트 값(0~65535). 미세 채널이 없으면 굵은 값만으로 계산. */
export const value16 = (v: Record<string, number> | undefined, base: string) =>
  (((v?.[base] ?? 0) << 8) | (v?.[base + '_fine'] ?? v?.[base] ?? 0))
