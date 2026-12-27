import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Show } from '../core/engine/types'
import { cleanShow, tryShow } from '../core/engine/showcheck'

/** 사용자 쇼 파일과 백업 폴더(문서\빛길 안) */
export const SHOW_FILE = 'show.bitgil.json'
export const BACKUP_DIR = '백업'
export const KEEP_BACKUPS = 10
export const KEEP_DAYS = 14

/**
 * 사용자 쇼 파일을 읽는다. 처음이라 아무것도 없으면 시작 데이터를 쓴다(저장은 처음 바뀔 때).
 * 파일이 없어졌거나 깨져 있으면 최근 백업부터 차례로 시도하고(예배 직전에 프로그램이 안 켜지는 일이 없게), 무엇으로 켰는지 tell 로 알린다.
 */
export function loadShowFile(dir: string, starterPath: string, tell: (text: string, err?: unknown) => void = () => {}): Show {
  const file = join(dir, SHOW_FILE)
  const bdir = join(dir, BACKUP_DIR)
  const backups = existsSync(bdir) ? readdirSync(bdir).filter((n) => n.endsWith('.bitgil.json')).sort().reverse().map((n) => join(bdir, n)) : []
  if (!existsSync(file) && !backups.length) return JSON.parse(readFileSync(starterPath, 'utf-8'))
  let first: unknown = '쇼 파일이 없음'
  let text: string | undefined
  try {
    if (existsSync(file)) { text = readFileSync(file, 'utf-8'); return openShow(text) }
  } catch (err) {
    first = err
    // 깨진 파일은 이름을 바꿔 둔다(다음 저장 때 백업으로 복사되어 좋은 백업을 밀어내지 않게). 읽지도 못했으면 그대로 둔다
    if (text !== undefined) try { renameSync(file, join(dir, `깨진 쇼 ${stamp(new Date())}.json`)) } catch { /* 그대로 둠 */ }
  }
  for (const f of backups) {
    try {
      const show = openShow(readFileSync(f, 'utf-8'))
      const when = whenOf(basename(f))
      tell(`쇼 파일을 열지 못해 백업${when ? `(${when})` : ''}으로 켰습니다. 마지막에 고친 것이 빠졌을 수 있으니 씬과 순서를 확인해 주세요.`, first)
      return show
    } catch { /* 다음 백업 */ }
  }
  tell('쇼 파일과 백업을 모두 열지 못해 처음 쇼로 켰습니다. 편집 모드 → 설정에서 쇼 파일을 가져오세요.', first)
  return JSON.parse(readFileSync(starterPath, 'utf-8'))
}

/**
 * 저장: 임시 파일에 쓰고, 지금 파일을 백업 폴더에 복사한 뒤 바꿔치기한다(저장 중 꺼져도 파일이 깨지지 않게).
 * 백업은 저장에 성공했을 때만 정리한다: 최근 10개와 최근 14일의 날짜별 첫 백업(= 그 전날까지의 마지막 쇼)을 남긴다(저장이 자꾸 실패하는 동안 좋은 백업이 밀려나지 않게).
 */
export function saveShowFile(dir: string, show: Show, now = new Date()) {
  const file = join(dir, SHOW_FILE)
  const bdir = join(dir, BACKUP_DIR)
  mkdirSync(bdir, { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(show, null, 2), 'utf-8')
  const backup = existsSync(file) ? join(bdir, `show-${stamp(now)}.bitgil.json`) : ''
  if (backup) copyFileSync(file, backup)
  try { renameSync(tmp, file) } catch (err) {
    if (backup) unlinkSync(backup)
    throw err
  }
  const old = readdirSync(bdir).filter((n) => BACKUP_NAME.test(n)).sort()
  const day = (n: string) => n.slice(0, 13) // show-20261108
  const from = `show-${stamp(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS + 1))}`
  old.slice(0, -KEEP_BACKUPS).forEach((n, i) => {
    const firstOfDay = i === 0 || day(old[i - 1]) !== day(n)
    if (!firstOfDay || n < from) unlinkSync(join(bdir, n))
  })
}

/** 20261108-204450123 (이름순 = 시간순) */
function stamp(d: Date) {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`
}

const BACKUP_NAME = /^show-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\d{3}\.bitgil\.json$/
/** 백업 파일 이름 → '2026-11-08 20:44:50' */
const whenOf = (name: string) => name.match(BACKUP_NAME) ? name.replace(BACKUP_NAME, '$1-$2-$3 $4:$5:$6') : ''

/** 백업 목록(최근 것 먼저). 깨진 파일은 scenes -1 */
export function listBackups(dir: string) {
  const bdir = join(dir, BACKUP_DIR)
  if (!existsSync(bdir)) return []
  return readdirSync(bdir).filter((n) => BACKUP_NAME.test(n)).sort().reverse().map((name) => {
    let scenes = -1
    try { scenes = parseShow(readFileSync(join(bdir, name), 'utf-8')).scenes.length } catch { /* 깨진 백업 */ }
    return { name, when: whenOf(name), scenes }
  })
}

/** 백업으로 되돌리기: 지금 쇼는 새 백업으로 남는다(되돌리기도 되돌릴 수 있게). 이름은 목록 형식만 받는다(다른 폴더 파일 못 열게) */
export function restoreBackup(dir: string, name: string, now = new Date()) {
  if (!BACKUP_NAME.test(name)) throw new Error('백업 파일 이름이 아닙니다')
  const show = openShow(readFileSync(join(dir, BACKUP_DIR, name), 'utf-8'))
  saveShowFile(dir, show, now)
  return show
}

/** 가져올 쇼 파일 검사: 빛길 쇼 형식이 아니면 이유를 던진다(USB로 옮긴 파일이 깨졌거나 다른 파일일 때) */
export function parseShow(text: string): Show {
  return cleanShow(JSON.parse(text.replace(/^\uFEFF/, ''), (k, v) => { // 메모장이 붙이는 앞 표시는 뺀다
    if (k in {}) throw new Error(`빛길 쇼 파일이 아닙니다 (쓸 수 없는 이름 ${k})`)
    return v
  }))
}

/** 이 쇼로 켜도 되는지까지 본다(가져오기·되돌리기·시작할 때) */
export const openShow = (text: string): Show => tryShow(parseShow(text))
