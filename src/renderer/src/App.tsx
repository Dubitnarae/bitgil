import { useEffect, useState } from 'react'
import type { Show } from '../../core/engine/types'
import { send, type State } from './api'
import { Stage3D, snapshot3D } from './3d/Stage3D'
import { TopBar } from './panels/TopBar'
import { FixturePanel } from './panels/FixturePanel'
import { ScenePanel } from './panels/ScenePanel'
import { CuePanel } from './panels/CuePanel'
import { ChannelMonitor } from './panels/ChannelMonitor'
import { FaderPanel } from './panels/FaderPanel'
import { SettingsPanel } from './panels/SettingsPanel'
import { PinDialog } from './panels/PinDialog'
import { ReadyCheck } from './panels/ReadyCheck'
import { UpdateNotice } from './panels/UpdateNotice'
import { ResumeNotice } from './panels/ResumeNotice'
import { SupportBar, SupportPanel } from './panels/SupportPanel'
import { Guide } from './panels/Guide'
import { ChannelTest, FindPanel } from './panels/FindPanel'
import { VenuePanel, type Mark } from './panels/VenuePanel'
import { aimAt, withDrafts, type Aim } from './aim'
import { Safe, useEmergencyKeys } from './Safe'
import { AskBox, Question } from './Ask'

/** 폰에서 버튼을 누르면 5초 동안 화면 위쪽 가운데에 알림 */
function PhoneNote({ note }: { note: State['phone'] }) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!note.at || Date.now() - note.at > 5000) return
    setOn(true)
    const t = setTimeout(() => setOn(false), 5000)
    return () => clearTimeout(t)
  }, [note.at])
  return on ? <div className="phone-note">📱 폰에서 누름: <b>{note.text}</b></div> : null
}

export default function App() {
  const [show, setShow] = useState<Show | null>(null)
  const [st, setSt] = useState<State | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [multi, setMulti] = useState(false) // 터치용: 켜면 누르는 조명이 더해짐(Shift·Ctrl+클릭과 같음)
  const [view, setView] = useState<'live' | 'preview'>('preview')
  const [fade, setFade] = useState(2)
  const [monitor, setMonitor] = useState(false)
  const [settings, setSettings] = useState(false)
  const [ready, setReady] = useState(false)
  const [noteRead, setNoteRead] = useState(false)
  const [guide, setGuide] = useState(() => !localStorage.getItem('bitgil-guide-seen')) // 처음 켰을 때만 저절로
  const [support, setSupport] = useState(!!window.bitgil.supportView)
  const [pin, setPin] = useState<'unlock' | 'set' | 'change' | 'off' | null>(null)
  const [aim, setAim] = useState<Aim | null>(null) // null = 빛 위치 찍기 꺼짐
  const [venuePick, setVenuePick] = useState<{ key: string; at: number } | null>(null) // 3D에서 누른 공간 물체
  const [venueDraft, setVenueDraft] = useState<{ venue: Show['venue']; mark: Mark | null } | null>(null) // 공간 수정 열려 있을 때

  useEffect(() => {
    window.bitgil.getShow().then(setShow)
    const off = window.bitgil.onState(setSt)
    const offShow = window.bitgil.onShow(setShow) // 씬 저장·이름 바꾸기 뒤 새 쇼
    window.bitgil.getState().then((s) => setSt((cur) => cur ?? s)) // 처음 상태(이미 받았으면 그대로)
    return () => { off(); offShow() }
  }, [])

  // 원격 지원에서 새 글·제안이 오면 창을 연다
  const said = st?.support?.chat.at(-1)
  useEffect(() => { if (said?.who === '원격 지원') setSupport(true) }, [said?.id])

  // 상세 기록: 누를 때 무엇을 보고 있었는지. 빛길 노트북 화면만
  useEffect(() => {
    if (!window.bitgil.remote && !window.bitgil.supportView) send({ t: 'ui', ui: { selected, multi, view, fade, monitor, settings, ready, guide, support, dialog: pin, aim, venueDraft } })
  }, [selected, multi, view, fade, monitor, settings, ready, guide, support, pin, aim, venueDraft])

  useEmergencyKeys(st?.blackout)

  if (!show || !st) return <div className="loading">불러오는 중…</div>

  // 조명 찾기 중: 3D는 실제 출력 화면, 조명을 누르면 그 조명을 켠다
  const finding = st.find !== null
  const onSelect = (id: string, add: boolean) => finding ? send({ t: 'find', id }) :
    setSelected((s) => (add || multi ?(s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]))
  const shown = finding ? 'live' : view
  // 미리보기 화면은 전체 밝기·블랙아웃을 빼고 편집 값(+미리보기 페이더)만 보여준다
  const values = shown === 'live' ? st.live : st.previewOut
  const master = shown === 'live' ? (st.blackout ? 0 : finding ? 1 : st.master * (st.sound ?? 1)) : 1
  const pointing = aim !== null && selected.length > 0
  const drafted = aim ? withDrafts(show, aim.drafts) : show

  return (
    <div className="app">
      <TopBar st={st} view={view} setView={setView} onSettings={() => setSettings(!settings)} onPin={setPin} onReady={() => setReady(true)} onGuide={() => setGuide(!guide)} onSupport={() => setSupport(!support)} />
      {st.startNote && !noteRead && <div className="support-bar" role="alert"><b>{st.startNote}</b> <button onClick={() => setNoteRead(true)}>확인</button></div>}
      <SupportBar st={st} onOpen={() => setSupport(true)} />
      <main>
        <div className={'view ' + shown + (pointing ? ' pointing' : '')}>
          {/* key: 화면 품질을 바꾸면 3D 를 다시 열어 본다 */}
          <Safe what="3D 화면을" key={st.quality.used}><Stage3D show={venueDraft ? { ...drafted, venue: venueDraft.venue } : drafted} mark={venueDraft?.mark} values={values} master={master} selected={finding ? [st.find!] : selected}
            onVenuePick={venueDraft ? (key) => setVenuePick({ key, at: Date.now() }) : undefined}
            onSelect={onSelect} onClear={() => !multi && setSelected([])} /* 여러 개 고르는 중엔 빗나간 터치로 다 지워지지 않게 */ quality={st.quality.used}
            onPoint={pointing ? (p) => setAim(aimAt(show, st, selected, p, aim!)) : undefined} /></Safe>
          <span className="viewtag">{st.chTest ? `실제 출력 · 채널 ${st.chTest.ch} 시험 중 (3D는 채널 시험을 안 보여 줌)` : finding ? '실제 출력 · 조명 찾기 중' : shown === 'live' ? '실제 출력' : '미리보기'}</span>
        </div>
        <aside><Safe what="오른쪽 패널을">
          {/* 설정은 편집 모드에서만(10분 지나 닫히면 같이 사라진다) */}
          {settings && st.editMode && <SettingsPanel show={show} st={st} onClose={() => setSettings(false)} onPin={setPin} />}
          {/* 조명 찾기 중일 때만 맨 위. 평소에는 예배 때 쓰는 씬·순서·조명 선택이 먼저 보이게 편집 도구는 아래로 */}
          {st.editMode && finding && <FindPanel show={show} st={st} selected={selected} />}
          <ScenePanel show={show} st={st} fade={fade} setFade={setFade} selected={selected} thumb={() => (shown === 'preview' ? snapshot3D() : undefined)} />
          <CuePanel show={show} st={st} setFade={setFade} />
          <FixturePanel show={show} st={st} selected={selected} setSelected={setSelected} multi={multi} setMulti={setMulti} aim={aim} setAim={setAim} />
          {st.editMode && !finding && <FindPanel show={show} st={st} selected={selected} />}
          {st.editMode && !finding && <ChannelTest st={st} />}
          {/* 고치던 중에 편집 모드가 닫혀도 입력한 값이 사라지지 않게 남겨 둔다(저장만 막음) */}
          {(st.editMode || venueDraft) && <VenuePanel show={show} edit={st.editMode} onDraft={setVenueDraft} pick={venuePick} />}
        </Safe></aside>
      </main>
      <footer><Safe what="씬 페이더를">
        <FaderPanel show={show} st={st} />
        <button onClick={() => setMonitor(!monitor)}>{monitor ? '채널 모니터 닫기' : '채널 모니터 열기'}</button>
        {monitor && <ChannelMonitor show={show} frame={st.frame} selected={selected} />}
      </Safe></footer>
      {guide && <Guide st={st} show={show} onClose={() => { localStorage.setItem('bitgil-guide-seen', '1'); setGuide(false) }} />}
      {ready && <ReadyCheck st={st} show={show} onClose={() => setReady(false)} />}
      {support && <SupportPanel st={st} onClose={() => setSupport(false)} />}
      {pin && <PinDialog mode={pin} onClose={() => setPin(null)} />}
      {st.resume ? <ResumeNotice st={st} /> : <UpdateNotice st={st} />}
      <PhoneNote note={st.phone} />
      <AskBox />
      {st.closing && !window.bitgil.remote && !window.bitgil.supportView && <Question yesLabel="끄기" text={'지금 조명으로 출력 중입니다.\n빛길을 끄면 조명 신호가 끊깁니다. 그래도 끌까요?'}
        yes={() => window.bitgil.closeAnswer(true)} no={() => window.bitgil.closeAnswer(false)} />}
    </div>
  )
}
