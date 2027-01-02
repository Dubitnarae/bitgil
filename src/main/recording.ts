// 상세 기록(record.ts)에 빛길의 무엇을 어떤 이름으로 적는지. 값 목록은 docs/RECORD.md
import { createHash } from 'node:crypto'
import type { Engine } from '../core/engine/engine'
import type { Show } from '../core/engine/types'
import type { Recorder } from './record'

/** 늘 오가는 읽기라 일로 적지 않는다(내용은 상태에 있다) */
const READS = ['getShow', 'getState']
/** 인자에 PIN 이 들어 있다 */
const PIN_CALLS = ['unlock', 'setPin', 'pinEnabled']

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const tenth = (ms: number) => Math.round(ms * 10) / 10

export function makeRecording(rec: Recorder) {
  let thumbs = new Map<string, string>()
  const addThumb = (id: string, jpeg: string) => rec.add('thumb', { id, jpeg })
  let startedAt = 0
  let longest = { at: 0, gap: 0, work: 0, record: 0 }

  /** 명령 실행과 기록. 화면·원격에서 온 것이라 모양을 믿지 않는다. 오류는 적고 다시 던진다 */
  function cmd<T>(from: string, c: unknown, run: () => T): T {
    const { t, mic, thumb } = (c ?? {}) as { t?: unknown; mic?: { rms: number }; thumb?: unknown }
    // 초당 25번 오는 마이크 값과 화면 알림은 누른 것이 아니라 상태다
    if (t === 'ui') { rec.set({ ui: (c as { ui: unknown }).ui }); return run() }
    if (t === 'soundLevel') {
      if (mic) rec.set({ mic: { ...mic, rms: Math.round(mic.rms * 1e5) / 1e5 } })
      return run()
    }
    const note = (more: object) => rec.add('cmd', { from, cmd: thumb ? { ...(c as object), thumb: '(그림)' } : c, ...more })
    try {
      const result = run()
      note({ result: result || undefined })
      return result
    } catch (err) {
      note({ error: message(err) })
      throw err
    }
  }

  /** 화면이 부르는 기능(window.bitgil). 비밀값이 든 인자와 답은 뺀다 */
  function api<T>(from: string, name: string, args: unknown[], run: () => T): T {
    if (READS.includes(name)) return run()
    if (name === 'send') return cmd(from, args[0], run)
    rec.add('api', { from, name, ...(!PIN_CALLS.includes(name) && { args }) })
    const done = <R>(result: R): R => {
      rec.add('api.done', { from, name, ...(name !== 'supportUrl' && { result }) })
      return result
    }
    const failed = (err: unknown): never => {
      rec.add('api.done', { from, name, error: message(err) })
      throw err
    }
    let result: T
    try { result = run() } catch (err) { return failed(err) }
    return result instanceof Promise ? (result.then(done, failed) as T) : done(result)
  }

  return {
    cmd,
    api,
    /** 시작할 때와 쇼가 바뀔 때마다. 그림은 커서 1분마다 되풀이되지 않게 따로 한 번만 적고 번호로 가리킨다 */
    show(show: Show) {
      const now = new Map<string, string>()
      const scenes = show.scenes.map((s) => {
        if (typeof s.thumb !== 'string' || !s.thumb) return s // 손댄 쇼 파일의 이상한 값 때문에 쇼 저장이 막히지 않게
        const id = createHash('sha1').update(s.thumb).digest('hex').slice(0, 12)
        if (!thumbs.has(id) && !now.has(id)) addThumb(id, s.thumb)
        now.set(id, s.thumb)
        return { ...s, thumb: id }
      })
      thumbs = now
      rec.set({ show: { ...show, scenes } })
    },
    /** 기록을 다시 켜면 꺼진 동안 버려진 그림을 적는다 */
    switched(on: boolean) { if (on) for (const [id, jpeg] of thumbs) addThumb(id, jpeg) },
    /** 출력 루프가 장비로 보낸 뒤에 부른다. started = 이번 차례를 시작한 때(performance.now) */
    tick(started: number, engine: Engine, frame: Uint8Array, rest: Record<string, unknown>) {
      const sent = performance.now()
      const inside = Object.entries(engine.internals()).map(([k, v]) => [`engine/${k}`, v])
      rec.set({ ...Object.fromEntries(inside), ...rest, dmx: Array.from(frame) })
      if (startedAt) longest.gap = Math.max(longest.gap, started - startedAt)
      startedAt = started
      longest.work = Math.max(longest.work, sent - started)
      longest.record = Math.max(longest.record, performance.now() - sent)
      if (started - longest.at < 1000) return
      rec.set({ loop: [longest.gap, longest.work, longest.record].map(tenth) })
      longest = { at: started, gap: 0, work: 0, record: 0 }
    }
  }
}
