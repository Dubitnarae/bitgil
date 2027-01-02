// 이음 창구: 이음길(방송실 통합 관제)이 상태를 읽고 정해 둔 동작만 부르는 문. 이 컴퓨터 안에서만 열린다.
// 규격의 기준은 이음길 저장소의 docs/MODULES.md. 창구가 고장 나도 조명 출력은 그대로 돈다.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

const ID = 'bitgil'
const BODY = 64 * 1024

export interface IeumBy { name: string; role: 'admin' | 'volunteer' | 'viewer'; how: 'button' | 'ask' | 'auto' }
export type IeumResult = { ok: true; text: string; already?: boolean } | { ok: false; need: 'no'; text: string }
export interface IeumAction {
  id: string
  label: string
  /** 이음길 시간표가 사람 없이 실행해도 되는지 */
  auto: boolean
  /** 누르면 이 글로 한 번 더 묻는다 */
  confirm?: string
  /** 지금 누를 수 없는 이유 */
  blocked?: string
  /** 이미 그 상태 */
  done?: boolean
  params?: { id: string; label: string; type: 'choice'; options: { value: string; label: string }[] }[]
}
export interface IeumStatus {
  level: 'ok' | 'warn' | 'bad'
  headline: string
  detail: string
  metrics: { id: string; label: string; value: string; bar?: number }[]
  alerts: { id: string; level: 'warn' | 'bad'; text: string; at: number }[]
  actions: IeumAction[]
}

export const no = (text: string): IeumResult => ({ ok: false, need: 'no', text })

function byOf(raw: unknown): IeumBy | undefined {
  const { name, role, how } = (raw ?? {}) as Partial<IeumBy>
  if (typeof name !== 'string' || !['admin', 'volunteer', 'viewer'].includes(role!) || !['button', 'ask', 'auto'].includes(how!)) return
  return { name: name.replace(/\p{C}/gu, '').slice(0, 40), role: role!, how: how! }
}

export async function openGate(o: {
  /** 연결 카드를 두는 폴더 */
  folder: string
  version: string
  /** 이음길이 [빛길 켜기]로 실행할 파일. 설치한 프로그램이 아니면 빈 글 */
  exe: string
  /** 이음길 안에서 열 화면 주소 */
  ui: string
  status: () => IeumStatus
  run: (action: string, params: Record<string, unknown>, by: IeumBy) => IeumResult
  fail: (err: unknown) => void
  /** 부른 동작과 답, 거절한 요청(상세 기록용) */
  seen?: (what: unknown) => void
}) {
  const token = randomBytes(32).toString('base64url')
  const right = Buffer.from(`Bearer ${token}`)
  const allowed = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers.authorization ?? '')
    return given.length === right.length && timingSafeEqual(given, right)
  }

  /** 글이 너무 길면 undefined */
  async function runBody(req: IncomingMessage) {
    const parts: Buffer[] = []
    let size = 0
    for await (const part of req) {
      parts.push(part)
      if ((size += part.length) > BODY) return
    }
    const { action, params, by } = JSON.parse(Buffer.concat(parts).toString('utf-8')) ?? {}
    const result = decide(action, params, by)
    o.seen?.({ action, params, by, result })
    return result
  }
  function decide(action: unknown, params: unknown, rawBy: unknown): IeumResult {
    const by = byOf(rawBy)
    const found = o.status().actions.find((a) => a.id === action)
    if (!found || !by) return no('모르는 동작입니다.')
    if (by.role === 'viewer') return no('보기만 할 수 있는 역할입니다.')
    if (by.how === 'auto' && !found.auto) return no('사람이 눌러야 하는 동작입니다.')
    if (found.blocked) return no(found.blocked)
    return o.run(found.id, params && typeof params === 'object' ? (params as Record<string, unknown>) : {}, by)
  }

  async function answer(req: IncomingMessage, res: ServerResponse) {
    const reply = (code: number, body: unknown) => {
      if (code !== 200) o.seen?.({ refused: code, ...(body as object) })
      // 413: 다 읽지 않은 긴 글이 이어서 오지 않게 연결을 닫는다
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...(code === 413 && { Connection: 'close' }) })
      res.end(JSON.stringify(body))
    }
    // 브라우저의 웹페이지가 보낸 것(Origin)과, 남의 이름 주소가 이 컴퓨터를 가리키게 꾸민 것(Host)은 받지 않는다
    if (req.headers.origin !== undefined || req.headers.host !== host) return reply(403, { error: '이음길만 쓰는 창구입니다' })
    if (!allowed(req)) return reply(401, { error: '열쇠가 맞지 않습니다' })
    try {
      const what = `${req.method} ${new URL(req.url!, 'http://x').pathname}`
      if (what === 'GET /ieum/v1/status') return reply(200, o.status())
      if (what === 'GET /ieum/v1/journal') return reply(200, []) // 빛길은 예배 요약에 넣을 기록을 따로 남기지 않는다
      if (what !== 'POST /ieum/v1/run') return reply(404, { error: '없는 주소입니다' })
      const result = await runBody(req)
      if (result) reply(200, result)
      else reply(413, { error: '너무 깁니다' })
    } catch (err) {
      reply(400, { error: err instanceof Error ? err.message : String(err) })
    }
  }

  const http = createServer((req, res) => void answer(req, res))
  http.on('error', o.fail)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const host = `127.0.0.1:${(http.address() as AddressInfo).port}`

  let again: NodeJS.Timeout | undefined
  let failed = false
  /** 이음길이 읽는 중에 반쪽 파일이 보이지 않게 다른 이름으로 쓴 뒤 바꾼다. 누가 카드를 열고 있으면 바꾸기가 실패하므로 켤 때는 될 때까지 다시 한다 */
  function card(on: boolean) {
    const live = on ? { url: `http://${host}`, token, ui: o.ui, pid: process.pid } : { url: '', token: '', pid: 0 }
    const body = { ieum: 1, id: ID, name: '빛길', version: o.version, exe: o.exe, ...live, at: Date.now() }
    try {
      mkdirSync(o.folder, { recursive: true })
      const file = join(o.folder, `${ID}.json`)
      writeFileSync(`${file}.tmp`, JSON.stringify(body), 'utf-8')
      renameSync(`${file}.tmp`, file)
    } catch (err) {
      if (!failed) o.fail(err) // 계속 안 될 때 기록이 쌓이지 않게
      failed = true
      if (on) again = setTimeout(() => card(true), 1500).unref()
    }
  }
  card(true)

  return {
    close() {
      clearTimeout(again)
      card(false) // 지우지 않는다. 이음길이 exe 로 [빛길 켜기] 버튼을 만든다
      http.close()
      http.closeAllConnections()
    }
  }
}
