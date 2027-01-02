import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { mergeScenes, scenesToXhd, xhdToScenes } from './xhd'
import { overlaps } from '../core/engine/patch'
import { join } from 'node:path'
import { Engine } from '../core/engine/engine'
import { VirtualOutput } from './dmx/output'
import { UsbDmxOutput, listPorts, type DmxType } from './dmx/enttec'
import { POWERSHELL, UdmxOutput, checkDriver } from './dmx/udmx'
import { ConnTest } from './dmx/conntest'
import { execFile } from 'node:child_process'
import { runCommand, type Command } from './commands'
import { loadSettings, saveSettings } from './settings'
import { listBackups, loadShowFile, openShow, restoreBackup, saveShowFile } from './showfile'
import { allowedInOperation, canSetPinEnabled, canUnlock, checkPin, EditMode, hashPin, isPin } from './editmode'
import { randomBytes, randomInt } from 'node:crypto'
import { IEUM_PORT, lanUrls, startRemote, type PhoneCmd, type PhoneState } from './remote/server'
import { cpus, release, totalmem } from 'node:os'
import { PRESETS, resolveQuality } from './quality'
import { checkNow, chooseUpdate, setAutoInstall, startUpdater, update } from './updater'
import { makeErrorLog } from './errorlog'
import { openRecord, writeSwitch } from './record'
import { makeRecording } from './recording'
import { openGate } from './ieum/gate'
import { makeLight } from './ieum/light'
import { makeSupport } from './support/support'
import { tunnelWith } from './support/tunnel'
import type { State } from '../renderer/src/api'
import { makeLastState } from './laststate'
import { cleanSnapshot, isDark } from '../core/engine/snapshot'

// 빛길은 하나만 켠다(둘이 같은 DMX 포트·쇼 파일을 잡지 않게). 두 번째는 아무것도 열기 전에 바로 끝내고, 먼저 켜진 창이 앞으로 나온다.
if (!app.requestSingleInstanceLock()) process.exit(0)
app.on('second-instance', () => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

// 오류 로그: %APPDATA%\빛길\error.log (settings.json 과 같은 폴더)
const errorFile = join(app.getPath('appData'), '빛길', 'error.log')
const writeError = makeErrorLog(errorFile)
// 상세 기록(로그 수집): 그날 조명을 나중에 되살리기 위한 것. 적는 값은 docs/RECORD.md. 안 써져도 조명은 그대로 돈다
const ieumDir = join(app.getPath('appData'), 'ieum')
const rec = openRecord({
  folder: join(app.getPath('appData'), '빛길', 'logs', 'detail'), shared: ieumDir, app: '빛길', version: app.getVersion(),
  fail: (err) => writeError('상세 기록', err),
  switched: (s) => { writeError('로그 수집', `${s.on ? '켜짐' : '꺼짐'} (${s.by ?? '누가 바꿨는지 모름'})`); recording.switched(s.on) }
})
const recording = makeRecording(rec)
const logError = (what: string, err: unknown) => {
  writeError(what, err)
  rec.add('error', { what, text: err instanceof Error ? (err.stack ?? err.message) : String(err) })
}
const cores = cpus().length
const memGB = totalmem() / 1024 ** 3
rec.set({ pc: { installed: app.isPackaged, windows: release(), electron: process.versions.electron, cores, memGB: Math.round(memGB) } })

// 사용자 쇼 파일은 문서\빛길\show.bitgil.json (없으면 시작 데이터로 시작, 처음 바뀔 때 저장)
const showDir = join(app.getPath('documents'), '빛길')
// 쇼·설정 파일을 못 읽어 다른 것으로 켰으면 화면에 보인다
const startNotes: string[] = []
const startNote = (text: string, err?: unknown) => { startNotes.push(text); logError(text, err) }
const engine = new Engine(loadShowFile(showDir, join(app.getAppPath(), 'data/starter-show.bitgil.json'), startNote))
recording.show(engine.show)
let saveError = ''
let saveRetry: NodeJS.Timeout | undefined

let showRev = 0 // 원격 지원 화면이 쇼가 바뀐 때만 다시 받게
function saveShow() {
  clearTimeout(saveRetry)
  try {
    saveShowFile(showDir, engine.show)
    saveError = ''
  } catch (err) {
    saveError = `쇼 파일을 저장하지 못했습니다(5초마다 다시 해 봅니다): ${err instanceof Error ? err.message : err}`
    logError('쇼 파일 저장', err)
    saveRetry = setTimeout(saveShow, 5000) // 백신·동기화 프로그램이 잠깐 잡고 있을 때
  }
}
/** 쇼(씬 목록)가 바뀌면 파일에 저장하고 화면에 새 쇼를 보낸다 */
function showChanged() {
  showRev++
  saveShow()
  win?.webContents.send('show', engine.show)
  pushRemote('show', JSON.stringify(engine.show))
  recording.show(engine.show)
}
const output = new VirtualOutput() // 채널 모니터용, 항상 마지막 프레임을 기억
const settings = loadSettings(startNote)
engine.faderMode = settings.faderMode
// 시작 기본은 '출력 대기'(장비로 안 보냄). 설정에서 '시작할 때 바로 출력'을 켰을 때만 바로 내보낸다.
// COM 포트 방식(pro·open)과 uDMX(USB 제어 전송)는 따로 있고, 설정 dmxType 에 맞는 하나만 쓴다
const serial = new UsbDmxOutput(settings.dmxPort, settings.dmxType === 'udmx' ? 'pro' : settings.dmxType)
const udmx = new UdmxOutput()
let enttec: UsbDmxOutput | UdmxOutput = settings.dmxType === 'udmx' ? udmx : serial
enttec.setEnabled(settings.outputOnStart)

// 갑자기 꺼졌을 때 이어가기: 기록이 남아 있고(정상으로 끄면 지움) 켜진 조명이 있었으면 화면에서 묻는다
const lastState = makeLastState(join(app.getPath('appData'), '빛길', 'last-state.json'))
const prevRun = lastState.load()
const prevSnap = prevRun && cleanSnapshot(engine.show, prevRun.state)
if (prevRun) rec.add('resume', prevRun)
let resumeOffer = prevSnap && !isDark(prevSnap) ? prevRun : null
setInterval(() => {
  try {
    const snap = engine.snapshot()
    if (resumeOffer && isDark(snap)) return // 묻는 중에 또 꺼져도 앞의 기록이 남게
    resumeOffer = null // 이미 다른 조명을 켰으면 그만 묻는다(한참 뒤 눌러 옛 조명으로 튀지 않게)
    lastState.save(snap)
  } catch (err) { logError('이어가기 기록', err) }
}, 2000)
app.on('will-quit', () => lastState.clear())
// 연결 시험(설정): 출력을 켜고 정해진 시간 동안 끊김·거절을 센 뒤, 출력을 시험 전 상태로 돌린다
let connTest: ConnTest | null = null
let connTestResult = ''
function startConnTest(secs: number) {
  if (!Number.isFinite(secs)) return
  if (secs <= 0) return finishConnTest(Date.now())
  if (connTest) return
  connTest = new ConnTest(enttec, Date.now(), Math.min(secs, 600) * 1000, enttec.enabled)
  connTestResult = ''
  enttec.setEnabled(true)
  keepAwake()
}
function finishConnTest(now: number) {
  if (!connTest) return
  connTestResult = connTest.report(now, enttec.error)
  enttec.setEnabled(connTest.wasOn)
  connTest = null
  keepAwake()
}
/** 인터페이스 종류 바꾸기: 쓰던 출력을 닫고 새 쪽으로 옮긴다(켜져 있었으면 새 쪽도 켬) */
function setDmxType(type: DmxType) {
  finishConnTest(Date.now()) // 시험 중이면 지금까지 결과로 끝냄(다른 출력의 기록과 섞이지 않게)
  const on = enttec.enabled
  enttec.setEnabled(false)
  if (type !== 'udmx') serial.setType(type)
  enttec = type === 'udmx' ? udmx : serial
  enttec.setEnabled(on)
}
let win: BrowserWindow | null = null
let closing = false // 출력 중에 창을 닫으려 해서 화면에서 묻는 중
// 출력이 켜져 있는 동안은 컴퓨터가 절전·화면 꺼짐으로 들어가지 않게 막는다(예배 중 조명 신호가 끊기지 않게)
let awake: number | null = null
function keepAwake() {
  if (enttec.enabled && awake === null) awake = powerSaveBlocker.start('prevent-display-sleep')
  else if (!enttec.enabled && awake !== null) { powerSaveBlocker.stop(awake); awake = null }
}
const edit = new EditMode() // 시작은 항상 운영 모드

// 폰 원격: 설정에서 켰을 때만 같은 Wi-Fi에 연다. 접속 코드는 처음 한 번 만든다.
if (!settings.remoteCode) {
  settings.remoteCode = String(randomInt(1_000_000)).padStart(6, '0')
  try { saveSettings(settings) } catch (err) { logError('설정 저장', err) } // 저장이 안 돼도 켜지기는 해야 한다
}
let remote: ReturnType<typeof startRemote> | null = null
let remoteError = ''
function setRemote(on: boolean) {
  remote?.close()
  remote = null
  remoteError = ''
  if (on) remote = startRemote({ ...remoteParts('원격 화면'), code: () => settings.remoteCode, onError: (m) => { remoteError = m; console.error(m) } })
}
const remoteParts = (from: string) => ({
  state: phoneState,
  run: (c: PhoneCmd, ip: string) => recording.cmd(`폰 ${ip}`, c, () => phoneCmd(c)),
  unlock: (pin: string, ip: string) => recording.api(`폰 ${ip}`, 'unlock', [], () => phoneUnlock(pin)),
  setup: (c: unknown, ip: string) => recording.cmd(`폰 ${ip}`, c, () => phoneSetup(c)),
  seen: (ip: string, what: string) => rec.add('remote', { from, ip, what }),
  editOpen: () => edit.isOpen(Date.now()), appDir: join(__dirname, '../renderer'),
  api: (name: string, args: unknown[], trusted: boolean, ip: string) => recording.api(`${from} ${ip}`, name, args, () => remoteApi(name, args, trusted, from)),
  thumb: (id: string) => engine.show.scenes.find((s) => s.id === id)?.thumb
})
// 이음길(방송실 통합 관제)이 자기 창 안에 여는 빛길 화면. 폰 원격과 달리 늘 열려 있지만 이 컴퓨터 안에서만, 켤 때마다 새 코드로
let ieumScreen: ReturnType<typeof startRemote> | null = null
let ieumGate: Awaited<ReturnType<typeof openGate>> | null = null
async function startIeum() {
  const code = randomBytes(24).toString('base64url')
  ieumScreen = startRemote({ ...remoteParts('이음길 화면'), code: () => code, host: '127.0.0.1', port: IEUM_PORT, onError: (m) => logError('이음길 화면', m) })
  const light = makeLight(
    () => ({ engine, out: enttec, editOpen: edit.isOpen(Date.now()), saveFailed: !!saveError, phoneFailed: !!remoteError, autoScene: settings.ieumAuto, record: rec.state() }),
    (text) => { phoneNote = { text, at: Date.now() } }
  )
  ieumGate = await openGate({
    folder: join(ieumDir, 'links'),
    version: app.getVersion(),
    exe: app.isPackaged ? process.execPath : '',
    ui: `http://127.0.0.1:${await ieumScreen.port}/app/?code=${code}`,
    status: () => {
      const status = light.status()
      rec.set({ 'ieum/status': status, 'ieum/askedAt': Date.now() })
      return status
    },
    run: (action, params, by) => light.run(action, params, by),
    seen: (what) => rec.add('ieum', what),
    fail: (err) => logError('이음 창구', err)
  })
}
app.on('will-quit', () => { ieumGate?.close(); ieumScreen?.close() })
function pushRemote(event: string, json: string, guest?: string) { for (const r of [remote, ieumScreen]) r?.push(event, json, guest) }
const sceneName = (id?: string) => engine.show.scenes.find((s) => s.id === id)?.name ?? ''
// shortcut: 판 표시는 그림 길이 — 덮어써도 길이가 같으면 폰이 옛 그림을 보일 수 있음, 문제되면 해시로
const thumbKey = (id?: string) => {
  const t = engine.show.scenes.find((s) => s.id === id)?.thumb
  return t && `id=${encodeURIComponent(id!)}&v=${t.length}`
}
function phoneState(): PhoneState {
  const f = engine.currentFaders(Date.now())
  const top = Object.entries(f).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0]
  return {
    scene: top ? sceneName(top[0]) + (engine.show.scenes.find((s) => s.id === top[0])?.effects?.length ? ' 〰' : '') : '없음',
    cue: engine.liveCue,
    total: engine.show.cuelist.length,
    next: sceneName(engine.show.cuelist[engine.liveCue + 1]?.scene),
    prev: sceneName(engine.show.cuelist[engine.liveCue - 1]?.scene),
    listName: engine.cuelistName(),
    list: engine.show.cuelist.map((c) => ({ name: sceneName(c.scene), fade: c.fade })),
    blackout: engine.blackout,
    master: engine.master,
    fading: engine.fading,
    output: enttec.enabled && enttec.connected,
    auto: engine.autoAt === null ? undefined : Math.max(0, Math.ceil((engine.autoAt - Date.now()) / 1000)),
    lost: enttec.enabled && !enttec.connected ? enttec.error || '장비에 연결 중' : undefined,
    thumb: thumbKey(top?.[0]),
    edit: edit.isOpen(Date.now()),
    pinOff: !settings.pinEnabled,
    setup: edit.isOpen(Date.now()) ? {
      find: engine.find,
      chTest: engine.chTest,
      fixtures: engine.show.fixtures.map((x) => ({
        id: x.id, type: engine.show.fixture_types.find((t) => t.id === x.type)?.label ?? x.type,
        address: x.address, count: engine.show.fixture_types.find((t) => t.id === x.type)?.channel_count ?? 1,
        verified: x.verified, batten: x.batten ?? '바닥', direction: x.direction, position: x.position, aim: x.aim ?? null,
        clash: x.id === engine.find ? overlaps(engine.show, x.id) : []
      }))
    } : undefined
  }
}
/** 폰 설정 모드: 노트북과 같은 편집 PIN 으로 편집 모드를 연다(노트북도 편집 모드가 됨). 'PIN 사용'이 꺼져 있으면 PIN 없이 */
function phoneUnlock(pin: string) {
  if (!canUnlock(pin, settings)) return false
  edit.open(Date.now())
  phoneNote = { text: '설정 모드 열림', at: Date.now() }
  return true
}
// 폰 설정 모드에서 되는 명령: 조명 찾기·채널 시험·조명 고치기(주소·위치·방향·확인)·자리 바꾸기, 그리고 닫기
const PHONE_SETUP = ['find', 'chTest', 'editFixture', 'swapFixtures']
function phoneSetup(c: unknown): string {
  const cmd = c as Command | { t: 'lock' }
  if (!edit.isOpen(Date.now())) return '편집 모드가 닫혔습니다. PIN을 다시 넣어 주세요'
  if (cmd?.t === 'lock') { edit.close(); endFind(); phoneNote = { text: '설정 모드 닫음', at: Date.now() }; return '' }
  if (!PHONE_SETUP.includes(cmd?.t)) return '폰에서는 할 수 없는 명령입니다'
  try {
    edit.touch(Date.now())
    if (runCommand(engine, cmd as Command, Date.now()) === 'showChanged') showChanged()
    phoneNote = { text: cmd.t === 'find' ? (cmd.id ? `조명 찾기 ${cmd.id}` : '조명 찾기 끝') : cmd.t === 'chTest' ? (cmd.ch ? `채널 시험 ${cmd.ch}` : '채널 시험 끝') : cmd.t === 'swapFixtures' ? `자리 바꾸기 ${cmd.a} ↔ ${cmd.b}` : `조명 ${(cmd as { id: string }).id} 고침`, at: Date.now() }
    return ''
  } catch (err) { return err instanceof Error ? err.message : String(err) }
}
// 폰에서 누른 것을 노트북 화면에 잠깐 알린다(노트북 앞 사람이 놀라지 않게)
let phoneNote = { text: '', at: 0 }
function phoneCmd(c: PhoneCmd) {
  const cueName = (d: number) => sceneName(engine.show.cuelist[engine.liveCue + d]?.scene) || '없음'
  phoneNote = { text: c.c === 'blackout' ? (c.on ? '블랙아웃' : '블랙아웃 해제') : c.c === 'default' ? '기본 조명' : c.c === 'master' ? `전체 밝기 ${Math.round(c.value * 100)}%` : c.c === 'prev' ? `이전 씬 — ${cueName(-1)}` : c.c === 'autoStop' ? '자동 진행 멈춤' : `다음 씬 — ${cueName(1)}`, at: Date.now() }
  try {
    if (c.c === 'blackout') runCommand(engine, { t: 'blackout', on: c.on }, Date.now())
    else if (c.c === 'autoStop') runCommand(engine, { t: 'autoCue', on: false }, Date.now())
    else if (c.c === 'master') runCommand(engine, { t: 'master', value: c.value }, Date.now())
    else runCommand(engine, { t: c.c === 'next' ? 'nextCue' : c.c === 'prev' ? 'prevCue' : 'default' }, Date.now())
  } catch (err) { console.error(err); return err instanceof Error ? err.message : String(err) }
}
setRemote(settings.remoteOn)
startIeum().catch((err) => logError('이음 창구', err))

// DMX 출력 루프: 화면 그리기와 따로, 초당 40번(25ms) 일정하게 보낸다
// 한 번 오류가 나도 루프는 계속 돈다(조명이 멈추지 않게). 오류 난 프레임만 건너뛰고 장비는 마지막 값을 유지.
setInterval(() => {
  const started = performance.now()
  try {
    engine.editing = edit.isOpen(Date.now())
    engine.tickAuto(Date.now())
    const frame = engine.frame(Date.now())
    output.send(frame)
    enttec.send(frame)
    if (connTest?.tick(Date.now(), enttec.connected)) finishConnTest(Date.now())
  } catch (err) {
    logError('출력 루프', err)
    // 계산이 안 되는 상태여도 블랙아웃은 나가야 한다
    if (engine.blackout) { const dark = new Uint8Array(512); output.send(dark); enttec.send(dark) }
  }
  // 장비로 보낸 뒤에 적는다(기록이 이번 신호를 늦추지 않게)
  try { recording.tick(started, engine, output.last, recordValues()) } catch (err) { logError('상세 기록', err) }
}, 25)

/** 엔진과 512채널 말고 상세 기록에 적을 지금 값. 비밀값은 여기서 뺀다 */
function recordValues(): Record<string, unknown> {
  const { pinHash, remoteCode: _code, ...open } = settings
  const { ok, fail, maxRun, drops } = enttec.stats
  return {
    out: { type: enttec.type, enabled: enttec.enabled, connected: enttec.connected, port: enttec.path, error: enttec.error, found: serial.found, stalls: udmx.stalls, driver: udmx.driver },
    'out/stats': [ok, fail, maxRun, drops],
    conntest: connTest?.progress(),
    'conntest/result': connTestResult,
    settings: { ...open, pinSet: !!pinHash },
    edit: [edit.isOpen(Date.now()), edit.until],
    app: { saveError, startNotes, closing, awake: awake !== null, resume: resumeOffer?.at },
    remote: { on: !!remote, error: remoteError, clients: remote?.clients() ?? 0, full: remote?.appClients() ?? 0, urls: lanUrls() },
    ieum: { gate: !!ieumGate, screens: ieumScreen?.clients() ?? 0 },
    phoneNote,
    support: support.state(),
    update,
    quality: quality()
  }
}

/** 편집 모드가 닫히면(직접 닫기·10분 경과) 연결 시험(나중에 출력이 저절로 꺼지지 않게)과 조명 찾기도 끝내고 원래 조명으로 돌아간다 */
function endFind() { finishConnTest(Date.now()); if (engine.find) engine.setFind(Date.now(), null); engine.setChTest(null); engine.effectDraft = null }

const quality = () => resolveQuality(settings.quality, cores, memGB)

function buildState(): State {
  const now = Date.now()
  if (!edit.isOpen(now)) endFind()
  closing &&= enttec.enabled // 묻는 사이에 출력을 껐으면 물을 것이 없다
  return {
    live: engine.output(now),
    preview: engine.preview,
    previewOut: engine.previewOutput(now),
    faders: engine.currentFaders(now),
    previewFaders: engine.previewFaders,
    faderMode: engine.faderMode,
    pending: engine.pending,
    cue: engine.cue,
    autoAt: engine.autoAt,
    find: engine.find,
    chTest: engine.chTest,
    master: engine.master,
    sound: engine.soundOn ? engine.soundFactor(now) : null,
    effectRate: engine.effectRate,
    blackout: engine.blackout,
    resume: resumeOffer ? { at: resumeOffer.at } : null,
    fading: engine.fading,
    output: {
      enabled: enttec.enabled,
      connected: enttec.connected,
      port: enttec.path,
      error: enttec.error,
      preferred: serial.preferred,
      type: enttec.type,
      onStart: settings.outputOnStart,
      test: { endsAt: connTest ? connTest.startedAt + connTest.ms : 0, offAfter: !!connTest && !connTest.wasOn, result: connTestResult }
    },
    frame: Array.from(output.last),
    ieumAuto: settings.ieumAuto,
    editMode: edit.isOpen(now),
    pinSet: !!settings.pinHash,
    pinEnabled: settings.pinEnabled,
    phone: phoneNote,
    support: support.state(),
    closing,
    remote: { on: !!remote, code: settings.remoteCode, urls: lanUrls(), error: remoteError, clients: remote?.clients() ?? 0 },
    saveError,
    startNote: startNotes.join(' '),
    version: app.getVersion(),
    quality: { set: settings.quality, used: quality(), cores, memGB: Math.round(memGB) },
    record: switchError ? { ...rec.state(), error: switchError } : rec.state(),
    update: { text: update.text, notice: update.notice, on: settings.autoUpdate, lastCheck: settings.lastUpdateCheck }
  }
}

/** 이 기기에서 PIN 을 안 넣은 원격 화면에 보낼 상태: 노트북이 편집 모드여도 운영 화면으로(안 그러면 고친 것이 저장된 줄 안다), 업데이트는 묻지 않게 */
const guestState = (s: State): State => ({ ...s, editMode: false, update: { ...s.update, notice: null } })

// 원격 지원: 현장에서 요청한 동안만 인터넷에 여는 보기·제안 전용 문. 조작되는 폰 원격 서버와는 따로다
const support = makeSupport({
  openTunnel: tunnelWith(join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'vendor'), 'cloudflared.exe')),
  appDir: join(__dirname, '../renderer'),
  docs: app.getPath('documents'),
  state: () => buildState(),
  show: () => engine.show,
  showRev: () => showRev,
  extra: async () => ({
    windows: release(),
    dmx_stats: enttec.stats,
    ports: await listPorts().catch(String),
    udmx_driver: await checkDriver().catch(String),
    error_log: (await readFile(errorFile, 'utf-8').catch(() => '')).slice(-64_000).split('\n').slice(-200)
  }),
  run: (cmds) => cmds.forEach((c) => { touchEdit(c); recording.cmd('원격 지원', c, () => runSend(c)) }),
  editOpen: () => edit.isOpen(Date.now()),
  log: logError,
  seen: (what, input) => rec.add('support', { what, input })
})
app.on('will-quit', () => support.stop())

// 화면에는 바뀌었을 때만 상태를 보낸다(간격은 화면 품질에 따라 33~100ms). 처음 상태는 화면이 준비되면 직접 가져간다(state:get).
let lastSent = ''
function sendState() {
  try {
    if (win || remote?.appClients()) {
      const state = buildState()
      const json = JSON.stringify(state)
      if (json !== lastSent) { win?.webContents.send('state', state); pushRemote('state', json, JSON.stringify(guestState(state))) }
      lastSent = json
    }
  } catch (err) { logError('화면 상태 전송', err) } // 여기서 멈추면 화면이 굳으므로 다음 번을 꼭 예약한다
  // 효과가 돌 때는 낮은 품질이어도 33ms 로 보낸다(100ms 면 빠른 깜빡임이 건너뛰어 끊겨 보임)
  const ms = PRESETS[quality()].stateMs
  setTimeout(sendState, engine.soundOn || engine.effectsRunning(Date.now()) ? Math.min(ms, 33) : ms)
}
sendState()

// 화면이 부르는 기능(window.bitgil). 노트북 창은 IPC로, 원격 전체 화면은 HTTP(/api/이름)로 같은 함수를 부른다.
const api: Record<string, (...a: any[]) => unknown> = {}
api.getShow = () => engine.show
api.getState = () => buildState()
api.listPorts = () => listPorts()
api.udmxDriverState = () => checkDriver()
// uDMX 드라이버 설치: 함께 담긴 Zadig 를 관리자 권한으로 연다(Windows 확인 창이 뜸). 편집 모드에서만.
// Zadig 는 관리자 권한 전용이라 일반 실행이 안 돼서 PowerShell Start-Process -Verb RunAs 로 연다(같은 폴더의 zadig.ini = WinUSB 기본)
api.udmxInstallDriver = () => {
  if (!edit.isOpen(Date.now())) return Promise.resolve('편집 모드에서만 할 수 있습니다')
  const dir = app.isPackaged ? join(process.resourcesPath, 'zadig') : join(app.getAppPath(), 'vendor', 'zadig')
  const q = (s: string) => `'${s.replace(/'/g, "''")}'` // PowerShell 작은따옴표 문자열(경로에 ' 가 있어도 안전하게)
  const ps = `Start-Process -FilePath ${q(join(dir, 'zadig-2.9.exe'))} -WorkingDirectory ${q(dir)} -Verb RunAs -Wait`
  return new Promise<string>((ok) => execFile(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err) => {
    udmx.recheckDriver()
    ok(err ? '드라이버 설치 창을 열지 못했습니다 (확인 창에서 [아니요]를 눌렀거나 파일이 없음)' : '')
  }))
}
// 편집 모드: PIN이 맞으면 연다('PIN 사용'이 꺼져 있으면 PIN 없이). PIN이 아직 없으면 처음 정한 PIN으로 연다.
api.unlock = (pin: string) => {
  if (!canUnlock(String(pin), settings)) return false
  edit.open(Date.now())
  return true
}
// 'PIN 사용' 켜기/끄기: 편집 모드에서만, 끌 때는 현재 PIN 확인
api.pinEnabled = (on: boolean, pin?: string) => {
  on = !!on
  const now = Date.now()
  if (!edit.isOpen(now) && !allowedInOperation({ t: 'pinEnabled', on }, engine.show)) return false
  if (!canSetPinEnabled(on, String(pin ?? ''), settings.pinHash)) return false
  edit.touch(now)
  saveSettings({ ...settings, pinEnabled: (settings.pinEnabled = on) })
  return true
}
api.setPin = (pin: string, current?: string) => {
  pin = String(pin)
  // PIN 바꾸기는 편집 모드에서 현재 PIN까지 맞아야 한다(처음 정할 때는 예외)
  if (!isPin(pin)) return false
  if (settings.pinHash && (!edit.isOpen(Date.now()) || !checkPin(String(current ?? ''), settings.pinHash))) return false
  if (!settings.pinHash) settings.pinEnabled = true // PIN 없이 꺼 둔 상태에서 새 PIN을 정하면 PIN 사용도 켠다
  saveSettings({ ...settings, pinHash: (settings.pinHash = hashPin(pin)) })
  edit.open(Date.now())
  return true
}
api.lock = () => { edit.close(); endFind() }

// 기존 콘솔(Mini Pearl 1024 Pro) 백업 파일: 편집 모드에서만. 결과 문구를 화면에 돌려준다.
const xhdFilter = [{ name: 'Mini Pearl 백업 (.XHD)', extensions: ['XHD', 'xhd'] }]
api.xhdImport = async () => {
  if (!edit.isOpen(Date.now()) || !win) return '편집 모드에서만 할 수 있습니다'
  const r = await dialog.showOpenDialog(win, { title: '콘솔 백업에서 씬 불러오기', filters: xhdFilter, properties: ['openFile'] })
  if (r.canceled || !r.filePaths[0]) return ''
  try {
    // 느린 USB 에서 읽는 동안 조명 신호가 멈추지 않게 기다리지 않는 읽기로(아래 파일 쓰기도 같음)
    const buf = await readFile(r.filePaths[0])
    // 파일 창이 떠 있는 동안 편집 모드가 닫혔을 수 있다
    if (!edit.isOpen(Date.now())) return '편집 모드가 닫혀 불러오지 않았습니다. 다시 열고 해 주세요'
    const scenes = xhdToScenes(buf, engine.show)
    const on = scenes.filter((s) => engine.faders[s.id] > 0)
    if (on.length) return `지금 켜져 있는 씬(${on.map((s) => sceneName(s.id)).join(', ')})이 들어 있어 불러오지 않았습니다. 실제 조명이 바로 바뀌므로 다른 씬으로 바꾼 뒤 불러와 주세요`
    const { replaced, added } = mergeScenes(engine.show, scenes)
    showChanged()
    return `불러왔습니다: 새 씬 ${added}개, 같은 번호라 값을 바꾼 씬 ${replaced}개 (이전 쇼는 백업 폴더에 있음)`
  } catch (err) { return `불러오지 못했습니다: ${err instanceof Error ? err.message : err}` }
}
api.xhdExport = async () => {
  if (!edit.isOpen(Date.now()) || !win) return '편집 모드에서만 할 수 있습니다'
  const src = await dialog.showOpenDialog(win, { title: '바탕이 될 콘솔 원본 백업 고르기 (원본은 바뀌지 않음)', filters: xhdFilter, properties: ['openFile'] })
  if (src.canceled || !src.filePaths[0]) return ''
  const base = src.filePaths[0]
  const dst = await dialog.showSaveDialog(win, { title: '내보낼 파일 이름', defaultPath: base.replace(/\.xhd$/i, '') + ' 빛길.XHD', filters: xhdFilter })
  if (dst.canceled || !dst.filePath) return ''
  if (dst.filePath.toLowerCase() === base.toLowerCase()) return '원본 백업은 그대로 두어야 합니다. 다른 이름으로 저장해 주세요'
  try {
    const { buf, written, skipped, unpatched } = scenesToXhd(await readFile(base), engine.show)
    await writeFile(dst.filePath + '.tmp', buf)
    await rename(dst.filePath + '.tmp', dst.filePath)
    return `내보냈습니다: 씬 ${written.length}개` +
      (skipped.length ? ` · 콘솔에 같은 자리(P페이지-페이더)가 없어 뺀 씬: ${skipped.join(', ')}` : '') +
      (unpatched ? ` · 콘솔 패치에 없는 채널 값 ${unpatched}개는 빠짐` : '')
  } catch (err) { return `내보내지 못했습니다: ${err instanceof Error ? err.message : err}` }
}

// 쇼 파일 옮기기(교회 노트북 ↔ 집 컴퓨터, USB): 편집 모드에서만
const showFilter = [{ name: '빛길 쇼 파일', extensions: ['json'] }]
api.showExport = async () => {
  if (!edit.isOpen(Date.now()) || !win) return '편집 모드에서만 할 수 있습니다'
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const when = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}` // 하루에 여러 번 내보내도 안 겹치게 시·분까지
  const dst = await dialog.showSaveDialog(win, { title: '쇼 파일 내보내기 (USB 등)', defaultPath: `빛길 쇼 ${when}.bitgil.json`, filters: showFilter })
  if (dst.canceled || !dst.filePath) return ''
  try {
    await writeFile(dst.filePath + '.tmp', JSON.stringify(engine.show, null, 2), 'utf-8')
    await rename(dst.filePath + '.tmp', dst.filePath)
    return `내보냈습니다: ${dst.filePath}`
  } catch (err) { return `내보내지 못했습니다: ${err instanceof Error ? err.message : err}` }
}
api.showImport = async () => {
  if (!edit.isOpen(Date.now()) || !win) return '편집 모드에서만 할 수 있습니다'
  const r = await dialog.showOpenDialog(win, { title: '쇼 파일 가져오기', filters: showFilter, properties: ['openFile'] })
  if (r.canceled || !r.filePaths[0]) return ''
  try {
    const show = openShow(await readFile(r.filePaths[0], 'utf-8'))
    if (!edit.isOpen(Date.now())) return '편집 모드가 닫혀 가져오지 않았습니다. 다시 열고 해 주세요'
    saveShowFile(showDir, show) // 지금 쇼는 백업 폴더로
  } catch (err) { return `가져오지 못했습니다: ${err instanceof Error ? err.message : err}` }
  return restart()
}
/** 씬·조명이 통째로 바뀌므로 엔진을 새로 만들도록 다시 켠다(옛 값·페이더가 섞이지 않게). app.exit 는 will-quit 가 없어 직접 지우고 닫음 */
function restart() {
  setAutoInstall(false)
  lastState.clear()
  rec.close()
  app.relaunch()
  app.exit(0)
  return ''
}
// 백업 되돌리기(편집 모드): 고른 백업을 쇼 파일로 쓰고 다시 켠다(가져오기와 같은 이유)
api.backupList = () => listBackups(showDir)
api.backupRestore = (name: string) => {
  if (!edit.isOpen(Date.now())) return '편집 모드에서만 할 수 있습니다'
  try { restoreBackup(showDir, String(name)) } catch (err) { return `되돌리지 못했습니다: ${err instanceof Error ? err.message : err}` }
  return restart()
}

api.startSupport = (problem: unknown, names: unknown) => support.start(problem, names)
api.stopSupport = () => support.stop()
api.supportUrl = () => support.url()
api.supportSay = (text: unknown) => support.say(text)
api.supportAnswer = (id: number, yes: unknown) => support.answer(id, yes)
api.supportSave = async (names: unknown) => {
  // 운영 모드에서도 열리는 창이라 빛길 창에 붙이지 않는다(붙이면 닫을 때까지 블랙아웃이 안 눌림)
  const dst = await dialog.showSaveDialog({ title: '진단 파일 저장', defaultPath: `빛길 진단 ${new Date().toLocaleDateString('sv')}.json`, filters: [{ name: '진단 파일', extensions: ['json'] }] })
  if (dst.canceled || !dst.filePath) return ''
  try {
    await writeFile(dst.filePath, await support.file(names === true), 'utf-8')
    return `저장했습니다: ${dst.filePath}`
  } catch (err) { return `저장하지 못했습니다: ${err instanceof Error ? err.message : err}` }
}

// 출력 중에 창을 닫으려 하면 화면 안에서 묻는다(창에 붙는 확인 창은 블랙아웃을 막는다). 답은 노트북에서만
api.closeAnswer = (yes: unknown) => { closing = false; if (yes === true) win?.destroy() }

/** 조작이 있으면 편집 모드 10분을 다시 센다. 마이크 값과 화면 알림은 저절로 오므로 빼고, PIN 안 넣은 기기의 조작에는 부르지 않는다 */
const touchEdit = (c: Command) => { if (c?.t !== 'soundLevel' && c?.t !== 'ui') edit.touch(Date.now()) }
let switchError = ''
/** 안 됐으면 이유(상세 기록에 남긴다. 화면은 보지 않는다) */
api.send = (c: Command) => { try { return runSend(c) } catch (err) { console.error(err); return err instanceof Error ? err.message : String(err) } }
/** 명령 하나 실행. 운영 모드라 막았으면 그 말을 돌려주고, 안 되면 오류를 던진다 */
function runSend(c: Command): string | void {
  const now = Date.now()
  if (!edit.isOpen(now) && !allowedInOperation(c, engine.show)) { console.warn('운영 모드라 막은 명령', c.t); return '운영 모드라 막음' }
  if (c.t === 'output') { if (connTest) finishConnTest(now); enttec.setEnabled(c.on); return keepAwake() }
  if (c.t === 'dmxTest') return startConnTest(c.secs)
  if (c.t === 'dmxType' && !['pro', 'open', 'udmx'].includes(c.type)) return
  if (c.t === 'dmxType') { setDmxType(c.type); return saveSettings({ ...settings, dmxType: (settings.dmxType = c.type) }) }
  if (c.t === 'dmxPort') { serial.setPreferred(c.path); return saveSettings({ ...settings, dmxPort: (settings.dmxPort = c.path) }) }
  if (c.t === 'remote') { setRemote(c.on); return saveSettings({ ...settings, remoteOn: (settings.remoteOn = c.on) }) }
  if (c.t === 'remoteNewCode') {
    saveSettings({ ...settings, remoteCode: (settings.remoteCode = String(randomInt(1_000_000)).padStart(6, '0')) })
    return setRemote(!!remote) // 다시 열어 옛 코드로 붙어 있던 폰 연결을 끊는다
  }
  if (c.t === 'resume') { if (c.on && resumeOffer) engine.restore(resumeOffer.state); resumeOffer = null; return }
  if (c.t === 'checkUpdate') return checkNow()
  if (c.t === 'updateChoice') { const skip = chooseUpdate(c.choice); if (skip) saveSettings({ ...settings, skipVersion: (settings.skipVersion = skip) }); return }
  if (c.t === 'record') {
    return void writeSwitch(ieumDir, !!c.on, '빛길').then(() => { switchError = '' }, (err) => {
      switchError = `로그 수집을 바꾸지 못했습니다: ${err instanceof Error ? err.message : err}`
      logError('로그 수집 바꾸기', err)
    })
  }
  if (c.t === 'ieumAuto') return saveSettings({ ...settings, ieumAuto: (settings.ieumAuto = !!c.on) })
  if (c.t === 'autoUpdate') { setAutoInstall(c.on); return saveSettings({ ...settings, autoUpdate: (settings.autoUpdate = c.on) }) }
  if (c.t === 'quality' && c.set !== 'auto' && !Object.hasOwn(PRESETS, c.set)) return
  if (c.t === 'quality') return saveSettings({ ...settings, quality: (settings.quality = c.set) })
  if (c.t === 'outputOnStart') return saveSettings({ ...settings, outputOnStart: (settings.outputOnStart = c.on) })
  if (runCommand(engine, c, Date.now()) === 'showChanged') showChanged()
  if (c.t === 'faderMode') saveSettings({ ...settings, faderMode: (settings.faderMode = engine.faderMode) })
}
ipcMain.handle('api', (_e, name: string, ...args: unknown[]) => recording.api('노트북', name, args, () => api[name]?.(...args)))
ipcMain.on('cmd', (_e, c: Command) => { touchEdit(c); recording.cmd('노트북', c, () => api.send(c)) })
// 원격 전체 화면에서 부를 때. 파일 고르기 창이 뜨는 기능·드라이버 설치는 노트북 앞에서만(원격에서는 창이 노트북에 떠서 아무도 못 봄)
const LOCAL_ONLY = ['udmxInstallDriver', 'xhdImport', 'xhdExport', 'showExport', 'showImport', 'backupRestore', 'startSupport', 'stopSupport', 'supportUrl', 'supportSay', 'supportAnswer', 'supportSave', 'closeAnswer']
// 이 기기에서 PIN 을 넣어야 부를 수 있는 기능
const PIN_ONLY = ['lock', 'listPorts', 'udmxDriverState', 'backupList']
function remoteApi(name: string, args: unknown[], trusted: boolean, from: string) {
  if (LOCAL_ONLY.includes(name)) return '이 기능은 빛길 노트북 화면에서만 할 수 있습니다'
  if (!Object.hasOwn(api, name)) throw new Error('없는 기능입니다')
  // 노트북이 편집 모드여도 이 기기에서 PIN을 넣지 않았으면 운영 모드 명령만
  const c = args[0] as Command
  const guestOk = name === 'send' ? c.t !== 'updateChoice' && c.t !== 'checkUpdate' && allowedInOperation(c, engine.show) : !PIN_ONLY.includes(name)
  if (!trusted && !guestOk) throw new Error('이 기기에서 PIN을 넣어 편집 모드를 열어야 할 수 있습니다')
  if (name === 'getState' && !trusted) return guestState(buildState())
  if (name === 'send' && trusted) touchEdit(c)
  const r = api[name](...args)
  if (name === 'send') phoneNote = { text: `${from}에서 조작`, at: Date.now() }
  if (name === 'unlock' && r === true) phoneNote = { text: `${from}에서 편집 모드 열림`, at: Date.now() }
  return r
}

app.whenReady().then(() => {
  startUpdater({ on: settings.autoUpdate, lastCheck: settings.lastUpdateCheck, skip: () => settings.skipVersion, checked: (day) => saveSettings({ ...settings, lastUpdateCheck: (settings.lastUpdateCheck = day) }) })
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    title: '빛길',
    backgroundColor: '#111318',
    // 창이 가려지거나 최소화돼도 타이머를 늦추지 않는다(소리 반응 값이 1초마다 와서 조명이 번쩍이지 않게)
    webPreferences: { preload: join(__dirname, '../preload/index.js'), backgroundThrottling: false }
  })
  win.removeMenu()
  keepAwake() // '시작할 때 바로 출력'이 켜져 있을 때
  // 출력 중에 창을 닫으면 한 번 물어본다. 묻는데 또 닫으면 화면이 멈춘 것일 수 있어 따로 뜨는 확인 창으로(출력 루프가 돌도록 기다리지 않는 창)
  let asked = false
  win.on('close', (e) => {
    if (!enttec.enabled || !win) return
    e.preventDefault()
    if (!closing) { closing = true; return }
    if (asked) return
    asked = true
    dialog.showMessageBox({
      type: 'warning', title: '빛길', message: '지금 조명으로 출력 중입니다.', detail: '빛길을 끄면 조명 신호가 끊깁니다. 그래도 끌까요?',
      buttons: ['끄기', '취소'], defaultId: 1, cancelId: 1, noLink: true
    }).then((r) => { asked = false; api.closeAnswer(r.response === 0) })
  })
  win.on('closed', () => (win = null))
  win.on('session-end', () => rec.close()) // 빛길을 켜 둔 채 Windows 를 끄면 will-quit 가 오지 않는다
  // 화면 부분만 죽으면(그래픽 오류·메모리 부족) 다시 불러온다. 켜자마자 또 죽으면 끝없이 되풀이하지 않게 10초에 한 번만
  let reloadedAt = 0
  win.webContents.on('render-process-gone', (_e, d) => {
    logError('화면 멈춤', d.reason)
    const wait = Math.max(0, reloadedAt + 10_000 - Date.now())
    setTimeout(() => { reloadedAt = Date.now(); win?.webContents.reload() }, wait)
  })
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
})

app.on('window-all-closed', () => app.quit())

app.on('will-quit', () => rec.close()) // 다른 정리보다 나중에

// 예상 못 한 오류는 로그에 남기고 계속 돈다(예배 중 꺼지지 않게).
// 파일 맨 끝에 두는 이유: 위쪽 시작 준비가 실패하면 Electron 기본 오류 창이 그대로 뜨게.
process.on('uncaughtException', (err) => logError('uncaughtException', err))
process.on('unhandledRejection', (err) => logError('unhandledRejection', err))
