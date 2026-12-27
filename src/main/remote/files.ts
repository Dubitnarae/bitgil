import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { extname, resolve, sep } from 'node:path'

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' }

// 읽은 파일은 한 번만 메모리에 두고 나눠 쓴다(요청마다 새로 읽으면 받지 않는 연결 수만큼 메모리가 는다). 화면 폴더 안 파일뿐이라 몇 MB
const cache = new Map<string, Buffer | string>()

/** 빛길 화면 파일(out/renderer)을 보낸다. 화면 코드보다 먼저 연결 스크립트(window.bitgil 을 HTTP로)를 넣는다 */
export async function sendAppFile(appDir: string, path: string, res: ServerResponse) {
  try {
    const root = resolve(appDir)
    const file = resolve(root, '.' + (path === '/' ? '/index.html' : decodeURIComponent(path)))
    if (!file.startsWith(root + sep)) throw new Error() // 폴더 밖 파일 막기
    const html = extname(file) === '.html'
    let body = cache.get(file)
    if (body === undefined) {
      const buf = await readFile(file)
      body = html ? buf.toString('utf-8').replace('<head>', '<head><script src="./bridge.js"></script>') : buf
      cache.set(file, body)
    }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': html ? 'no-cache' : 'max-age=86400' })
    res.end(body)
  } catch { res.writeHead(404); res.end() }
}
