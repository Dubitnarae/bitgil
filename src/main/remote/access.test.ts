import { request } from 'node:http'
import { connect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { BRIDGE, PAGE } from './page'
import { startRemote, type PhoneState } from './server'

const st: PhoneState = { scene: '', cue: 0, total: 3, next: '솔로', prev: '', list: [], blackout: false, master: 1, fading: false, output: false, edit: true }
const calls: unknown[][] = []
let r: ReturnType<typeof startRemote> | undefined
const start = async (o: Partial<Parameters<typeof startRemote>[0]> = {}) => {
  calls.length = 0
  r = startRemote({
    code: () => '123456', state: () => st, run: (c) => { calls.push(['run', c.c]) }, unlock: (p) => p === '1234', setup: () => '', editOpen: () => true,
    appDir: '.', api: (name, args, trusted) => { calls.push([name, ...args, trusted]); return name === 'unlock' ? args[0] === '1234' : name === 'getState' ? { trusted } : true },
    onError: (m) => { throw new Error(m) }, port: 0, ...o
  })
  return r.port
}
afterEach(() => r?.close())

/** 보내는 쪽 주소를 정해 다른 기기인 척한다(127.x.x.x 는 모두 이 컴퓨터) */
const ask = (port: number, path: string, from = '127.0.0.1', body?: Buffer[]) => new Promise<{ status: number; text: string }>((ok, fail) => {
  const q = request({ host: '127.0.0.1', port, localAddress: from, method: body || !path.startsWith('/x') ? 'POST' : 'GET', path, agent: false }, (res) => {
    let text = ''
    res.setEncoding('utf8').on('data', (d) => { text += d }).on('end', () => ok({ status: res.statusCode!, text }))
  }).on('error', fail)
  void (async () => { for (const b of body ?? []) { q.write(b); await new Promise((d) => setTimeout(d, 30)) } q.end() })()
})
const api = (port: number, name: string, args: unknown[], from?: string) => ask(port, `/api/${name}?code=123456`, from, [Buffer.from(JSON.stringify(args))])

describe('원격 접속 코드와 PIN', () => {
  it('한 기기가 잠겨도 다른 기기는 된다. 잠긴 동안은 429, 틀린 코드는 401', async () => {
    const port = await start()
    for (let i = 0; i < 5; i++) expect((await ask(port, '/x?code=000000', '127.0.0.2')).status).toBe(401)
    expect((await ask(port, '/x?code=123456', '127.0.0.2')).status).toBe(429)
    expect((await ask(port, '/cmd?code=123456&c=blackout&on=1')).status).toBe(204)
  })
  it('코드 없는 요청은 세지 않는다', async () => {
    const port = await start()
    for (let i = 0; i < 8; i++) expect((await ask(port, '/x')).status).toBe(401)
    expect((await ask(port, '/cmd?code=123456&c=default')).status).toBe(204)
  })
  it('여러 주소에서 틀려도 합쳐서 잠기고, 들어온 적 있는 기기는 계속 된다', async () => {
    const port = await start()
    expect((await ask(port, '/cmd?code=123456&c=default')).status).toBe(204)
    for (let n = 0; n < 30; n++) await ask(port, '/x?code=000000', `127.0.1.${1 + (n % 10)}`)
    expect((await ask(port, '/x?code=123456', '127.0.2.1')).status).toBe(429)
    expect((await ask(port, '/cmd?code=123456&c=default')).status).toBe(204)
  })
  it('이 컴퓨터 안 화면(이음길)은 코드로 잠기지 않는다', async () => {
    const port = await start({ host: '127.0.0.1' })
    for (let i = 0; i < 8; i++) expect((await ask(port, '/x?code=0')).status).toBe(401)
    expect((await ask(port, '/cmd?code=123456&c=default')).status).toBe(204)
  })
  it("'PIN 사용' 켜기는 PIN 넣은 기기만, 틀린 횟수에 영향 없음", async () => {
    const port = await start()
    for (let i = 0; i < 5; i++) {
      expect((await api(port, 'unlock', ['0000'])).text).toBe('false')
      expect((await api(port, 'pinEnabled', [1])).text).toBe('false')
    }
    expect((await api(port, 'unlock', ['1234'])).text).toBe('false')
    expect((await api(port, 'unlock', ['1234'], '127.0.0.3')).text).toBe('true')
    expect((await api(port, 'pinEnabled', [true], '127.0.0.3')).text).toBe('true')
  })
  it('글자 수만 같은 다른 글자 코드와 이상한 주소에도 답한다', async () => {
    const port = await start()
    expect((await ask(port, '/x?code=' + encodeURIComponent('가가가가가가'))).status).toBe(401)
    const text = await new Promise<string>((ok) => { let t = ''; const c = connect(port, '127.0.0.1', () => c.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')); c.on('data', (d) => { t += d }).on('close', () => ok(t)) })
    expect(text).toMatch(/^HTTP\/1\.1 400/)
  })
})

describe('원격 화면', () => {
  it('나눠서 도착한 한글이 깨지지 않는다', async () => {
    const port = await start()
    const b = Buffer.from('["가나다"]')
    await ask(port, '/api/send?code=123456', undefined, [b.subarray(0, 3), b.subarray(3, 7), b.subarray(7)])
    expect(calls).toEqual([['send', '가나다', false]])
  })
  it('물어본 씬이 아니면 넘기지 않는다', async () => {
    const port = await start()
    const next = (q: string) => ask(port, '/cmd?code=123456&c=next' + q).then((x) => x.status)
    const name = '&name=' + encodeURIComponent('솔로')
    expect([await next('&at=1' + name), await next('&at=0&name=x'), await next('&at=0' + name)]).toEqual([409, 409, 204])
    expect(calls).toEqual([['run', 'next']])
  })
  it('붙자마자 지금 쇼·상태를 받고, PIN 을 안 넣은 기기에는 따로 보낸다', async () => {
    const port = await start()
    await api(port, 'unlock', ['1234'], '127.0.0.3')
    const open = (from: string) => new Promise<() => string>((ok) => {
      let t = ''
      request({ host: '127.0.0.1', port, localAddress: from, path: '/app-events?code=123456', agent: false }, (res) => { res.setEncoding('utf8').on('data', (d) => { t += d; ok(() => t) }).on('error', () => {}) }).on('error', () => {}).end()
    })
    const guest = await open('127.0.0.1'), owner = await open('127.0.0.3')
    expect(guest()).toContain('event: state\ndata: {"trusted":false}')
    expect(owner()).toContain('event: state\ndata: {"trusted":true}')
    r!.push('state', '"편집"', '"운영"')
    await expect.poll(guest).toContain('"운영"')
    await expect.poll(owner).toContain('"편집"')
    expect(guest()).not.toContain('"편집"')
  })
  it('받지 않는 화면은 끊어서 메모리에 쌓이지 않는다', async () => {
    const port = await start()
    const c = connect(port, '127.0.0.1', () => c.write('GET /app-events?code=123456 HTTP/1.1\r\nHost: x\r\n\r\n'))
    c.on('error', () => {}).pause()
    await expect.poll(() => r!.appClients()).toBe(1)
    const big = JSON.stringify('x'.repeat(1_000_000))
    for (let i = 0; i < 40 && r!.appClients(); i++) { r!.push('state', big); await new Promise((d) => setTimeout(d, 5)) }
    expect(r!.appClients()).toBe(0)
    c.destroy()
  })
  it('폰 화면과 연결 스크립트가 문법에 맞다', () => {
    expect(() => new Function(PAGE.slice(PAGE.indexOf('<script>') + 8, PAGE.indexOf('</script>')))).not.toThrow()
    expect(() => new Function(BRIDGE)).not.toThrow()
  })
})
