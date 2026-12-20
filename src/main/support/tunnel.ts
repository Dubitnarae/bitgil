import { spawn } from 'node:child_process'

const OPEN_MS = 45_000
export interface Tunnel { url: string; close: () => void }
/** 이 컴퓨터의 포트를 인터넷 주소로 잇는다. 이은 뒤에 끊기면 onLost */
export type OpenTunnel = (port: number, onLost: () => void) => Promise<Tunnel>

/** 설치 파일에 같이 넣은 cloudflared 로 여는 임시 터널. 계정이 없어도 되고 닫으면 주소가 사라진다 */
export const tunnelWith = (exe: string): OpenTunnel => (port, onLost) => new Promise((done, fail) => {
  const child = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  let said = ''
  let url = ''
  let open = false
  const kill = () => void child.kill()
  // 빛길을 꺼도 혼자 남지 않게
  process.once('exit', kill)
  child.once('close', () => process.off('exit', kill))
  const stop = (why: string) => {
    clearTimeout(timer)
    kill()
    if (open) return onLost()
    fail(new Error(why))
  }
  const timer = setTimeout(() => stop(`시간 초과 ${said.slice(-200)}`), OPEN_MS)
  child.on('error', (e) => stop(e.message))
  child.on('exit', (code) => stop(`종료 ${code} ${said.slice(-200)}`))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (text: string) => {
    if (open) return
    said = (said + text).slice(-8000)
    // api. 는 주소를 받아 오는 곳이다
    url ||= said.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/)?.[0] ?? ''
    if (!url || !said.includes('Registered tunnel connection')) return
    open = true
    clearTimeout(timer)
    done({ url, close() { child.removeAllListeners('exit'); kill() } })
  })
})
