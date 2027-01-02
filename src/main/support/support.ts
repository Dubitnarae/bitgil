import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Show } from '../../core/engine/types'
import type { State } from '../../renderer/src/api'
import { readyChecks } from '../../renderer/src/ready'
import { sendAppFile } from '../remote/files'
import { SUPPORT_BRIDGE } from './bridge'
import { makeProposal, PROPOSABLE, type Proposal } from './proposal'
import type { OpenTunnel, Tunnel } from './tunnel'

const SUPPORT_MS = 3600_000 // 한 번에 최대 1시간
const TRIES = 3
const RETRY_MS = 3000
const BODY_MAX = 64 * 1024
const OPEN_PROPOSALS = 5
const SHOW_MS = 1000 // 쇼 전체를 만들어 보내는 동안 조명 신호가 밀리므로 한 번 보낸 뒤 이만큼 쉰다
const LOOK_MS = 5000 // 포트·드라이버 확인은 PowerShell 을 띄우므로 결과를 이만큼 다시 쓴다
const STALE_MS = 600_000 // 받은 지 이보다 오래된 제안은 적용하지 않는다(예배 전에 받은 것을 예배 중에 누르지 않게)

export interface ChatItem {
  id: number
  who: '현장' | '원격 지원'
  text: string
  at: number
  proposal?: Pick<Proposal, 'title' | 'reason' | 'lines' | 'needsEdit'> & { status: 'open' | 'applied' | 'rejected' }
}
/** 화면에 보일 지원 상태. 링크(열쇠)는 넣지 않는다 — 폰 원격 화면으로도 가는 값이라서 */
export interface SupportState { stage: 'starting' | 'retrying' | 'on'; until: number; watching: boolean; names: boolean; chat: ChatItem[] }

interface Session {
  http: Server; key: string; names: boolean; until: number; timer: NodeJS.Timeout
  tunnel?: Tunnel; failed: number; seenAt: number; chat: ChatItem[]; waiting: Map<number, Proposal>
  shownAt: number
  /** 지원하는 동안 본 씬·순서 이름 → 번호. 이름을 바꾸거나 지워도 앞의 글에서 계속 가리게 */
  seen: Map<string, string>
}

/** 씬·순서 이름을 번호로 바꾼 쇼 */
export function maskShow(show: Show, names: boolean): Show {
  if (names) return show
  return {
    ...show, name: '',
    scenes: show.scenes.map((s) => ({ ...s, name: s.id })),
    ...(show.cuelist_name && { cuelist_name: '순서 목록' }),
    ...(show.other_cuelists && { other_cuelists: show.other_cuelists.map((o, i) => ({ ...o, name: `순서 목록 ${i + 2}` })) })
  }
}

/** 가릴 씬·순서 이름 → 번호. 숫자뿐인 이름을 바꾸면 글 속의 값까지 바뀌므로 그대로 둔다 */
function namesOf(show: Show): [string, string][] {
  const all: [string, string][] = [
    ...show.scenes.map((s): [string, string] => [s.name.trim(), s.id]),
    ...[show.cuelist_name, ...(show.other_cuelists ?? []).map((o) => o.name)].map((n): [string, string] => [(n ?? '').trim(), '순서 목록'])
  ]
  return all.filter(([n]) => n && !/^\d+$/.test(n))
}
type Clean = (text: string) => string
/** 글 속의 이름을 번호로 바꾸는 함수. seen = 지금 쇼에는 없는 옛 이름까지 */
function cleaner(show: Show, names: boolean, seen: Map<string, string> = new Map()): Clean {
  if (names) return (t) => t
  const known = [...new Map([...seen, ...namesOf(show)])].sort((a, b) => b[0].length - a[0].length)
  return (text) => known.reduce((t, [n, id]) => t.replaceAll(n, id), text)
}

/** 내보내면 안 되는 설정(폰 원격 접속 코드·주소)을 빼고, 글 속 이름을 가린 상태 */
function maskState(st: State, clean: Clean): State {
  return {
    ...st,
    remote: { ...st.remote, code: '(가림)', urls: [] },
    phone: { text: '', at: 0 }, // 이음길에서 누른 봉사자 이름이 들어 있다
    support: st.support && {
      ...st.support,
      chat: st.support.chat.map((c) => ({
        ...c, text: clean(c.text),
        ...(c.proposal && { proposal: { ...c.proposal, title: clean(c.proposal.title), reason: clean(c.proposal.reason), lines: c.proposal.lines.map(clean) } })
      }))
    }
  }
}

/** 글마다 바꾼 사본. JSON 글자 전체를 바꾸면 항목 이름이나 줄바꿈 표시까지 바뀌어 깨진다 */
const eachText = (v: unknown, f: Clean) => JSON.stringify(v, (_k, x) => (typeof x === 'string' ? f(x) : x))
const INNER_IP = /\b(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b/g

const digest = (t: string) => createHash('sha256').update(t).digest()
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * 원격 지원: 현장에서 요청한 동안만 인터넷 쪽에 여는 따로 된 문. 보기와 제안만 되고, 제안은 빛길 노트북에서 [적용]을 눌러야 실행된다.
 * 폰 원격 서버(조작 가능)는 인터넷에 잇지 않는다.
 */
export function makeSupport(opts: {
  openTunnel: OpenTunnel
  appDir: string
  state: () => State
  show: () => Show
  /** 쇼가 바뀔 때마다 커지는 번호 */
  showRev: () => number
  /** 진단에 더할 것(포트·드라이버·오류 로그) */
  extra: () => Promise<Record<string, unknown>>
  /** 승인된 명령 실행. 안 되면 오류를 던진다 */
  run: (cmds: Proposal['cmds']) => void
  editOpen: () => boolean
  log: (what: string, err: unknown) => void
  /** 원격 지원 쪽이 읽거나 부른 것, 거절한 것(상세 기록용) */
  seen?: (what: string, input?: unknown) => void
  /** 쇼 파일을 두는 문서 폴더. 경로에 사람 이름이 있을 수 있어 '문서'로 바꿔 보낸다 */
  docs: string
  retryMs?: number
}) {
  let now: Session | null = null
  let nextId = 1
  let look: Promise<Record<string, unknown>> | null = null
  const extra = () => (look ??= opts.extra().catch((e) => ({ error: String(e) })).finally(() => setTimeout(() => { look = null }, LOOK_MS)))
  /** 문서 폴더 경로·Windows 사용자 이름·내부 주소를 지운 JSON */
  const toJson = (v: unknown) => eachText(v, (t) => [opts.docs, opts.docs.replaceAll('\\', '/')]
    .reduce((x, d) => (d ? x.replaceAll(d, '문서') : x), t)
    .replace(/(Users[\\/]+)[^\\/"]+/gi, '$1○○').replace(INNER_IP, '(가림)'))
  const remember = (s: Session) => { for (const [n, id] of namesOf(opts.show())) s.seen.set(n, id) }

  const add = (s: Session, who: ChatItem['who'], text: unknown, proposal?: ChatItem['proposal']) => {
    const t = String(text ?? '').trim().slice(0, 1000)
    if (!t) throw new Error('글이 비었습니다')
    remember(s)
    const item: ChatItem = { id: nextId++, who, text: t, at: Date.now(), ...(proposal && { proposal }) }
    // 오래된 글부터 지우되 답을 기다리는 제안은 남긴다
    s.chat = [...s.chat.filter((c, i) => i >= s.chat.length - 99 || c.proposal?.status === 'open'), item]
    return item
  }

  async function report(names: boolean, seen?: Session['seen']) {
    const show = opts.show()
    const clean = cleaner(show, names, seen)
    const st = maskState(opts.state(), clean)
    const { frame, previewOut: _, ...state } = st
    const shown = maskShow(show, names)
    const more = JSON.parse(eachText(await extra(), clean))
    return {
      app: 'bitgil-support',
      at: new Date().toISOString(),
      ready: readyChecks(st, shown),
      dmx_nonzero: Object.fromEntries(frame.flatMap((v, i) => (v ? [[i + 1, v]] : []))),
      state,
      show: {
        fixtures: shown.fixtures, fixture_types: shown.fixture_types, groups: shown.groups, default_scene: shown.default_scene, cuelist: shown.cuelist,
        scenes: shown.scenes.map(({ values, thumb: _t, ...s }) => ({ ...s, fixtures: Object.keys(values).length }))
      },
      ...more,
      tools: [
        { name: 'say', input: { text: '현장 화면에 보일 글' } },
        { name: 'get_scene', input: { id: '씬 번호(값까지 모두)' } },
        { name: 'propose', input: { title: '제목', reason: '왜 필요한지', commands: ['아래 명령 1~10개'] }, commands: PROPOSABLE }
      ]
    }
  }

  function tool(s: Session, name: unknown, input: Record<string, unknown> | undefined): unknown {
    const show = opts.show()
    if (name === 'say') { add(s, '원격 지원', input?.text); return '보냈습니다' }
    if (name === 'get_scene') {
      const scene = maskShow(show, s.names).scenes.find((x) => x.id === input?.id)
      if (!scene) throw new Error('없는 씬입니다')
      return { ...scene, thumb: undefined }
    }
    if (name === 'propose') {
      if (s.waiting.size >= OPEN_PROPOSALS) throw new Error('답을 기다리는 제안이 많습니다. 현장에서 적용하거나 거절한 뒤 보내세요')
      const p = makeProposal(show, input)
      const item = add(s, '원격 지원', p.title, { title: p.title, reason: p.reason, lines: p.lines, needsEdit: p.needsEdit, status: 'open' })
      s.waiting.set(item.id, p)
      return { id: item.id, lines: p.lines.map(cleaner(show, s.names)), needs_edit_mode: p.needsEdit }
    }
    throw new Error('없는 도구입니다')
  }

  async function handle(s: Session, req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x')
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(toJson(body))
    }
    if (url.pathname !== '/support' && url.pathname !== '/live') {
      if (req.method !== 'GET') return reply(405, { error: '보기만 됩니다' })
      // 화면 파일은 공개 저장소의 프로그램 코드라 열쇠 없이 보낸다
      if (url.pathname !== '/bridge.js') return sendAppFile(opts.appDir, url.pathname, res)
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' })
      return void res.end(SUPPORT_BRIDGE)
    }
    const alive = () => now === s && Date.now() < s.until
    const given = (req.headers.authorization ?? '').replace(/^Bearer /, '')
    if (!alive() || !timingSafeEqual(digest(given), digest(s.key))) { opts.seen?.('열쇠가 맞지 않아 거절'); return reply(401, { error: '열쇠가 맞지 않거나 지원이 끝났습니다' }) }
    s.seenAt = Date.now()
    remember(s)
    try {
      if (req.method === 'GET' && url.pathname === '/live') {
        const rev = opts.showRev()
        // 못 받은 쇼는 화면이 0.5초 뒤 다시 달라고 한다
        const fresh = Number(url.searchParams.get('rev')) !== rev && Date.now() - s.shownAt >= SHOW_MS
        if (fresh) s.shownAt = Date.now()
        return reply(200, { state: maskState(opts.state(), cleaner(opts.show(), s.names, s.seen)), ...(fresh && { rev, show: maskShow(opts.show(), s.names) }) })
      }
      if (req.method === 'GET') { opts.seen?.('상태 읽음'); return reply(200, await report(s.names, s.seen)) }
      if (req.method !== 'POST' || url.pathname !== '/support') return reply(405, { error: '보기만 됩니다' })
      const parts: Buffer[] = []
      let size = 0
      for await (const part of req) {
        if ((size += part.length) > BODY_MAX) return reply(413, { error: '너무 깁니다' })
        parts.push(part)
      }
      const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
      if (!alive()) return reply(401, { error: '지원이 끝났습니다' }) // 글을 받는 사이에 끝났을 수 있다
      opts.seen?.(String(body?.tool), body?.input)
      reply(200, { result: tool(s, body?.tool, body?.input) })
    } catch (e) { reply(400, { error: message(e) }) }
  }

  function stop() {
    const s = now
    if (!s) return
    now = null
    clearTimeout(s.timer)
    s.tunnel?.close()
    s.http.close()
    s.http.closeAllConnections()
  }

  return {
    stop,
    state: (): SupportState | null => now && {
      stage: now.tunnel ? 'on' : now.failed ? 'retrying' : 'starting',
      until: now.until, watching: Date.now() - now.seenAt < 10_000, names: now.names, chat: now.chat
    },
    url: () => (now?.tunnel ? `${now.tunnel.url}/#${now.key}` : ''),
    /** 요청. 열릴 때까지 기다렸다가 오류 문구를 돌려준다(빈 값 = 됨) */
    async start(problem: unknown, names: unknown): Promise<string> {
      if (now) return '이미 원격 지원 중입니다'
      const http = createServer((req, res) => void handle(s, req, res).catch((e) => { opts.log('원격 지원', e); res.destroy() }))
      const s: Session = {
        http, key: randomBytes(32).toString('base64url'), names: names === true, until: Date.now() + SUPPORT_MS,
        timer: setTimeout(() => { if (now === s) stop() }, SUPPORT_MS), failed: 0, seenAt: 0, chat: [], waiting: new Map(), shownAt: 0, seen: new Map()
      }
      now = s
      try {
        add(s, '현장', String(problem ?? '').slice(0, 300))
        // 여는 사이에 끝내면 listening 은 오지 않고 close 만 온다
        await new Promise<void>((done, fail) => http.once('error', fail).once('close', done).listen(0, '127.0.0.1', done))
        if (now !== s) return ''
        const { port } = http.address() as AddressInfo
        while (!s.tunnel) {
          try {
            const tunnel = await opts.openTunnel(port, () => { if (now === s) { opts.log('원격 지원', '인터넷 연결이 끊김'); stop() } })
            if (now !== s) { tunnel.close(); return '' } // 여는 사이에 끝냈으면 바로 닫는다
            s.tunnel = tunnel
          } catch (e) {
            if (now !== s) return ''
            opts.log('원격 지원 열기', e)
            if (++s.failed >= TRIES) throw e
            await new Promise((r) => setTimeout(r, opts.retryMs ?? RETRY_MS))
            if (now !== s) return ''
          }
        }
        return ''
      } catch (e) {
        if (now === s) stop()
        return `원격 지원을 열지 못했습니다. 인터넷을 확인하고 다시 눌러 주세요. 계속 안 되면 [진단 파일 저장]으로 만든 파일을 보내 주세요. (${message(e)})`
      }
    },
    /** 현장에서 쓴 글 */
    say(text: unknown): string {
      if (!now) return '원격 지원 중이 아닙니다'
      try { add(now, '현장', text); return '' } catch (e) { return message(e) }
    },
    /** 제안에 답하기(빛길 노트북에서만). 빈 값 = 됨 */
    answer(id: number, yes: unknown): string {
      const p = now?.waiting.get(id)
      if (!now || !p) return '이미 끝난 제안입니다'
      if (yes === true) {
        if (Date.now() - (now.chat.find((c) => c.id === id)?.at ?? 0) > STALE_MS) return '10분이 지난 제안입니다. 거절하고 다시 받아 주세요'
        if (p.needsEdit && !opts.editOpen()) return '편집 모드를 연 뒤 적용해 주세요'
        try {
          // 제안 뒤에 값이 바뀌었으면 화면에 보인 '전 → 후'가 틀린 말이 된다
          if (makeProposal(opts.show(), { ...p, commands: p.cmds }).lines.join() !== p.lines.join()) return '그사이 값이 바뀌었습니다. 거절하고 다시 받아 주세요'
          opts.run(p.cmds)
        } catch (e) { return `적용하지 못했습니다: ${message(e)}${p.cmds.length > 1 ? ' (일부는 이미 적용됐을 수 있습니다)' : ''}` }
      }
      const status = yes === true ? 'applied' : 'rejected'
      now.chat = now.chat.map((c) => (c.id === id && c.proposal ? { ...c, proposal: { ...c.proposal, status } } : c))
      now.waiting.delete(id)
      return ''
    },
    /** 링크를 못 열 때 대신 보낼 진단 파일 내용 */
    file: async (names: boolean) => toJson(await report(names))
  }
}
