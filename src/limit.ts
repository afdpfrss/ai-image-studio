/** 公開デモの乱用対策。D1 で「IP ごとの1日の回数」と「全体の1日の回数」を数える(無料の仕組みだけ)。 */
export interface Db {
  prepare(sql: string): { bind(...v: unknown[]): { all<T>(): Promise<{ results: T[] }> } }
}
export interface Limits { maxText: number; perIpPerDay: number; totalPerDay: number }

export function limitsFrom(env: Record<string, unknown>): Limits {
  return {
    maxText: Number(env.DEMO_MAX_TEXT ?? 100),
    perIpPerDay: Number(env.DEMO_PER_IP_PER_DAY ?? 5),
    totalPerDay: Number(env.DEMO_TOTAL_PER_DAY ?? 30),
  }
}

async function bump(db: Db, key: string, delta: number): Promise<number> {
  await db.prepare('CREATE TABLE IF NOT EXISTS demo_usage (k TEXT PRIMARY KEY, n INTEGER NOT NULL)').bind().all()
  const r = await db
    .prepare('INSERT INTO demo_usage (k, n) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET n = MAX(n + ?, 0) RETURNING n')
    .bind(key, Math.max(delta, 0), delta)
    .all<{ n: number }>()
  return r.results[0].n
}

async function sha(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface Ticket { keys: string[] }

/** 1枚分を予約する。上限なら null。IP は生の値を保存しない(ハッシュ)。 */
export async function reserve(db: Db, ip: string, lim: Limits, now = new Date()): Promise<Ticket | null> {
  const day = now.toISOString().slice(0, 10)
  const all = `${day}:all`
  const mine = `${day}:ip:${await sha(ip)}`
  if ((await bump(db, all, 1)) > lim.totalPerDay) { await bump(db, all, -1); return null }
  if ((await bump(db, mine, 1)) > lim.perIpPerDay) { await bump(db, mine, -1); await bump(db, all, -1); return null }
  return { keys: [all, mine] }
}

/** 生成に失敗したときは回数を戻す */
export async function refund(db: Db, t: Ticket) {
  for (const k of t.keys) await bump(db, k, -1)
}

export function isQuotaError(e: unknown): boolean {
  const m = (e as Error)?.message ?? String(e)
  return /daily free allocation|4006|neurons|rate limit|429/i.test(m)
}
