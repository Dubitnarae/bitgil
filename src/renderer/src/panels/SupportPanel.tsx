import { ask } from '../Ask'
import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import type { State } from '../api'

const stop = () => ask('원격 지원을 끝낼까요?\n보낸 링크는 더 쓸 수 없습니다.', () => window.bitgil.stopSupport())
const time = (at: number) => new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })

/** 지원 중에는 화면 위쪽에 늘 보인다. 운영 모드에서도 끝낼 수 있다 */
export function SupportBar({ st, onOpen }: { st: State; onOpen: () => void }) {
  if (!st.support || window.bitgil.supportView) return null
  return (
    <div className="support-bar" role="status">
      <b>● 원격 지원 중</b> 개발자가 인터넷으로 이 화면을 볼 수 있습니다
      {!window.bitgil.remote && <><button onClick={onOpen}>열기</button><button onClick={stop}>끝내기</button></>}
    </div>
  )
}

/** 원격 지원 창: 현장에서는 요청·링크·대화·제안 승인, 개발자 브라우저에서는 대화만 */
export function SupportPanel({ st, onClose }: { st: State; onClose: () => void }) {
  const s = st.support
  const dev = !!window.bitgil.supportView
  const [msg, setMsg] = useState('')
  const [names, setNames] = useState(false)
  const [problem, setProblem] = useState('')
  const [text, setText] = useState('')
  const end = useRef<HTMLSpanElement>(null)
  const lastId = s?.chat.at(-1)?.id
  // 답을 기다리는 제안이 있으면 저절로 내리지 않는다: 누르려던 [적용] 자리에 새 제안의 버튼이 오면 안 된다
  const reading = !dev && !!s?.chat.some((c) => c.id !== lastId && c.proposal?.status === 'open')
  const [below, setBelow] = useState(false)
  const down = () => { end.current?.scrollIntoView({ block: 'nearest' }); setBelow(false) }
  useEffect(() => { if (reading) setBelow(true); else down() }, [lastId])
  const answer = (id: number, yes: boolean) => window.bitgil.supportAnswer(id, yes).then(setMsg)
  return (
    <div className="support panel">
      <h3>원격 지원 {dev ? <small className="hint">보기 전용</small> : <button className="close" onClick={onClose}>닫기</button>}</h3>
      {!s && !dev && (
        <form onSubmit={(e) => { e.preventDefault(); setMsg(''); window.bitgil.startSupport(problem, names).then((m) => { setMsg(m); if (!m) setProblem('') }) }}>
          <p>개발자에게 이 화면을 인터넷으로 보여 줍니다. 개발자는 <b>보기와 제안만</b> 할 수 있고, 조명과 설정은 여기서 <b>[적용]</b>을 눌러야 바뀝니다. 1시간이 지나면 저절로 끝납니다.</p>
          <label>어떤 문제인가요?
            <input value={problem} maxLength={300} placeholder="예: 출력을 켰는데 조명이 안 켜져요" onChange={(e) => setProblem(e.target.value)} /></label>
          <label className="radio"><input type="checkbox" checked={names} onChange={(e) => setNames(e.target.checked)} />씬 이름과 순서 이름도 보내기 (끄면 번호만)</label>
          <p className="hint">조명 배치, 채널 값, 장비 연결 상태, 오류 기록이 Cloudflare를 거쳐 개발자에게 가고, 함께 쓰는 AI(Claude)도 읽습니다. PIN과 폰 원격 접속 코드는 보내지 않습니다. 직접 적은 글 속의 이름은 다 가려지지 않을 수 있습니다.</p>
          <div className="apply">
            <button className="go" disabled={!problem.trim()}>원격 지원 요청</button>
            <button type="button" title="링크가 안 열릴 때: 같은 내용을 파일로 저장해 보냅니다" onClick={() => window.bitgil.supportSave(names).then(setMsg)}>진단 파일 저장</button>
          </div>
        </form>
      )}
      {s?.stage === 'starting' && <p role="status">링크를 만드는 중입니다(최대 45초).</p>}
      {s?.stage === 'retrying' && <p role="status">연결이 잘 안 되어 다시 시도하는 중입니다. 그대로 기다려 주세요.</p>}
      {s?.stage === 'on' && <>
        {!dev && <SupportLink />}
        <p className="hint" role="status">{dev ? '' : s.watching ? '개발자가 보고 있습니다 · ' : '아직 들어온 사람이 없습니다 · '}{time(s.until)}까지</p>
      </>}
      {s && <div className="support-chat">
        {s.chat.map((c) => <div key={c.id} className={c.who === '현장' ? 'mine' : ''}>
          <small className="hint">{c.who} · {time(c.at)}</small>
          {c.proposal ? <div className="proposal">
            <b>제안: {c.proposal.title}</b>
            <ul>{c.proposal.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
            <p>이유: {c.proposal.reason}</p>
            {st.pending && c.proposal.status === 'open' && !dev && <p className="warn">노트북에 [적용] 안 한 변경이 있습니다. 제안이 미리보기를 바꾸면 그것과 섞입니다.</p>}
            {c.proposal.status !== 'open' ? <b>{c.proposal.status === 'applied' ? '적용함 ✓' : '거절함'}</b>
              : dev ? <span className="hint">현장의 답을 기다리는 중</span>
              : <div className="apply">
                <button className="go" disabled={c.proposal.needsEdit && !st.editMode} onClick={() => answer(c.id, true)}>적용</button>
                <button onClick={() => answer(c.id, false)}>거절</button>
                {c.proposal.needsEdit && !st.editMode && <span className="hint">편집 모드를 열면 적용할 수 있습니다</span>}
              </div>}
          </div> : <p>{c.text}</p>}
        </div>)}
        <span ref={end} />
      </div>}
      {s && <button style={{ visibility: below ? undefined : 'hidden' }} onClick={down}>아래에 새 글이 있습니다 ↓</button>}
      {s && <form className="apply" onSubmit={(e) => { e.preventDefault(); window.bitgil.supportSay(text).then((m) => { setMsg(m); if (!m) setText('') }) }}>
        <input value={text} maxLength={1000} aria-label="보낼 글" placeholder={dev ? '현장 화면에 보일 글' : '개발자에게 보낼 글'} onChange={(e) => setText(e.target.value)} />
        <button disabled={!text.trim()}>보내기</button>
      </form>}
      {s && !dev && <button onClick={stop}>원격 지원 끝내기</button>}
      {msg && <p><b>{msg}</b></p>}
    </div>
  )
}

function SupportLink() {
  const [url, setUrl] = useState('')
  const [qr, setQr] = useState('')
  const [copied, setCopied] = useState('')
  useEffect(() => { window.bitgil.supportUrl().then(setUrl) }, [])
  useEffect(() => { if (url.startsWith('https:')) QRCode.toDataURL(url, { width: 150, margin: 1 }).then(setQr, () => setQr('')) }, [url])
  if (!url.startsWith('https:')) return <p className="hint">{url}</p>
  return <>
    <p>아래 링크를 <b>개발자에게만</b> 보내 주세요. 링크가 있으면 누구나 볼 수 있습니다.</p>
    <div className="apply">
      <button className="go" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied('복사했습니다. 카카오톡에 붙여 넣으세요'), () => setCopied('복사하지 못했습니다. QR 코드를 쓰세요'))}>링크 복사</button>
      <span className="hint">{copied}</span>
    </div>
    {qr && <details><summary className="hint">이 컴퓨터에 카카오톡이 없으면: 휴대폰으로 QR 찍기</summary><img src={qr} alt="원격 지원 링크 QR" width={150} height={150} /></details>}
  </>
}
