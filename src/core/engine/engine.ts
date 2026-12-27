import type { CueStep, Effect, Show, Values } from './types'
import { clone, lerpFixture } from './values'
import { buildFrame } from './frame'
import { layerScenes, lerpLevels, type Levels } from './faders'
import { applyEffects, cleanEffects } from './effects'
import { cleanSnapshot, type Snapshot } from './snapshot'

export type FaderMode = 'live' | 'preview'

/**
 * 상태 엔진. LIVE(실제로 나가는 값)와 PREVIEW(편집 중인 값)를 따로 가진다.
 * 운영 모드 규칙: 모든 변경은 PREVIEW로, [적용]을 눌러야 LIVE로 페이드.
 * 예외: 블랙아웃·기본 조명·전체 밝기는 바로 LIVE. 씬 페이더는 설정(faderMode)에 따라.
 * 실제로 나가는 값 = LIVE 기본 값 위에 씬 페이더를 겹친 것(output).
 */
export class Engine {
  live: Values = {} // 페이드가 끝났을 때의 LIVE 목표값
  preview: Values = {}
  master = 1
  blackout = false
  faders: Levels = {} // LIVE 페이더 위치(페이드가 끝났을 때 목표)
  previewFaders: Levels = {}
  faderMode: FaderMode = 'live'
  cue = -1 // 순서 목록에서 마지막으로 미리보기에 올린 줄(-1 = 아직 시작 전)
  autoAt: number | null = null // 자동 진행 중이면 다음 줄로 넘어갈 시각(null = 꺼짐)
  find: string | null = null // 조명 찾기: 이 조명만 Locate 값으로 켜고 나머지는 끈다(바로 LIVE)
  findSet: Record<string, number> = {} // 기능 점검: 찾는 조명의 채널 값을 Locate 대신 이 값으로
  chTest: { ch: number; value: number } | null = null // 채널 시험: 이 DMX 채널 하나만 이 값으로 내보낸다(나머지 0)
  effectDraft: { scene: string; effects: Effect[] } | null = null // 효과 편집 중: 미리보기에만 이 효과로(저장 전, LIVE 는 그대로)
  soundOn = false // 소리 반응: 화면(노트북 마이크)이 보낸 배율을 전체 밝기에 곱한다
  private soundLevel = { factor: 1, at: 0 }
  effectRate = 1 // 효과 전체 속도 배율(0 = 멈춤). 효과 시계가 이 배율로 흐른다
  private effClock = { base: 0, at: 0 } // 효과 시각 = base + (now - at) × effectRate (배율 1 이면 now 그대로)
  private findReturn: { from: Values; start: number; ms: number } | null = null
  private fade: { from: Values; start: number; ms: number } | null = null
  private faderFade: { from: Levels; start: number; ms: number } | null = null
  private raised: Record<string, number> = {} // 페이더를 올린 순서(LTP: 나중에 올린 씬이 이김)
  private tick = 0
  private types

  constructor(public show: Show) {
    this.types = new Map(show.fixture_types.map((t) => [t.id, t]))
  }

  get fading() { return this.fade !== null || this.faderFade !== null || this.findReturn !== null }

  /** [적용]하지 않은 변경이 있는지 */
  get pending() {
    return JSON.stringify(this.preview) !== JSON.stringify(this.live) ||
      JSON.stringify(this.previewFaders) !== JSON.stringify(this.faders)
  }

  /** 지금 이 순간의 LIVE 값 (페이드 중이면 중간값) */
  current(now: number): Values {
    if (!this.fade) return this.live
    const t = this.fade.ms <= 0 ? 1 : (now - this.fade.start) / this.fade.ms
    if (t >= 1) { this.fade = null; return this.live }
    return this.lerpValues(this.fade.from, this.live, t)
  }

  private lerpValues(from: Values, to: Values, t: number): Values {
    const out: Values = {}
    for (const f of this.show.fixtures) {
      const type = this.types.get(f.type)
      if (type && (from[f.id] || to[f.id])) out[f.id] = lerpFixture(type, from[f.id], to[f.id], t)
    }
    return out
  }

  /** 지금 이 순간의 페이더 위치 */
  currentFaders(now: number): Levels {
    if (!this.faderFade) return this.faders
    const t = (now - this.faderFade.start) / this.faderFade.ms
    if (t >= 1) { this.faderFade = null; return this.faders }
    return lerpLevels(this.faderFade.from, this.faders, t)
  }

  /** 실제로 나가는 값 (LIVE + 씬 페이더). 조명 찾기 중이면 찾는 조명만, 끝난 직후 2초는 원래 상태로 페이드. */
  output(now: number): Values {
    if (this.find) return this.findValues()
    const levels = this.currentFaders(now)
    const out = applyEffects(this.show, layerScenes(this.show, this.current(now), levels, this.raised), levels, this.effectTime(now))
    const r = this.findReturn
    if (!r) return out
    const t = (now - r.start) / r.ms
    if (t >= 1) { this.findReturn = null; return out }
    // 원래 상태에 없는 값은 '유지'가 아니라 0(꺼짐)으로 내려가야 한다
    const to: Values = { ...out }
    for (const [id, v] of Object.entries(r.from)) to[id] = { ...Object.fromEntries(Object.keys(v).map((k) => [k, 0])), ...out[id] }
    return this.lerpValues(r.from, to, t)
  }

  /** 조명 찾기 시작·바꾸기(id) 또는 끝내기(null). 끝내면 들어가기 전 조명 상태로 2초 페이드. */
  setFind(now: number, id: string | null) {
    if (id && !this.show.fixtures.some((f) => f.id === id)) throw new Error(`조명을 찾을 수 없음: ${id}`)
    if (!id && this.find) this.findReturn = { from: this.findValues(), start: now, ms: 2000 }
    if (id !== this.find) this.findSet = {}
    this.find = id
  }

  /** 기능 점검: 찾는 조명의 채널 하나를 이 값으로(null = Locate 값으로 되돌림). 바로 LIVE. */
  setFindValue(attr: string, value: number | null) {
    const f = this.show.fixtures.find((x) => x.id === this.find)
    if (!f) throw new Error('조명 찾기 중에만 할 수 있습니다')
    if (!this.types.get(f.type)?.channels.some((c) => c.attr === attr)) throw new Error(`이 조명에 없는 채널: ${attr}`)
    if (value === null) delete this.findSet[attr]
    else this.findSet[attr] = Math.max(0, Math.min(255, Math.round(value)))
  }

  private findValues(): Values {
    const f = this.show.fixtures.find((x) => x.id === this.find)
    const type = f && this.types.get(f.type)
    if (!f || !type) return {}
    return { [f.id]: { ...Object.fromEntries(type.channels.filter((c) => c.locate !== undefined).map((c) => [c.attr, c.locate!])), ...this.findSet } }
  }

  /** 미리보기 화면에 보일 값 (PREVIEW + 미리보기 페이더 + 그 시각의 효과) */
  previewOutput(now: number): Values {
    const d = this.effectDraft
    const show = d ? { ...this.show, scenes: this.show.scenes.map((s) => (s.id === d.scene ? { ...s, effects: d.effects } : s)) } : this.show
    return applyEffects(show, this.previewBase(), this.previewFaders, this.effectTime(now))
  }

  /** 효과에 쓰는 시각. 배율을 바꿔도 그 순간 위상이 이어져서 효과가 튀지 않는다 */
  effectTime(now: number) { return this.effClock.base + (now - this.effClock.at) * this.effectRate }

  /** 효과 전체 속도 배율(0~3, 0 = 멈춤) */
  setEffectRate(now: number, rate: number) {
    if (!Number.isFinite(rate)) return
    this.effClock = { base: this.effectTime(now), at: now }
    this.effectRate = Math.max(0, Math.min(3, rate))
  }

  /** 지금 효과가 돌고 있나(LIVE 페이더·미리보기 페이더에 올라간 효과 씬, 또는 효과 편집 중) — 화면 갱신을 빠르게 할지 판단 */
  effectsRunning(now: number): boolean {
    if (this.effectDraft?.effects.length) return true
    const live = this.currentFaders(now)
    return this.show.scenes.some((s) => s.effects?.length && ((live[s.id] ?? 0) > 0 || (this.previewFaders[s.id] ?? 0) > 0))
  }

  /** 효과 편집 중 미리보기(null = 끝). 쇼 파일은 안 바뀐다. */
  setEffectDraft(d: { scene: string; effects: Effect[] } | null) {
    if (d) this.scene(d.scene)
    this.effectDraft = d && { scene: d.scene, effects: cleanEffects(this.show, d.effects) }
  }

  /** 씬 효과 저장(빈 목록이면 효과 없앰). 편집 미리보기도 끝낸다. */
  setEffects(sceneId: string, effects: Effect[]) {
    const s = this.scene(sceneId)
    const list = cleanEffects(this.show, effects)
    if (list.length) s.effects = list
    else delete s.effects
    this.effectDraft = null
  }

  /** 효과를 뺀 값(씬 저장용: 효과는 씬에 따로 남는다) */
  private previewBase(): Values { return layerScenes(this.show, this.preview, this.previewFaders, this.raised) }

  // 찾기 중에는 전체 밝기를 무시(0%여도 보여야 함). 블랙아웃은 그대로 우선.
  frame(now: number) {
    if (this.chTest) {
      const f = new Uint8Array(512)
      if (!this.blackout) f[this.chTest.ch - 1] = this.chTest.value
      return f
    }
    return buildFrame(this.show, this.output(now), this.find ? 1 : this.master * this.soundFactor(now), this.blackout)
  }

  /** 소리 반응 켜기/끄기. 끄면 바로 전체 밝기 그대로 */
  setSound(on: boolean) {
    this.soundOn = on
    this.soundLevel = { factor: 1, at: 0 }
  }

  /** 화면이 마이크 크기로 계산한 배율(0~1, 최소 밝기 포함). 꺼져 있으면 무시 */
  setSoundLevel(now: number, factor: number) {
    if (this.soundOn && Number.isFinite(factor)) this.soundLevel = { factor: Math.max(0, Math.min(1, factor)), at: now }
  }

  /** 전체 밝기에 곱할 소리 배율. 0.5초 넘게 소식이 없으면(창 멈춤·마이크 끊김) 1 — 조명이 어두워진 채로 남지 않게 */
  soundFactor(now: number): number {
    return this.soundOn && now - this.soundLevel.at <= 500 ? this.soundLevel.factor : 1
  }

  /** 채널 시험 시작·바꾸기 또는 끝내기(null). 끝내면 바로 원래 출력으로 돌아간다. */
  setChTest(t: { ch: number; value: number } | null) {
    if (t && !(Number.isInteger(t.ch) && t.ch >= 1 && t.ch <= 512)) throw new Error(`채널 번호는 1~512: ${t.ch}`)
    this.chTest = t && { ch: t.ch, value: Math.max(0, Math.min(255, Math.round(t.value))) }
  }

  /** 씬 페이더 움직이기. 바로 반영 모드면 LIVE와 미리보기를 같이, 아니면 미리보기만. */
  setFader(now: number, sceneId: string, level: number) {
    this.scene(sceneId)
    if (!Number.isFinite(level)) return
    const v = Math.max(0, Math.min(1, level))
    const target = this.faderMode === 'live' ? this.faders : this.previewFaders
    if (!(target[sceneId] > 0) && v > 0) this.raised[sceneId] = ++this.tick
    if (this.faderMode === 'live') {
      this.faders = { ...this.currentFaders(now), [sceneId]: v }
      this.faderFade = null
    }
    this.previewFaders = { ...this.previewFaders, [sceneId]: v }
  }

  /** 쇼에 있는 조명의 있는 채널만 받는다(원격에서 온 이상한 이름·값이 쌓이지 않게) */
  setPreview(ids: string[], attr: string, value: number) {
    if (!Number.isFinite(value)) return
    const v = Math.max(0, Math.min(255, Math.round(value)))
    for (const f of this.show.fixtures)
      if (ids.includes(f.id) && this.types.get(f.type)?.channels.some((c) => c.attr === attr)) this.preview[f.id] = { ...this.preview[f.id], [attr]: v }
  }

  /** 씬 버튼: 미리보기에서 그 씬 페이더만 100%, 나머지는 0. [적용]해야 나간다. */
  selectScene(sceneId: string) {
    this.scene(sceneId)
    if (!(this.previewFaders[sceneId] > 0)) this.raised[sceneId] = ++this.tick
    this.previewFaders = this.only(sceneId)
  }

  /** 손으로 조정한 값 지우기(미리보기). ids가 없으면 전부, attrs가 있으면 그 속성만. */
  clearManual(ids?: string[], attrs?: string[]) {
    if (!ids?.length) { this.preview = {}; return }
    this.preview = clone(this.preview)
    for (const id of ids) {
      if (!Object.hasOwn(this.preview, id)) continue
      if (!attrs) { delete this.preview[id]; continue }
      for (const a of attrs) delete this.preview[id][a]
      if (!Object.keys(this.preview[id]).length) delete this.preview[id]
    }
  }

  apply(now: number, seconds: number) {
    const fadeSeconds = Math.max(0, Math.min(60, Number(seconds) || 0))
    const from = this.currentFaders(now)
    const changed = JSON.stringify(from) !== JSON.stringify(this.previewFaders)
    this.faders = { ...this.previewFaders }
    this.faderFade = changed && fadeSeconds > 0 ? { from: { ...from }, start: now, ms: fadeSeconds * 1000 } : null
    this.fadeTo(now, this.preview, fadeSeconds)
  }

  cancel() {
    this.preview = clone(this.live)
    this.previewFaders = { ...this.faders }
  }

  /** 지금 나가는 상태(페이드 중이면 끝났을 때 값). 갑자기 꺼졌을 때 이어가기용으로 메인이 몇 초마다 파일에 남긴다 */
  snapshot(): Snapshot {
    return { live: clone(this.live), faders: { ...this.faders }, raised: { ...this.raised }, master: this.master, blackout: this.blackout, cue: this.cue }
  }

  /** 이어가기: 남겨 둔 상태를 바로 LIVE로(페이드 없음). 자동 진행은 이어가지 않는다(혼자 넘어가지 않게). 쓸 수 없는 파일이면 false */
  restore(raw: unknown): boolean {
    const s = cleanSnapshot(this.show, raw)
    if (!s) return false
    this.live = s.live
    this.preview = clone(s.live)
    this.faders = s.faders
    this.previewFaders = { ...s.faders }
    this.raised = s.raised
    this.tick = Math.max(0, ...Object.values(s.raised))
    this.master = s.master
    this.blackout = s.blackout
    this.cue = s.cue
    this.fade = this.faderFade = null
    this.autoAt = null
    return true
  }

  /**
   * 기본 조명: PREVIEW를 거치지 않고 바로 LIVE로. 그 씬 페이더만 100%, 손으로 조정한 값은 모두 지운다.
   */
  // shortcut: 손으로 조정한 값은 페이드 없이 바로 사라짐, 튀는 게 거슬리면 화면 출력값 기준 페이드로 바꿈
  goScene(now: number, sceneId: string) {
    const s = this.scene(sceneId)
    if (!(this.faders[sceneId] > 0)) this.raised[sceneId] = ++this.tick
    const from = this.currentFaders(now)
    this.faders = this.only(sceneId)
    this.previewFaders = { ...this.faders }
    this.faderFade = s.fade_seconds > 0 ? { from: { ...from }, start: now, ms: s.fade_seconds * 1000 } : null
    this.live = {}
    this.preview = {}
    this.fade = null
  }

  /** 이음길 [씬 바꾸기]: 고른 씬으로 바로 LIVE. 노트북에서 조정하고 [적용] 안 한 값은 내보내지 않고 미리보기에 남긴다 */
  cutTo(now: number, sceneId: string) {
    const pending: Values = {}
    for (const [id, v] of Object.entries(this.preview))
      for (const [attr, n] of Object.entries(v))
        if (this.live[id]?.[attr] !== n) pending[id] = { ...pending[id], [attr]: n }
    this.goScene(now, sceneId)
    this.preview = pending
    this.autoAt = null // 손으로 고르면 자동 진행은 멈춤
  }

  /** 이 씬만 켜져 있고(페이드 중이면 끝났을 때) 손으로 조정한 값과 자동 진행이 없는지 */
  isOnly(sceneId: string) {
    return this.autoAt === null && !Object.keys(this.live).length &&
      this.show.scenes.every((s) => (this.faders[s.id] ?? 0) === (s.id === sceneId ? 1 : 0))
  }

  /**
   * 지금 미리보기 화면에 보이는 값(PREVIEW + 미리보기 페이더)을 씬으로 저장한다.
   * id를 주면 그 씬을 덮어쓰고(이름은 그대로), 없으면 새 씬을 만든다. 저장한 씬 id를 돌려준다.
   */
  saveScene(name: string, opts: { id?: string; temp?: boolean; thumb?: unknown } = {}): string {
    const values = clone(this.previewBase())
    const thumb = cleanThumb(opts.thumb)
    if (opts.id) {
      const s = this.scene(opts.id)
      s.values = values
      // 값이 바뀌었으니 옛 그림은 버린다(실제 출력 화면에서 저장하면 그림 없음)
      if (thumb) s.thumb = thumb
      else delete s.thumb
      return opts.id
    }
    const prefix = opts.temp ? 'T-' : 'U-'
    const n = Math.max(0, ...this.show.scenes.filter((x) => x.id.startsWith(prefix)).map((x) => Number(x.id.slice(2)) || 0)) + 1
    const id = prefix + String(n).padStart(2, '0')
    this.show.scenes.push({ id, name: cleanName(name) || id, fade_seconds: 2, values, ...(opts.temp ? { temp: true } : {}), ...(thumb ? { thumb } : {}) })
    return id
  }

  /** 순서 목록 i번째 줄을 미리보기에 올린다(씬 버튼과 같음). [적용]해야 나간다. */
  loadCue(i: number) {
    const step = Number.isInteger(i) ? this.show.cuelist[i] : undefined
    if (!step) throw new Error(`순서 목록에 ${i + 1}번째 줄이 없음`)
    this.selectScene(step.scene)
    this.cue = i
  }

  /** 폰 [다음 씬]·[이전 씬]: 순서 목록 다음(이전) 줄을 올리고 그 줄 페이드로 바로 [적용]. 끝(처음)이면 아무것도 안 함. */
  goNextCue(now: number) { this.goCue(now, this.cue + 1) }
  goPrevCue(now: number) { this.goCue(now, this.cue - 1) }
  private goCue(now: number, i: number) {
    const step = this.show.cuelist[i]
    if (!step) return
    // 없는 씬이면 자동 진행만 멈춘다(출력 루프가 부르므로 오류를 던지면 조명이 멈춤)
    if (!this.show.scenes.some((s) => s.id === step.scene)) { this.autoAt = null; return }
    // 노트북에서 손으로 조정하고 [적용] 안 한 값은 내보내지 않고, 미리보기에 그대로 남겨 둔다
    const pending = this.preview
    this.preview = clone(this.live)
    this.loadCue(i)
    this.apply(now, step.fade)
    this.preview = pending
    // 자동 진행 중: 이 줄에 초가 있으면 그 뒤 다음 줄로, 없거나 마지막 줄이면 멈춤
    const auto = step.auto
    if (this.autoAt !== null) this.autoAt = auto && this.show.cuelist[i + 1] ? now + auto * 1000 : null
  }

  /** 자동 진행 시작(다음 줄부터 바로 실제 조명) / 멈춤 */
  setAuto(now: number, on: boolean) {
    this.autoAt = null
    if (!on || !this.show.cuelist[this.cue + 1]) return
    this.autoAt = now
    this.goNextCue(now)
  }

  /** 출력 루프가 부른다: 시간이 되면 다음 줄로. 블랙아웃을 켜면 자동 진행도 멈춘다(비상 때 혼자 바뀌지 않게) */
  tickAuto(now: number) {
    if (this.autoAt === null) return
    if (this.blackout) this.autoAt = null
    else if (now >= this.autoAt) this.goNextCue(now)
  }

  /** 순서 목록 통째로 바꾸기(추가·삭제·순서·페이드). 없는 씬은 뺀다. */
  setCuelist(list: CueStep[]) {
    this.show.cuelist = cleanCuelist(this.show, list)
    this.cue = Math.min(this.cue, this.show.cuelist.length - 1)
  }

  /** 지금 쓰는 순서 목록 이름 */
  cuelistName() { return this.show.cuelist_name || '기본 순서' }

  /** 다른 순서 목록(other_cuelists[i])으로 바꾼다. 쓰던 목록은 다른 목록 칸으로. 처음부터, 자동 진행 멈춤 */
  useCuelist(i: number) {
    const others = this.show.other_cuelists ?? []
    const pick = others[i]
    if (!pick || !Array.isArray(pick.cuelist)) throw new Error(`순서 목록을 찾을 수 없음: ${i}`)
    others[i] = { name: this.cuelistName(), cuelist: this.show.cuelist }
    this.show.cuelist_name = pick.name
    this.cue = -1
    this.setCuelist(pick.cuelist)
    this.autoAt = null
  }

  /** 새 빈 순서 목록을 만들어 바로 쓴다(쓰던 목록은 다른 목록 칸으로) */
  newCuelist(name: string) {
    this.show.other_cuelists = [...(this.show.other_cuelists ?? []), { name: this.cuelistName(), cuelist: this.show.cuelist }]
    this.show.cuelist = []
    this.show.cuelist_name = cleanName(name) || '새 순서'
    this.cue = -1
    this.autoAt = null
  }

  renameCuelist(name: string) {
    if (cleanName(name)) this.show.cuelist_name = cleanName(name)
  }

  /** 지금 쓰는 순서 목록을 지우고 다른 목록 첫째를 쓴다(다른 목록이 없으면 빈 기본 순서) */
  deleteCuelist() {
    const next = this.show.other_cuelists?.shift()
    this.show.cuelist = next?.cuelist ?? []
    if (next) this.show.cuelist_name = next.name
    else delete this.show.cuelist_name
    if (!this.show.other_cuelists?.length) delete this.show.other_cuelists
    this.cue = -1
    this.autoAt = null
  }

  renameScene(id: string, name: string) {
    if (cleanName(name)) this.scene(id).name = cleanName(name)
  }

  deleteScene(id: string) {
    this.scene(id)
    this.show.scenes = this.show.scenes.filter((x) => x.id !== id)
    this.setCuelist(this.show.cuelist) // 지운 씬을 쓰던 순서 줄도 뺀다
    for (const o of this.show.other_cuelists ?? []) o.cuelist = o.cuelist.filter((c) => c.scene !== id)
    for (const m of [this.faders, this.previewFaders, this.raised]) delete m[id]
    if (this.show.default_scene === id) delete this.show.default_scene
    if (this.effectDraft?.scene === id) this.effectDraft = null
  }

  private only(sceneId: string): Levels {
    return Object.fromEntries(this.show.scenes.map((x) => [x.id, x.id === sceneId ? 1 : 0]))
  }

  private fadeTo(now: number, target: Values, seconds: number) {
    const from = this.current(now)
    this.live = clone(target)
    this.fade = seconds > 0 ? { from: clone(from), start: now, ms: seconds * 1000 } : null
  }

  private scene(id: string) {
    const s = this.show.scenes.find((x) => x.id === id)
    if (!s) throw new Error(`씬을 찾을 수 없음: ${id}`)
    return s
  }
}

/** 순서 목록 다듬기(화면·파일에서 옴): 없는 씬은 빼고 숫자는 범위 안으로 */
export const cleanCuelist = (show: Show, list: unknown): CueStep[] => (Array.isArray(list) ? list : [])
  .filter((c) => show.scenes.some((s) => s.id === c?.scene))
  .map((c) => {
    const auto = Math.max(0, Math.min(3600, Number(c.auto) || 0))
    return { scene: c.scene, fade: Math.max(0, Math.min(60, Number(c.fade) || 0)), ...(auto ? { auto } : {}) }
  })

/** 씬·순서 목록 이름: 화면·원격에서 오므로 글자만, 40자까지 */
const cleanName = (n: unknown) => (typeof n === 'string' ? n.trim().slice(0, 40) : '')

/** 씬 그림 검사: 화면·원격 전체 화면에서 오므로 JPEG data URL 이고 작은 것만 받는다 */
export function cleanThumb(t: unknown): string | undefined {
  return typeof t === 'string' && t.length <= 60000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(t) ? t : undefined
}
