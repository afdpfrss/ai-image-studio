import { describe, it, expect } from 'vitest'
import app, { llmText, type Env } from '../src/worker'
import { cleanPrompt, finalPrompt, isBlocked, parseInput } from '../src/lib'
import { reserve } from '../src/limit'

/** D1 の代わりの、メモリ上の小さな実装(demo_usage テーブルだけ) */
function fakeDb() {
  const m = new Map<string, number>()
  return {
    m,
    prepare(sql: string) {
      return {
        bind: (...v: unknown[]) => ({
          async all<T>() {
            if (sql.startsWith('INSERT')) {
              const [k, init, delta] = v as [string, number, number]
              const n = m.has(k) ? Math.max(m.get(k)! + delta, 0) : init
              m.set(k, n)
              return { results: [{ n }] as T[] }
            }
            return { results: [] as T[] }
          },
        }),
      }
    },
  }
}

function makeEnv(over: Partial<Env> & { fail?: boolean; llm?: string } = {}) {
  const calls: { model: string; input: any }[] = []
  const env: Env = {
    DB: fakeDb(),
    AI: {
      async run(model, input) {
        calls.push({ model, input })
        if (over.fail) throw new Error('4006: you have used up your daily free allocation of 10,000 neurons')
        if (model.includes('flux')) return { image: 'QUJD' }
        return { response: over.llm ?? 'a red ceramic mug on a wooden table, warm light' }
      },
    },
    DEMO_PER_IP_PER_DAY: '2',
    DEMO_TOTAL_PER_DAY: '3',
    ...over,
  }
  return { env, calls }
}
const post = (env: Env, body: unknown, ip = '1.1.1.1') =>
  app.request('/api/generate', { method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': ip } }, env)
const ok = { template: 'product', text: '赤いマグカップ', style: 'photo', size: 'wide' }

describe('lib', () => {
  it('不適切な入力を判定する', () => {
    expect(isBlocked('かわいい猫のイラスト')).toBe(false)
    expect(isBlocked('血まみれの人')).toBe(true)
    expect(isBlocked('nude person')).toBe(true)
    expect(isBlocked('有名ブランドロゴ入りのバッグ')).toBe(true)
  })
  it('入力を検証する', () => {
    expect(parseInput({ ...ok, text: '' }, 100).ok).toBe(false)
    expect(parseInput({ ...ok, text: 'あ'.repeat(101) }, 100).ok).toBe(false)
    expect(parseInput({ ...ok, template: 'x' }, 100).ok).toBe(false)
    expect(parseInput({ ...ok, style: 'x' }, 100).ok).toBe(false)
    const r = parseInput({ ...ok, size: 'zzz' }, 100)
    expect(r.ok && r.v.size).toBe('square')
  })
  it('LLM の出力を整える', () => {
    expect(cleanPrompt('"Prompt: a cat on a sofa"\n')).toBe('a cat on a sofa')
    expect(cleanPrompt('  ')).toBeNull()
  })
  it('最終プロンプトは2048文字以内で文字なしを指示する', () => {
    const p = finalPrompt('x'.repeat(400), { template: 'banner', text: 'a', style: 'neon', size: 'wide' })
    expect(p.length).toBeLessThanOrEqual(2048)
    expect(p).toContain('no text')
  })
})

it('LLM の返し方(response / choices)の両方を読む', () => {
  expect(llmText({ response: 'a' })).toBe('a')
  expect(llmText({ choices: [{ message: { content: 'b' } }] })).toBe('b')
  expect(llmText(null)).toBe('')
})

describe('/api/generate', () => {
  it('日本語 → 英語プロンプト → 画像', async () => {
    const { env, calls } = makeEnv()
    const r = await post(env, ok)
    expect(r.status).toBe(200)
    const j: any = await r.json()
    expect(j.image).toBe('QUJD')
    expect(j.refined).toContain('mug')
    expect(calls).toHaveLength(2)
    expect(calls[1].model).toContain('flux-1-schnell')
    expect(calls[1].input.prompt).toContain('product photo')
  })
  it('不適切な入力は断り、AI も回数も使わない', async () => {
    const { env, calls } = makeEnv()
    const r = await post(env, { ...ok, text: '血まみれ' })
    expect(r.status).toBe(422)
    expect(calls).toHaveLength(0)
  })
  it('LLM が不適切な英語を返したら画像を作らず、回数を戻す', async () => {
    const { env, calls } = makeEnv({ llm: 'a naked person' })
    const r = await post(env, ok)
    expect(r.status).toBe(422)
    expect(calls).toHaveLength(1)
    expect((env.DB as any).m.get([...(env.DB as any).m.keys()][0])).toBe(0)
  })
  it('1 IP の上限(2枚)を超えると 429', async () => {
    const { env } = makeEnv()
    expect((await post(env, ok)).status).toBe(200)
    expect((await post(env, ok)).status).toBe(200)
    const r = await post(env, ok)
    expect(r.status).toBe(429)
    expect(((await r.json()) as any).limit).toBe(true)
    expect((await post(env, ok, '2.2.2.2')).status).toBe(200) // 別の IP はまだ可
  })
  it('全体の上限(3枚)を超えると 429', async () => {
    const { env } = makeEnv()
    await post(env, ok, 'a'); await post(env, ok, 'b'); await post(env, ok, 'c')
    expect((await post(env, ok, 'd')).status).toBe(429)
  })
  it('Workers AI の無料枠超過は「本日の上限」表示に置き換え、回数を戻す', async () => {
    const { env } = makeEnv({ fail: true })
    const r = await post(env, ok)
    expect(r.status).toBe(429)
    expect(((await r.json()) as any).error).toContain('本日のデモの上限')
    const t = await reserve(env.DB, '1.1.1.1', { maxText: 100, perIpPerDay: 2, totalPerDay: 3 })
    expect(t).not.toBeNull()
  })
  it('入力が長すぎる・空は 400', async () => {
    const { env } = makeEnv()
    expect((await post(env, { ...ok, text: 'あ'.repeat(101) })).status).toBe(400)
    expect((await post(env, { ...ok, text: ' ' })).status).toBe(400)
  })
  it('/api/config がテンプレートを返す', async () => {
    const { env } = makeEnv()
    const j: any = await (await app.request('/api/config', {}, env)).json()
    expect(j.templates.map((t: any) => t.id)).toEqual(['product', 'banner', 'eyecatch'])
  })
})
