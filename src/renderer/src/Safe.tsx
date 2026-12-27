import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { send } from './api'

/** 안에서 오류가 나도 화면 전체가 사라지지 않게 그 칸만 막는다(React 는 막지 않으면 블랙아웃 버튼까지 다 지운다) */
export class Safe extends Component<{ what: string; whole?: boolean; children: ReactNode }, { err: string }> {
  state = { err: '' }
  static getDerivedStateFromError(e: unknown) { return { err: (e instanceof Error && e.message) || '알 수 없는 오류' } }
  render() {
    if (!this.state.err) return this.props.children
    return (
      <section className="panel">
        <p className="warn">{this.props.what} 표시할 수 없습니다. 조명 신호는 그대로 나갑니다.</p>
        <p className="hint">{this.state.err}</p>
        {this.props.whole
          ? <><Emergency /><button onClick={() => location.reload()}>화면 다시 열기</button></>
          : <button onClick={() => this.setState({ err: '' })}>다시 열기</button>}
      </section>
    )
  }
}

/** 화면 전체가 오류일 때 남는 비상 버튼(평소 화면과 같은 B·H 키) */
function Emergency() {
  const [dark, setDark] = useState(false)
  useEffect(() => {
    window.bitgil.getState().then((s) => setDark(s.blackout)).catch(() => {})
    return window.bitgil.onState((s) => setDark(s.blackout))
  }, [])
  useEmergencyKeys(dark)
  return (
    <div className="apply">
      <button className={'blackout' + (dark ? ' on' : '')} onClick={() => send({ t: 'blackout', on: !dark })}>{dark ? '블랙아웃 해제' : '블랙아웃'} <small>B</small></button>
      <button onClick={() => send({ t: 'default' })}>기본 조명 <small>H</small></button>
    </div>
  )
}

/** 비상 단축키: B = 블랙아웃 켜기/끄기, H = 기본 조명. 글자·PIN 칸에서는 안 먹음. 한글 자판이어도 되게 e.code 로 본다. blackout undefined = 아직 상태를 못 받음 */
export function useEmergencyKeys(blackout: boolean | undefined) {
  const cur = useRef(blackout)
  cur.current = blackout
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      const typing = el.tagName === 'TEXTAREA' ||
        (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'number', 'color'].includes((el as HTMLInputElement).type))
      if (typing || e.repeat || e.ctrlKey || e.altKey || e.metaKey || cur.current === undefined) return
      if (e.code === 'KeyB' || e.code === 'KeyH') e.preventDefault() // 고르기 칸에 커서가 있으면 그 글자로 시작하는 줄이 골라지므로
      if (e.code === 'KeyB') send({ t: 'blackout', on: !cur.current })
      else if (e.code === 'KeyH') send({ t: 'default' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
