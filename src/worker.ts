import { Hono } from 'hono'
import { MESSAGES, SYSTEM_PROMPT, SIZES, STYLES, TEMPLATES, cleanPrompt, finalPrompt, isBlocked, parseInput } from './lib'
import { isQuotaError, limitsFrom, refund, reserve, type Db } from './limit'

export interface Env {
  AI: { run(model: string, input: Record<string, unknown>): Promise<any> }
  DB: Db
  ASSETS?: { fetch(r: Request): Promise<Response> }
  DEMO_MAX_TEXT?: string
  DEMO_PER_IP_PER_DAY?: string
  DEMO_TOTAL_PER_DAY?: string
  TEXT_MODEL?: string
  IMAGE_MODEL?: string
}

/** モデルによって返し方が違う(response / OpenAI 形式の choices)ので両方読む */
export function llmText(r: any): string {
  return String(r?.response ?? r?.choices?.[0]?.message?.content ?? '')
}

const app = new Hono<{ Bindings: Env }>()

app.get('/api/config', (c) => {
  const lim = limitsFrom(c.env as any)
  return c.json({
    templates: Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label, hint: t.hint })),
    styles: Object.entries(STYLES).map(([id, s]) => ({ id, label: s.label })),
    sizes: Object.entries(SIZES).map(([id, s]) => ({ id, label: s.label, w: s.w, h: s.h })),
    limits: lim,
  })
})

app.post('/api/generate', async (c) => {
  const env = c.env
  const lim = limitsFrom(env as any)
  const parsed = parseInput(await c.req.json().catch(() => null), lim.maxText)
  if (!parsed.ok) return c.json({ error: parsed.error }, 400)
  const v = parsed.v
  if (isBlocked(v.text)) return c.json({ error: MESSAGES.blocked, blocked: true }, 422)

  const ip = c.req.header('cf-connecting-ip') ?? 'unknown'
  const ticket = await reserve(env.DB, ip, lim)
  if (!ticket) return c.json({ error: MESSAGES.limit, limit: true }, 429)

  try {
    const llm = await env.AI.run(env.TEXT_MODEL ?? '@cf/ibm-granite/granite-4.0-h-micro', {
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `用途: ${TEMPLATES[v.template].label}\n依頼: ${v.text}` },
      ],
      max_tokens: 160,
      temperature: 0.4,
    })
    const refined = cleanPrompt(llmText(llm))
    if (!refined) throw new Error('プロンプトを作れませんでした。内容を変えてお試しください')
    if (isBlocked(refined)) { await refund(env.DB, ticket); return c.json({ error: MESSAGES.blocked, blocked: true }, 422) }
    const prompt = finalPrompt(refined, v)
    const img = await env.AI.run(env.IMAGE_MODEL ?? '@cf/black-forest-labs/flux-1-schnell', {
      prompt,
      steps: 4,
    })
    const image = typeof img === 'string' ? img : img?.image
    if (!image) throw new Error('画像を生成できませんでした')
    return c.json({ image, mime: 'image/jpeg', prompt, refined, size: v.size })
  } catch (e) {
    await refund(env.DB, ticket)
    if (isQuotaError(e)) return c.json({ error: MESSAGES.limit, limit: true }, 429)
    return c.json({ error: (e as Error).message || '生成に失敗しました' }, 502)
  }
})

// 静的ファイル(画面)は assets が配信する。ローカルのテストでは ASSETS が無い。
app.all('*', (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text('not found', 404)))

export default app
