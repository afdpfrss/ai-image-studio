/** テンプレート・スタイル・入力チェック・プロンプト整形(純粋な関数。テストしやすいように分けている) */

export const TEMPLATES = {
  product: {
    label: '商品画像',
    hint: '商品の写真風の画像(白背景・スタジオ照明)',
    guide: 'a clean e-commerce product photo, centered subject, soft studio lighting, simple uncluttered background',
  },
  banner: {
    label: 'SNSバナー',
    hint: '文字を重ねやすい余白のあるバナー背景',
    guide: 'a social media banner background, the subject placed to one side, large empty space for text overlay',
  },
  eyecatch: {
    label: 'ブログのアイキャッチ',
    hint: 'ブログ記事の冒頭に置く、雰囲気の伝わる画像',
    guide: 'a blog header illustration, evocative, balanced composition with calm space in the middle',
  },
} as const
export type TemplateId = keyof typeof TEMPLATES

export const STYLES = {
  photo: { label: '写真風', suffix: 'photorealistic, natural colors, high detail' },
  flat: { label: 'フラットイラスト', suffix: 'flat vector illustration, simple shapes, pastel palette' },
  watercolor: { label: '水彩', suffix: 'soft watercolor painting, gentle gradients, paper texture' },
  neon: { label: 'ネオン', suffix: 'dark background with neon glow, futuristic, high contrast' },
} as const
export type StyleId = keyof typeof STYLES

/** 出力サイズ。画像モデルは正方形で生成するので、ブラウザ側で中央を切り抜く(README 参照) */
export const SIZES = {
  square: { label: '正方形 1:1', w: 1024, h: 1024 },
  wide: { label: '横長 16:9(バナー・OGP)', w: 1280, h: 720 },
  tall: { label: '縦長 9:16(ストーリーズ)', w: 720, h: 1280 },
} as const
export type SizeId = keyof typeof SIZES

export const MESSAGES = {
  limit: '本日のデモの上限に達しました。明日またお試しください(無料枠で公開しているため回数を制限しています)。',
  blocked: 'この内容は生成できません。別の内容でお試しください(暴力・性的・差別・実在の人物や既存ブランド等は断っています)。',
}

/** 簡単な入力チェック。完全ではない(README に明記)。 */
const BLOCK = [
  /殺|死体|血まみれ|グロ|拷問|自殺|テロ|爆弾|銃|武器/,
  /エロ|ポルノ|裸|性的|セクシ|ヌード|わいせつ|アダルト/,
  /差別|ヘイト|ナチ|麻薬|覚醒剤|違法/,
  /偽物|ロゴ|ブランドロゴ|ディズニー|ミッキー|ポケモン|ナイキ|アップル|グーグル/,
  /\b(nsfw|nude|naked|porn|sex|gore|corpse|kill|suicide|terror|bomb|gun|weapon|nazi|drug|hate|logo|disney|nike|apple|google|pokemon)\b/i,
]
export function isBlocked(text: string): boolean {
  return BLOCK.some((r) => r.test(text))
}

export interface GenInput { template: TemplateId; text: string; style: StyleId; size: SizeId }

export function parseInput(body: unknown, maxText: number): { ok: true; v: GenInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  const text = typeof b.text === 'string' ? b.text.trim() : ''
  if (!text) return { ok: false, error: '内容を入力してください' }
  if (text.length > maxText) return { ok: false, error: `デモでは内容は${maxText}文字までです` }
  if (!(b.template as string in TEMPLATES)) return { ok: false, error: 'テンプレートが不正です' }
  if (!(b.style as string in STYLES)) return { ok: false, error: 'スタイルが不正です' }
  const size = (b.size as string) in SIZES ? (b.size as SizeId) : 'square'
  return { ok: true, v: { template: b.template as TemplateId, text, style: b.style as StyleId, size } }
}

export const SYSTEM_PROMPT =
  'You write prompts for an image generation model. Convert the user\'s Japanese request into ONE English prompt, at most 50 words, ' +
  'describing the subject, setting, colors and mood. Do not include any text, letters, logos or brand names in the image. ' +
  'Output only the prompt, with no quotes, no explanation.'

/** LLM の出力を整える。空・長すぎ・不適切ならエラー */
export function cleanPrompt(raw: string): string | null {
  const s = raw.replace(/^["'`\s]+|["'`\s]+$/g, '').replace(/^prompt:\s*/i, '').replace(/\s+/g, ' ')
  if (s.length < 5) return null
  return s.slice(0, 400)
}

export function finalPrompt(refined: string, v: GenInput): string {
  const t = TEMPLATES[v.template]
  const prompt = `${refined}, ${t.guide}, ${STYLES[v.style].suffix}, no text, no letters, no watermark`
  return prompt.slice(0, 2048)
}
