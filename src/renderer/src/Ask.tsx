import { useEffect, useState } from 'react'

let open: (q: { text: string; yes: () => void }) => void = () => {}

/** 화면 안 확인 상자. confirm() 은 닫을 때까지 블랙아웃 버튼과 B 키까지 막으므로 쓰지 않는다 */
export const ask = (text: string, yes: () => void) => open({ text, yes })

export function AskBox() {
  const [q, setQ] = useState<{ text: string; yes: () => void } | null>(null)
  useEffect(() => { open = setQ }, [])
  return q && <Question key={q.text} text={q.text} yes={() => { setQ(null); q.yes() }} no={() => setQ(null)} />
}

export function Question({ text, yes, no, yesLabel = '확인' }: { text: string; yes: () => void; no: () => void; yesLabel?: string }) {
  return (
    <div className="ask panel" role="alertdialog" aria-label="확인" onKeyDown={(e) => e.key === 'Escape' && no()}>
      <p>{text}</p>
      <div className="apply"><button className="go" onClick={yes}>{yesLabel}</button><button autoFocus onClick={no}>취소</button></div>
    </div>
  )
}
