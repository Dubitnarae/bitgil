import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SerialPort } from 'serialport'
import { pickPort, STUCK, UsbDmxOutput } from './enttec'

vi.mock('serialport', () => ({ SerialPort: vi.fn() }))

const ports = [
  { path: 'COM1', manufacturer: '(표준 포트 유형)' },
  { path: 'COM5', manufacturer: 'FTDI', vendorId: '0403' },
  { path: 'COM7', manufacturer: 'Microsoft', vendorId: '0403' }
]

describe('pickPort', () => {
  it('설정이 비면 FTDI 포트를 자동으로 고른다', () => expect(pickPort(ports, '')).toBe('COM5'))
  it('제조사 이름이 없어도 FTDI 장치 번호(0403)로 찾는다', () => expect(pickPort(ports.slice(2), '')).toBe('COM7'))
  it('설정한 포트를 우선한다', () => expect(pickPort(ports, 'COM7')).toBe('COM7'))
  it('설정한 포트가 없으면 다른 포트로 바꾸지 않는다', () => expect(pickPort(ports, 'COM9')).toBeUndefined())
  it('후보가 없으면 없음', () => expect(pickPort(ports.slice(0, 1), '')).toBeUndefined())
})

const frame = new Uint8Array(512).fill(7)

describe('UsbDmxOutput 전송 모양', () => {
  /** 실제 포트 대신 호출 순서만 기록하는 가짜 포트를 꽂는다 */
  function fake(type: 'pro' | 'open') {
    const out = new UsbDmxOutput('', type)
    const log: unknown[] = []
    const port = {
      set: (o: object, cb: () => void) => { log.push(o); cb() },
      write: (b: Buffer, cb: () => void) => { log.push(b); cb() },
      drain: (cb: () => void) => { log.push('drain'); cb() }
    }
    Object.assign(out, { port, enabled: true, connected: true })
    return { out, log }
  }
  it('Open DMX: 브레이크 켜기 → 끄기 → 시작 코드 0 + 512채널', () => {
    const { out, log } = fake('open')
    out.send(frame)
    expect(log.slice(0, 2)).toEqual([{ brk: true, rts: false }, { brk: false, rts: false }]) // RTS 는 내린 채로
    const b = log[2] as Buffer
    expect(b.length).toBe(513)
    expect(b[0]).toBe(0)
    expect(b[512]).toBe(7)
    expect(log[3]).toBe('drain') // 다 나간 뒤에야 다음 프레임(브레이크)을 허락
  })

  it('Pro: 브레이크 없이 7E 06 … E7 메시지 하나', () => {
    const { out, log } = fake('pro')
    out.send(frame)
    expect(log.length).toBe(1)
    const b = log[0] as Buffer
    expect([b[0], b[1], b[b.length - 1]]).toEqual([0x7e, 0x06, 0xe7])
  })

  it('장비가 굳어 전송이 1초 넘게 안 끝나면 끊김으로 바꾼다', () => {
    const out = new UsbDmxOutput('', 'pro')
    const port = { write: () => {}, isOpen: false } // 응답(콜백)이 영영 안 옴
    Object.assign(out, { port, enabled: true, connected: true })
    vi.useFakeTimers()
    out.send(frame)
    out.send(frame)
    expect(out.connected).toBe(true) // 잠깐 밀린 건 기다린다
    vi.advanceTimersByTime(1500)
    out.send(frame)
    vi.useRealTimers()
    expect(out.connected).toBe(false)
    expect(out.error).toBe('장비가 응답하지 않습니다')
  })
})

describe('UsbDmxOutput 연결', () => {
  /** 여는 것과 전송이 언제 끝날지 시험이 정하는 가짜 포트 */
  interface Fake { path: string; baud: number; isOpen: boolean; opened: () => void; sent: () => void; writes: number }
  let made: Fake[]
  let out: UsbDmxOutput
  const step = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  const open = (f: Fake) => { f.isOpen = true; f.opened(); return step() }
  beforeEach(() => {
    vi.useFakeTimers()
    made = []
    vi.mocked(SerialPort).mockImplementation(function (o: { path: string; baudRate: number }) {
      const f: Fake & Record<string, unknown> = {
        path: o.path, baud: o.baudRate, isOpen: false, opened: () => {}, sent: () => {}, writes: 0,
        open(cb: () => void) { f.opened = cb },
        close() { f.isOpen = false },
        on() {},
        set(_: object, cb: () => void) { cb() },
        write(_: Buffer, cb: () => void) { f.writes++; f.sent = cb },
        drain(cb: () => void) { cb() }
      }
      made.push(f)
      return f
    } as never)
    SerialPort.list = (async () => [{ path: 'COM5', vendorId: '0403' }, { path: 'COM7', vendorId: '0403' }]) as never
    out = new UsbDmxOutput('COM5', 'pro')
  })
  afterEach(() => vi.useRealTimers())

  it('열린 것만으로는 연결이 아니고, 첫 전송이 끝나야 연결이다', async () => {
    out.setEnabled(true)
    await step()
    await open(made[0])
    expect(out.connected).toBe(false)
    out.send(frame)
    made[0].sent()
    expect(out.connected).toBe(true)
  })

  it('열리기만 하고 받지 않는 장비는 한 번도 연결로 보이지 않고 이유가 남는다', async () => {
    out.setEnabled(true)
    let shown = 0
    for (let i = 0; i < 400; i++) { // 10초
      const f = made.at(-1)
      if (f && !f.isOpen && !f.writes) await open(f)
      out.send(frame)
      if (out.connected) shown++
      if (i > 100) expect(out.error).toBe('장비가 응답하지 않습니다')
      await step(25)
    }
    expect(shown).toBe(0)
    expect([made.length > 3, out.stats.drops]).toEqual([true, 0])
  })

  it('여는 도중 종류나 포트를 바꾸면 옛 설정으로 붙지 않는다', async () => {
    out.setEnabled(true)
    await step()
    out.setType('open')
    await open(made[0])
    expect(made[0].isOpen).toBe(false)
    await step(2000)
    expect(made[1].baud).toBe(250000)
    out.setPreferred('COM7')
    await step()
    await open(made[2])
    await open(made[1]) // 늦게 열린 옛 포트
    expect([made[1].isOpen, made[2].isOpen, out.path]).toEqual([false, true, 'COM7'])
  })

  it('열기가 멈추면 알리고 같은 포트는 겹쳐 열지 않는다. 다른 포트를 고르면 연다', async () => {
    out.setEnabled(true)
    await step(20_000)
    expect([made.length, out.error]).toEqual([1, STUCK])
    out.setPreferred('COM7')
    await step()
    expect(made.map((m) => m.path)).toEqual(['COM5', 'COM7'])
  })
})
