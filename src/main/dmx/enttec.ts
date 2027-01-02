import { SerialPort } from 'serialport'
import { enttecPacket } from '../../core/engine/frame'
import { newStats, type DmxOutput } from './output'

export interface PortInfo { path: string; manufacturer?: string; vendorId?: string }

/** 포트 고르기: 설정에 정한 포트가 있으면 그것, 없으면 FTDI·ENTTEC·DMXking 으로 보이는 첫 포트 */
export function pickPort(ports: PortInfo[], preferred: string): string | undefined {
  if (preferred) return ports.find((p) => p.path === preferred)?.path
  return ports.find((p) => /ftdi|enttec|dmxking/i.test(p.manufacturer ?? '') || p.vendorId?.toLowerCase() === '0403')?.path
}

export const listPorts = (): Promise<PortInfo[]> => SerialPort.list()

/** 인터페이스 종류. pro = Enttec DMX USB Pro 호환(장비가 DMX 신호를 만듦), open = FTDI 칩만 있는 Open DMX 호환(Lixada 등, 컴퓨터가 신호 시간을 맞춤),
 * udmx = uDMX(Anyma 호환, COM 포트 없음 — udmx.ts 의 UdmxOutput 이 맡음) */
export type DmxType = 'pro' | 'open' | 'udmx'
export type SerialDmxType = Exclude<DmxType, 'udmx'>
export const BUSY_LIMIT_MS = 1000
/** 여는 데 이보다 오래 걸리면 굳은 것으로 보고 알린다 */
const OPEN_LIMIT_MS = 5000
export const STUCK = '장비가 응답하지 않습니다 — USB 를 뺐다 꽂고, 그래도 안 되면 빛길을 다시 켜 주세요'

/**
 * USB-DMX 실제 출력. 출력이 켜졌을 때만 포트를 열고 보낸다.
 * 끊기면 connected=false, 2초마다 다시 연결한다. 포트가 열리면 다음 send(현재 LIVE 프레임)부터 나간다.
 * connected 는 열린 것이 아니라 전송이 한 번 성공한 것이다(열리기만 하고 받지 않는 장비가 '출력 중'으로 보이지 않게).
 */
export class UsbDmxOutput implements DmxOutput {
  readonly name = 'USB-DMX 출력'
  connected = false
  enabled = false
  path = ''
  error = ''
  /** 마지막으로 찾아본 포트 목록(상세 기록용) */
  found: PortInfo[] = []
  private port: SerialPort | null = null
  /** 여는 중인 포트 설정과 시작한 때. 멈춘 열기는 취소할 수 없고 되풀이하면 파일 읽기까지 막으므로 같은 포트는 겹쳐 열지 않는다 */
  private opening = new Map<string, number>()
  private busy = false
  private busyAt = 0
  stats = newStats()

  constructor(public preferred = '', public type: SerialDmxType = 'pro') {
    setInterval(() => { if (this.enabled && !this.connected) void this.connect() }, 2000)
  }

  setEnabled(on: boolean) {
    this.enabled = on
    if (on) void this.connect()
    else this.close()
  }

  setPreferred(path: string) {
    this.preferred = path
    this.close()
    if (this.enabled) void this.connect()
  }

  setType(type: SerialDmxType) {
    this.type = type
    this.close()
    if (this.enabled) void this.connect()
  }

  send(frame: Uint8Array) {
    // 앞 전송이 아직 안 끝났으면 건너뛴다(장비가 막혔을 때 쌓이지 않게)
    const port = this.port
    if (!this.enabled || !port) return
    if (this.busy) {
      // 장비가 굳어 전송이 1초 넘게 안 끝나면 끊긴 것으로 보고 다시 연결한다(안 그러면 화면은 '출력 중'인데 조명은 멈춤)
      if (Date.now() - this.busyAt > BUSY_LIMIT_MS) this.lost(port, '장비가 응답하지 않습니다')
      return
    }
    this.busy = true
    this.busyAt = Date.now()
    const done = (err?: Error | null) => {
      if (this.port !== port) return // 이미 끊김 처리한 옛 포트의 늦은 응답
      this.busy = false
      if (err) return void this.stats.fail++
      this.stats.ok++
      if (!this.connected) { this.connected = true; this.error = '' }
    }
    if (this.type === 'pro') return void port.write(Buffer.from(enttecPacket(frame)), done)
    // Open DMX: 브레이크(선을 잠깐 0으로, USB 왕복 시간만큼 → 88µs 이상) → 시작 코드 0 + 512채널
    // drain = 실제로 선에 다 나갈 때까지 기다림. 안 기다리면 다음 브레이크가 앞 프레임 끝 채널을 잘라 먹는다
    // set 은 안 적은 값을 기본값(RTS 올림)으로 되돌리므로 매번 같이 적는다
    port.set({ brk: true, rts: false }, () => port.set({ brk: false, rts: false }, () =>
      port.write(Buffer.concat([Buffer.of(0), Buffer.from(frame)]), () => port.drain(done))))
  }

  private async connect() {
    const preferred = this.preferred
    const since = this.opening.get(preferred)
    if (since !== undefined && Date.now() - since > OPEN_LIMIT_MS) this.error = STUCK
    if (this.port || since !== undefined) return
    this.opening.set(preferred, Date.now())
    try {
      const path = pickPort((this.found = await listPorts()), preferred)
      const type = this.type
      if (!path) throw new Error(preferred ? `${preferred} 포트가 없습니다` : 'DMX 인터페이스를 찾지 못했습니다')
      // Pro 는 속도 값이 의미 없음. Open DMX 는 DMX 규격 그대로 250000bps, 8비트, 정지 비트 2
      const port = new SerialPort(type === 'pro'
        ? { path, baudRate: 115200, autoOpen: false }
        : { path, baudRate: 250000, dataBits: 8, stopBits: 2, parity: 'none', autoOpen: false })
      await new Promise<void>((ok, fail) => port.open((err) => (err ? fail(err) : ok())))
      // 여는 사이에 출력을 끄거나 종류·포트를 바꾼 경우. 켜져 있으면 다음 2초에 새 설정으로 다시 연다
      if (!this.enabled || this.port || type !== this.type || preferred !== this.preferred) { port.close(); return }
      // FreeStyler·Enttec 예제·OLA 의 Open DMX 처럼 RTS 를 내린다(serialport 는 열 때 RTS 를 올려 둠)
      if (type === 'open') await new Promise<void>((ok) => port.set({ rts: false }, () => ok()))
      port.on('close', () => this.lost(port, '연결이 끊겼습니다'))
      port.on('error', (err) => this.lost(port, err.message))
      this.port = port
      this.path = path
      this.busy = false
    } catch (err) {
      if (preferred === this.preferred) this.error = err instanceof Error ? err.message : String(err)
    } finally {
      this.opening.delete(preferred)
    }
  }

  private lost(port: SerialPort, why: string) {
    if (this.port !== port) return
    this.port = null
    if (this.connected) this.stats.drops++
    this.connected = false
    if (this.enabled) this.error = why
    if (port.isOpen) port.close()
  }

  private close() {
    const p = this.port
    this.port = null
    this.connected = false
    this.error = ''
    if (p?.isOpen) p.close()
  }
}
