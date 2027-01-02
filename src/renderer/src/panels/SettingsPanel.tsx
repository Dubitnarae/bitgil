import { ask } from '../Ask'
import { useEffect, useState } from 'react'
import type { State } from '../api'
import { send } from '../api'
import QRCode from 'qrcode'

/** 폰으로 찍으면 접속 코드까지 넣어 바로 연결되는 QR */
function RemoteQr({ url }: { url: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => { QRCode.toDataURL(url, { width: 180, margin: 1 }).then(setSrc, () => setSrc('')) }, [url])
  return src ? <img src={src} alt="폰 원격 QR" width={180} height={180} style={{ display: 'block', margin: '6px 0' }} /> : null
}

/** 백업 되돌리기: 저장할 때마다 남는 백업 중 하나로 쇼를 되돌린다 */
function BackupBox() {
  const [list, setList] = useState<Awaited<ReturnType<typeof window.bitgil.backupList>> | null>(null)
  const [msg, setMsg] = useState('')
  const restore = (b: { name: string; when: string }) => ask(`${b.when} 백업으로 되돌릴까요?
지금 쇼는 백업 폴더에 남아 다시 되돌릴 수 있고, 빛길이 다시 켜집니다.
예배 중에는 하지 마세요.`, () => window.bitgil.backupRestore(b.name).then(setMsg))
  return (
    <div className="group">
      <h4>백업 되돌리기</h4>
      <p className="hint">쇼를 저장할 때마다 바로 전 쇼가 백업으로 남습니다(최근 10개와 최근 14일의 날짜별 첫 백업). 잘못 고쳤을 때 예전 쇼로 돌아갑니다</p>
      <button onClick={() => window.bitgil.backupList().then(setList)}>{list ? '목록 새로 보기' : '백업 목록 보기'}</button>
      {list && (list.length ? <ul className="backups">{list.map((b) => <li key={b.name}>
        <span>{b.when}</span><span>{b.scenes < 0 ? '깨진 파일' : `씬 ${b.scenes}개`}</span>
        <button disabled={b.scenes < 0} onClick={() => restore(b)}>되돌리기</button></li>)}</ul>
        : <p className="hint">아직 백업이 없습니다.</p>)}
      {msg && <p className="hint"><b>{msg}</b></p>}
    </div>
  )
}

/** 연결 시험: 출력을 켜고 정해진 시간 동안 끊김·거절을 센다(끝나면 출력은 시험 전 상태로) */
function ConnTestBox({ t }: { t: State['output']['test'] }) {
  const [, tick] = useState(0)
  useEffect(() => { if (!t.endsAt) return; const h = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(h) }, [t.endsAt])
  const left = Math.max(0, Math.ceil((t.endsAt - Date.now()) / 1000))
  const start = (secs: number) => ask('연결 시험을 시작할까요?\n시험 동안 출력이 켜져서, 조명이 연결돼 있으면 지금 조명 값이 그대로 나갑니다.\n(조명 없이 시험하거나, 먼저 블랙아웃을 켜 두세요)', () => send({ t: 'dmxTest', secs }))
  return <p className="hint">
    연결 시험 — 다른 컴퓨터·USB 포트·허브에서 인터페이스가 잘 붙는지 봅니다{' '}
    {t.endsAt
      ? <><b>시험 중… 남은 {left >= 60 ? `${Math.floor(left / 60)}분 ${left % 60}초` : `${left}초`}</b> (USB 를 만지지 마세요) <button onClick={() => send({ t: 'dmxTest', secs: 0 })}>그만</button></>
      : <><button onClick={() => start(60)}>1분 시험</button> <button onClick={() => start(600)}>10분 시험</button></>}
    {t.result && <><br />결과: <b style={{ color: t.result.includes('✗') ? '#ff6b6b' : undefined }}>{t.result}</b></>}
  </p>
}

/** uDMX 드라이버 상태 + 설치 버튼(함께 담긴 Zadig 를 연다) */
function UdmxDriver() {
  const [drv, setDrv] = useState<string>('확인 중…')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const check = () => window.bitgil.udmxDriverState().then(
    (d) => setDrv(d === 'ok' ? '설치됨 ✓' : d === 'missing' ? '없음 — 아래 버튼으로 설치하세요' : 'uDMX 가 안 꽂혀 있음 (꽂고 [다시 확인])'),
    () => setDrv('확인 못 함'))
  useEffect(() => { check() }, [])
  const install = () => {
    setBusy(true)
    setMsg('Windows 확인 창에서 [예] → Zadig 에서 uDMX 를 고르고 USB ID 16C0 05DC 확인 → WinUSB 인지 보고 [Install Driver] (끝나면 저절로 닫힘)')
    window.bitgil.udmxInstallDriver().then((m) => { setMsg(m); setBusy(false); check() })
  }
  return <p className="hint">
    uDMX 드라이버(WinUSB): <b>{drv}</b> <button onClick={check}>다시 확인</button><br />
    <button disabled={busy} onClick={install}>{busy ? 'Zadig 실행 중…' : 'uDMX 드라이버 설치'}</button>
    {' '}컴퓨터마다 처음 한 번만. uDMX 를 꽂은 채로 누르세요. uDMX 는 노트북 → USB 허브 → uDMX 로 꽂아야 안정적입니다
    {msg && <><br /><b>{msg}</b></>}
  </p>
}

export function SettingsPanel({ show, st, onClose, onPin }: { show: import('../../../core/engine/types').Show; st: State; onClose: () => void; onPin: (m: 'set' | 'change' | 'off') => void }) {
  const [ports, setPorts] = useState<{ path: string; manufacturer?: string }[]>([])
  const refresh = () => window.bitgil.listPorts().then(setPorts, () => setPorts([]))
  useEffect(() => { refresh() }, [])
  const [xhdMsg, setXhdMsg] = useState('')
  const [showMsg, setShowMsg] = useState('')
  return (
    <section className="panel settings">
      <h3>설정 <button className="close" onClick={onClose}>닫기</button></h3>
      <div className="group">
      <h4>씬 페이더</h4>
      <p className="hint">페이더를 움직이면</p>
      <label className="radio">
        <input type="radio" checked={st.faderMode === 'live'} onChange={() => send({ t: 'faderMode', mode: 'live' })} />
        바로 반영 — 움직이는 즉시 실제 조명이 따라온다 (콘솔과 같음)
      </label>
      <label className="radio">
        <input type="radio" checked={st.faderMode === 'preview'} onChange={() => send({ t: 'faderMode', mode: 'preview' })} />
        미리보기 후 반영 — 미리보기 화면에서 보고 [적용]을 눌러야 나간다
      </label>

      </div>

      <div className="group">
      <h4>기본 조명</h4>
      <p className="hint">[기본 조명] 버튼·키보드 H·폰 원격 [기본 조명]을 누르면 바로 켜질 씬 (블랙아웃도 풀림)</p>
      <label className="radio">
        <select value={show.default_scene ?? ''} onChange={(e) => send({ t: 'defaultScene', id: e.target.value })}>
          {!show.default_scene && <option value="">아직 안 정함 — 지금은 첫 씬 ({show.scenes[0]?.name ?? '없음'})</option>}
          {show.scenes.map((s) => <option key={s.id} value={s.id}>{s.id} {s.name}</option>)}
        </select>
      </label>
      </div>

      <div className="group">
      <h4>DMX 출력 (USB 인터페이스)</h4>
      <p className="hint">인터페이스 종류</p>
      <label className="radio">
        <input type="radio" checked={st.output.type === 'pro'} onChange={() => send({ t: 'dmxType', type: 'pro' })} />
        Enttec DMX USB Pro 호환 (DMXking ultraDMX 등)
      </label>
      <label className="radio">
        <input type="radio" checked={st.output.type === 'open'} onChange={() => send({ t: 'dmxType', type: 'open' })} />
        Open DMX 호환 (Lixada USB-DMX512 등 FTDI 칩 제품)
      </label>
      <label className="radio">
        <input type="radio" checked={st.output.type === 'udmx'} onChange={() => send({ t: 'dmxType', type: 'udmx' })} />
        uDMX (Anyma 호환, 장치 관리자에 COM 포트 없이 'uDMX'로 보이는 제품 — Zadig 드라이버 필요)
      </label>
      {st.output.type === 'udmx' && <UdmxDriver />}
      {st.output.type !== 'udmx' && <>
      <p className="hint">포트</p>
      <label className="radio">
        <select value={st.output.preferred} onChange={(e) => send({ t: 'dmxPort', path: e.target.value })}>
          <option value="">자동 찾기 (FTDI·ENTTEC·DMXking)</option>
          {ports.map((p) => <option key={p.path} value={p.path}>{p.path}{p.manufacturer ? ` — ${p.manufacturer}` : ''}</option>)}
          {st.output.preferred && !ports.some((p) => p.path === st.output.preferred) &&
            <option value={st.output.preferred}>{st.output.preferred} (지금 없음)</option>}
        </select>
        <button onClick={refresh}>다시 찾기</button>
      </label>
      </>}
      <ConnTestBox t={st.output.test} />
      <label className="radio">
        <input type="checkbox" checked={st.output.onStart} onChange={(e) => send({ t: 'outputOnStart', on: e.target.checked })} />
        프로그램을 켜면 바로 장비로 출력 (끄면 '출력 대기'로 시작 — 권장)
      </label>
      </div>

      <div className="group">
      <h4>폰 원격 (같은 Wi-Fi)</h4>
      <label className="radio">
        <input type="checkbox" checked={st.remote.on} onChange={(e) => send({ t: 'remote', on: e.target.checked })} />
        켜기 — 폰에서 상태 보기, [다음 씬]·[기본 조명]·[블랙아웃], 다른 노트북에서 전체 화면
      </label>
      {st.remote.on && <p className="hint">
        폰 카메라로 찍으면 바로 연결됩니다(코드 입력 필요 없음)
        {st.remote.urls.map((u) => <RemoteQr key={u} url={`${u}/?code=${st.remote.code}`} />)}
        직접 넣을 때 주소: {st.remote.urls.join('  또는  ') || '(Wi-Fi 연결 없음)'}<br />
        다른 노트북에서 빛길 화면 그대로(3D 포함, 크롬·엣지): <b>{st.remote.urls.map((u) => `${u}/app/`).join('  또는  ') || '(Wi-Fi 연결 없음)'}</b><br />
        원격 접속 코드: <b>{st.remote.code}</b>{' '}
        <button onClick={() => ask('원격 접속 코드를 새로 만들까요?\n지금 연결된 폰은 끊기고, 새 코드(QR)로 다시 연결해야 합니다.', () => send({ t: 'remoteNewCode' }))}>코드 새로 만들기</button>
        {' '}· 지금 연결된 폰 {st.remote.clients}대<br />
        교인용 공개 Wi-Fi 말고 비밀번호가 있는 방송실 Wi-Fi 에서만 켜세요. 노트북과 폰은 같은 공유기에 바로 붙이고, 조작하는 사람이 바뀌면 [코드 새로 만들기]를 누르세요
        {st.remote.error && <><br /><span style={{ color: '#ff6b6b' }}>{st.remote.error}</span></>}
      </p>}
      </div>

      <div className="group">
      <h4>이음길 (방송실 통합 관제)</h4>
      <p className="hint">같은 컴퓨터에 이음길이 켜져 있으면 저절로 이어집니다. 이음길에서는 씬 바꾸기, 기본 조명, 블랙아웃만 할 수 있습니다</p>
      <label className="radio">
        <input type="checkbox" checked={st.ieumAuto} onChange={(e) => send({ t: 'ieumAuto', on: e.target.checked })} />
        이음길 시간표가 사람 없이 씬을 바꿔도 됨 (끄면 사람이 누를 때만 — 권장)
      </label>
      </div>

      <div className="group">
      <h4>로그 수집</h4>
      <label className="radio">
        <input type="checkbox" checked={st.record.on} onChange={(e) => send({ t: 'record', on: e.target.checked })} />
        켜기 — 조명 상태와 누른 것을 이 컴퓨터에 늘 기록해, 나중에 그날을 그대로 되살려 봄 (90일 보관, PIN·접속 코드는 안 적음)
      </label>
      <p className="hint">이음길·소리지기와 함께 켜지고 꺼집니다. 누르고 몇 초 뒤에 바뀝니다. 꺼도 이미 기록한 것은 남습니다
        {st.record.error && <><br /><span style={{ color: '#ff6b6b' }}>{st.record.error}</span></>}
      </p>
      </div>

      <div className="group">
      <h4>업데이트</h4>
      <p className="hint">지금 버전: <b>v{st.version}</b> · 마지막 확인: {st.update.lastCheck || '아직 없음'}{' '}
        <button onClick={() => send({ t: 'checkUpdate' })}>지금 확인</button>{st.update.text && <> · <b>{st.update.text}</b></>}</p>
      <label className="radio">
        <input type="checkbox" checked={st.update.on} onChange={(e) => send({ t: 'autoUpdate', on: e.target.checked })} />
        업데이트 확인 — 하루 한 번 새 버전을 확인해 알려 줌. 설치할지는 그때 고름 (설치는 프로그램을 끌 때, 예배 중에는 안 함)
      </label>
      </div>

      <div className="group">
      <h4>쇼 파일 옮기기 (다른 컴퓨터 ↔ USB)</h4>
      <p className="hint">씬·순서 목록·조명 위치가 모두 들어 있는 파일. 집 컴퓨터에서 고친 쇼를 교회 노트북으로 옮길 때 씁니다</p>
      <button onClick={() => window.bitgil.showExport().then(setShowMsg)}>쇼 파일 내보내기</button>{' '}
      <button onClick={() => ask('쇼 파일을 가져올까요?\n지금 쇼는 백업 폴더에 남고, 빛길이 다시 켜집니다(출력은 설정대로 다시 시작).\n예배 중에는 하지 마세요.', () => window.bitgil.showImport().then(setShowMsg))}>쇼 파일 가져오기</button>
      {showMsg && <p className="hint"><b>{showMsg}</b></p>}
      </div>

      <BackupBox />

      <div className="group">
      <h4>기존 콘솔 (Mini Pearl 1024 Pro) 백업 파일</h4>
      <p className="hint">콘솔에서 USB로 저장한 .XHD 파일. 씬 번호는 콘솔 자리 그대로 P페이지-페이더 (예: P1-03)</p>
      <button onClick={() => ask('콘솔 백업의 씬을 불러올까요?\n같은 번호(P1-01 등) 씬은 콘솔 값으로 바뀌고, 지금 쇼는 백업 폴더에 남습니다.', () => window.bitgil.xhdImport().then(setXhdMsg))}>콘솔 백업에서 씬 불러오기</button>{' '}
      <button onClick={() => window.bitgil.xhdExport().then(setXhdMsg)}>콘솔 백업 파일로 내보내기</button>
      <p className="hint">내보내기: 원본 백업을 고르면 그 복사본에 빛길 씬 값을 써 넣어 새 파일로 저장합니다(원본은 그대로).
        콘솔에 이미 기록된 자리만 쓸 수 있어, 새 자리에 넣으려면 콘솔에서 그 페이더에 아무 장면이나 먼저 기록하고 백업하세요.
        콘솔에 넣어 보는 시험은 예배가 없는 날에, 원본 백업을 꼭 따로 두고 하세요.</p>
      {xhdMsg && <p className="hint"><b>{xhdMsg}</b></p>}
      </div>

      <div className="group">
      <h4>편집 모드 PIN</h4>
      <label className="radio">
        <input type="checkbox" checked={st.pinEnabled}
          onChange={(e) => { if (!e.target.checked) onPin('off'); else if (st.pinSet) window.bitgil.pinEnabled(true); else onPin('set') }} />
        편집 모드 PIN 사용 — 끄면 노트북과 폰 모두 PIN 없이 편집 모드가 열림 (폰 접속 코드는 그대로 필요, 끌 때 현재 PIN 확인)
      </label>
      <button onClick={() => onPin('change')}>PIN 바꾸기</button>
      </div>
      <p className="hint">빛길 v{st.version} · 개발자 KIM YEONGDO</p>
    </section>
  )
}
