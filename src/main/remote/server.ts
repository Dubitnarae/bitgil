import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createHash, timingSafeEqual } from 'node:crypto'
import { BRIDGE, PAGE } from './page'
import { sendAppFile } from './files'

/** 폰에 보여줄 상태 */
export interface PhoneState {
  scene: string // 지금 나가는 씬 이름
  cue: number // 순서 목록 위치(-1 = 시작 전)
  total: number
  next: string // 다음 줄 씬 이름, 없으면 ''
  prev: string // 이전 줄 씬 이름, 없으면 ''
  list: { name: string; fade: number }[] // 순서 목록(보기만)
  listName?: string // 지금 쓰는 순서 목록 이름
  blackout: boolean
  master: number
  fading: boolean
  output: boolean // 실제 장비로 나가는 중
  auto?: number // 자동 진행 중이면 다음 줄까지 남은 초(노트북 시계로 계산), 아니면 없음
  lost?: string // 출력을 켜 뒀는데 장비와 끊김(이유), 아니면 없음
  thumb?: string // 지금 씬 그림 주소 뒷부분(id=…&v=…), 그림 없으면 없음. 그림은 GET /thumb 로 따로(상태가 무거워지지 않게)
  edit: boolean // 편집 모드 열림(폰 설정 모드를 쓸 수 있음)
  pinOff?: boolean // 'PIN 사용'이 꺼짐 → 폰도 PIN 없이 설정 모드를 연다
  setup?: PhoneSetup // 편집 모드일 때만
}

/** 폰 설정 모드에 보낼 조명 정보(편집 모드일 때만) */
export interface PhoneSetup {
  find: string | null
  chTest: { ch: number; value: number } | null
  fixtures: { id: string; type: string; address: number; count: number; verified: boolean; batten: string; direction: string; position: { x: number; y: number; z: number }; aim: { x: number; y: number; z: number } | null; clash: string[] }[]
}

/** 폰에서 오는 명령 */
export type PhoneCmd = { c: 'next' } | { c: 'prev' } | { c: 'default' } | { c: 'blackout'; on: boolean } | { c: 'master'; value: number } | { c: 'autoStop' }

export const REMOTE_PORT = 8130
/** 이음길에 내주는 화면(이 컴퓨터 안에서만). 늘 같아야 그 화면의 설정(터치 크기, 따라하기 닫음)이 남는다 */
export const IEUM_PORT = 8131

/** PIN 을 확인하는 기능(틀린 횟수를 센다) */
const PIN_CALLS = ['unlock', 'setPin', 'pinEnabled']
/** 받지 않는 화면에 쌓아 둘 수 있는 양. 넘으면 끊는다(살아 있는 화면이면 저절로 다시 붙는다) */
const STUCK_BYTES = 4_000_000

/** 코드를 5번 틀리면 1분 동안 맞는 코드도 받지 않는다(같은 Wi-Fi 누군가가 코드를 하나씩 맞춰 보는 것 막기) */
export class Lockout {
  constructor(private max = 5) {}
  private fails = 0
  private until = 0
  locked(now: number): boolean { return now < this.until }
  check(ok: boolean, now: number): boolean {
    if (now < this.until) return false
    if (ok) { this.fails = 0; return true }
    if (++this.fails >= this.max) { this.fails = 0; this.until = now + 60_000 }
    return false
  }
}

const digest = (t: string) => createHash('sha256').update(t).digest()
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b))
const put = (r: ServerResponse, text: string) => { if (r.writableLength > STUCK_BYTES) r.destroy(); else r.write(text) }
const event = (name: string, json: string) => `event: ${name}\ndata: ${json}\n\n`

/** 이 노트북의 같은 Wi-Fi 주소들(폰 주소창에 칠 것) */
let lan = { at: -Infinity, urls: [] as string[] }
/** 화면 상태를 보낼 때마다 부르는데 주소 묻기가 5ms쯤 걸려 5초 동안 기억한다 */
export function lanUrls(): string[] {
  if (performance.now() - lan.at > 5000) lan = { at: performance.now(), urls: readUrls() }
  return lan.urls
}
function readUrls(): string[] {
  return Object.values(networkInterfaces()).flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')) // 169.254 = 연결 안 된 자동 주소
    .map((n) => `http://${n!.address}:${REMOTE_PORT}`)
}

/**
 * 폰 원격 서버. 폰 화면(GET /), 상태 실시간 보내기(GET /events, SSE), 버튼 명령(POST /cmd).
 * 모든 요청은 ?code=원격 접속 코드 가 맞아야 한다(화면 HTML만 예외). 틀리면 401, 여러 번 틀려 잠긴 동안에는 429.
 */
export function startRemote(opts: {
  code: () => string
  state: () => PhoneState
  run: (c: PhoneCmd, ip: string) => void
  /** 폰 설정 모드: PIN 이 맞으면 편집 모드를 연다 */
  unlock: (pin: string, ip: string) => boolean
  /** 폰 설정 모드 명령(JSON). 오류 문구를 돌려준다(빈 값 = 됨) */
  setup: (cmd: unknown, ip: string) => string
  /** 노트북 편집 모드가 열려 있는지(닫히면 PIN을 넣었던 기기 목록을 비운다) */
  editOpen: () => boolean
  /** 원격 전체 화면: 빛길 화면 파일 폴더(out/renderer)와, 화면이 부르는 기능(window.bitgil 의 이름 → 결과) */
  appDir: string
  api: (name: string, args: unknown[], trusted: boolean, ip: string) => unknown
  /** 씬 그림(JPEG data URL), 없으면 undefined */
  thumb?: (id: string) => string | undefined
  onError: (msg: string) => void
  /** 붙음·끊김과 거절(상세 기록용). 넣은 코드·PIN 은 넘기지 않는다 */
  seen?: (ip: string, what: string) => void
  /** 안 적으면 같은 Wi-Fi 에서 붙을 수 있는 8130. 적은 포트를 다른 프로그램이 쓰고 있으면 빈 포트로 연다 */
  port?: number
  host?: string
}) {
  // 코드도 PIN도 5번 틀리면 1분 잠김. 접속 IP별로 센다(한 기기가 틀려도 다른 폰은 안 잠김)
  // shortcut: IP 목록을 지우지 않는다(같은 Wi-Fi 기기 수만큼만 생김), 인터넷에 열게 되면 정리 필요
  const codeLocks = new Map<string, Lockout>()
  const pinLocks = new Map<string, Lockout>()
  const lockOf = (m: Map<string, Lockout>, ip: string) => { const l = m.get(ip) ?? new Lockout(); m.set(ip, l); return l }
  // 주소를 바꿔 가며 맞춰 보는 것은 합쳐서 막는다. 맞는 코드로 들어온 적 있는 기기는 여기에 걸리지 않는다
  const known = new Set<string>()
  const strangers = new Lockout(30)
  const allPins = new Lockout(30)
  const clients = new Set<ServerResponse>()
  const appClients = new Map<ServerResponse, string>() // 전체 화면 → 접속 IP
  /** 접속 코드 검사. 답 번호(0 = 맞음) */
  const refuse = (ip: string, given: string): 0 | 401 | 429 => {
    // 이음길 화면(이 컴퓨터 안)의 코드는 길고 무작위라 맞춰 볼 수 없다. 잠그면 같은 컴퓨터의 다른 프로그램 때문에 막힐 뿐
    if (opts.host === '127.0.0.1') return same(given, opts.code()) ? 0 : 401
    const l = lockOf(codeLocks, ip), now = Date.now()
    if (l.locked(now) || (!known.has(ip) && strangers.locked(now))) return 429
    if (!given) return 401 // 브라우저가 저절로 찾는 아이콘 등: 맞춰 보는 것이 아니라 세지 않는다
    const ok = l.check(same(given, opts.code()), now)
    if (ok) known.add(ip)
    else if (!known.has(ip)) strangers.check(false, now)
    return ok ? 0 : 401
  }
  /** PIN 검사. 잠긴 동안에는 ask 를 부르지도 않는다(부르면 맞는 PIN일 때 거절하면서도 편집 모드가 열려 버림) */
  const pinOk = async (ip: string, ask: () => unknown) => {
    const l = lockOf(pinLocks, ip), now = Date.now()
    if (l.locked(now) || allPins.locked(now)) { opts.seen?.(ip, 'PIN 잠김'); return false }
    const ok = (await ask()) === true
    if (!ok) allPins.check(false, now)
    return l.check(ok, now)
  }
  // 이번 편집 모드에서 직접 PIN을 넣은 기기(IP). 노트북이 편집 모드를 열었다고 폰까지 열리면 안 된다
  const trustedIps = new Set<string>()
  const trusted = (ip: string) => opts.editOpen() && trustedIps.has(ip)
  const server = createServer((req, res) => {
    const ip = req.socket.remoteAddress ?? ''
    let url: URL
    try { url = new URL(req.url ?? '/', 'http://x') } catch { res.writeHead(400); return res.end() }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(PAGE)
    }
    // 원격 전체 화면: 노트북과 같은 화면 파일을 그대로 보낸다(코드 없이 — 공개 저장소의 프로그램 코드일 뿐, 조작은 아래 /api 에서 코드 검사)
    if (req.method === 'GET' && url.pathname === '/app') {
      res.writeHead(302, { Location: '/app/' + url.search })
      return res.end()
    }
    if (req.method === 'GET' && url.pathname === '/app/bridge.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      return res.end(BRIDGE)
    }
    if (req.method === 'GET' && url.pathname.startsWith('/app/')) {
      void sendAppFile(opts.appDir, url.pathname.slice(4), res)
      return
    }
    const refused = refuse(ip, url.searchParams.get('code') ?? '')
    if (refused) {
      opts.seen?.(ip, refused === 429 ? '접속 코드 잠김' : url.searchParams.get('code') ? '접속 코드 틀림' : '접속 코드 없음')
      res.writeHead(refused)
      return res.end()
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      clients.add(res)
      opts.seen?.(ip, '폰 화면 붙음')
      req.on('close', () => { clients.delete(res); opts.seen?.(ip, '폰 화면 끊김') })
      return res.write(`data: ${JSON.stringify(opts.state())}\n\n`)
    }
    if (req.method === 'POST' && url.pathname === '/cmd') {
      const c = url.searchParams.get('c')
      const raw = url.searchParams.get('v')
      const v = Number(raw)
      // 확인 창을 읽는 사이 순서가 넘어갔으면 물어본 씬이 아닌 다른 씬이 켜지므로 하지 않는다
      const at = url.searchParams.get('at')
      if ((c === 'next' || c === 'prev') && at !== null) {
        const s = opts.state()
        if (Number(at) !== s.cue || url.searchParams.get('name') !== s[c]) { opts.seen?.(ip, `[${c}] 그사이 순서가 바뀌어 안 함`); res.writeHead(409); return res.end() }
      }
      if (c === 'next' || c === 'prev' || c === 'default' || c === 'autoStop') opts.run({ c }, ip)
      else if (c === 'blackout') opts.run({ c, on: url.searchParams.get('on') === '1' }, ip)
      else if (c === 'master' && raw && Number.isFinite(v)) opts.run({ c, value: Math.max(0, Math.min(1, v / 100)) }, ip)
      else { res.writeHead(400); return res.end() }
      res.writeHead(204)
      return res.end()
    }
    if (req.method === 'GET' && url.pathname === '/thumb') {
      const t = opts.thumb?.(url.searchParams.get('id') ?? '')
      if (!t) { res.writeHead(404); return res.end() }
      // 주소에 그림 판(v)이 들어 있어서 오래 기억해도 된다
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' })
      return res.end(Buffer.from(t.slice(t.indexOf(',') + 1), 'base64'))
    }
    if (req.method === 'GET' && url.pathname === '/app-events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      appClients.set(res, ip)
      opts.seen?.(ip, '전체 화면 붙음')
      req.on('close', () => { appClients.delete(res); opts.seen?.(ip, '전체 화면 끊김') })
      // 끊긴 사이에 바뀐 것을 모르고 옛 쇼·상태를 계속 보여 주지 않게, 붙을 때마다 지금 것을 보낸다
      return res.write(event('show', JSON.stringify(opts.api('getShow', [], trusted(ip), ip))) + event('state', JSON.stringify(opts.api('getState', [], trusted(ip), ip))))
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5)
      let body = ''
      req.setEncoding('utf8') // 조각 경계에 걸친 한글이 깨지지 않게
      req.on('data', (d) => { body += d; if (body.length > 2_000_000) req.destroy() }) // 쇼 전체를 고치는 명령도 있어 넉넉히
      req.on('end', async () => {
        let out: unknown
        try {
          const args = JSON.parse(body || '[]')
          if (!Array.isArray(args)) throw new Error()
          // 'PIN 사용' 켜기는 PIN 을 묻지 않는다. 틀린 횟수를 지우는 데 쓰이지 않게 잠금과 따로 둔다
          if (name === 'pinEnabled' && args[0]) out = trusted(ip) && await opts.api(name, args, true, ip)
          else if (PIN_CALLS.includes(name)) {
            out = await pinOk(ip, () => opts.api(name, args, trusted(ip), ip))
            if (out === true && name !== 'pinEnabled') trustedIps.add(ip)
          } else out = await opts.api(name, args, trusted(ip), ip)
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
          return res.end(err instanceof Error ? err.message : '요청 형식이 이상합니다')
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(out ?? null))
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/unlock') {
      void pinOk(ip, () => opts.unlock(url.searchParams.get('pin') ?? '', ip)).then((ok) => {
        if (ok) trustedIps.add(ip)
        res.writeHead(ok ? 204 : 403)
        res.end()
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/setup') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (d) => { body += d; if (body.length > 10_000) req.destroy() })
      req.on('end', () => {
        let err: string
        if (!trusted(ip)) err = '이 폰에서 PIN을 넣어 설정 모드를 열어 주세요'
        else try { err = opts.setup(JSON.parse(body), ip) } catch { err = '명령 형식이 이상합니다' }
        res.writeHead(err ? 400 : 204, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(err)
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  let retried = false
  server.on('error', (err: NodeJS.ErrnoException) => {
    // EACCES = Windows 가 그 포트를 따로 잡아 둔 경우
    if (/^(EADDRINUSE|EACCES)$/.test(err.code ?? '') && opts.port && !retried) { retried = true; return void server.listen(0, opts.host) }
    opts.onError(err.code === 'EADDRINUSE' ? `${REMOTE_PORT}번 포트를 다른 프로그램이 쓰고 있습니다` : String(err.message))
  })
  const port = new Promise<number>((ok) => server.once('listening', () => ok((server.address() as AddressInfo).port)))
  server.listen(opts.port ?? REMOTE_PORT, opts.host ?? '0.0.0.0')

  // 상태가 바뀌었을 때만 폰에 보낸다(초당 최대 4번). 조용해도 5초마다 보내, 노트북이 잠들면 화면이 끊긴 것을 알게 한다.
  let last = ''
  let ticks = 0
  const timer = setInterval(() => {
    if (!opts.editOpen()) trustedIps.clear()
    const json = JSON.stringify(opts.state())
    if (json !== last || ticks % 20 === 19) for (const r of clients) put(r, `data: ${json}\n\n`)
    if (++ticks % 20 === 0) for (const r of appClients.keys()) put(r, event('ping', '1'))
    last = json
  }, 250)

  return {
    /** 열린 포트. 열지 못하면 답이 없다(이유는 onError) */
    port,
    clients: () => clients.size + appClients.size,
    /** 원격 전체 화면에 보내기(name = 'state' | 'show', 바뀐 것만 부를 것). guest = 이 기기에서 PIN 을 안 넣은 화면에 보낼 것 */
    push(name: string, json: string, guest = json) { for (const [r, ip] of appClients) put(r, event(name, trusted(ip) ? json : guest)) },
    appClients: () => appClients.size,
    close() {
      clearInterval(timer)
      server.close()
      server.closeAllConnections()
    }
  }
}
