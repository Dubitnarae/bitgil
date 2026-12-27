import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 오류를 파일 끝에 한 줄씩 붙이는 함수를 만든다.
 * 같은 오류가 1분 안에 되풀이되면 건너뛴다(출력 루프는 초당 40번 돌아서 파일이 금방 커지므로).
 * 켤 때 5MB 를 넘었으면 error.old.log 로 넘기고 새로 시작한다.
 */
export function makeErrorLog(file: string) {
  try { if (statSync(file).size > 5_000_000) renameSync(file, file.replace(/\.log$/, '.old.log')) } catch { /* 아직 없음 */ }
  const seen = new Map<string, number>() // 오류 글 → 마지막으로 적은 때
  return (what: string, err: unknown, now = Date.now()) => {
    const text = `${what}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`
    if (now - (seen.get(text) ?? -Infinity) < 60_000) return
    if (seen.size >= 100) seen.clear() // 글이 매번 달라도 끝없이 쌓이지 않게
    seen.set(text, now)
    console.error(text)
    try {
      mkdirSync(dirname(file), { recursive: true })
      appendFileSync(file, `${new Date(now).toISOString()} ${text}\n`, 'utf-8')
    } catch { /* 로그를 못 써도 조명 출력은 계속 */ }
  }
}
