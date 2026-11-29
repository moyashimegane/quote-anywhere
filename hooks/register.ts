import type { EngineInterface, PromptBox, PromptChangeOrigin, PromptEditResult, Register } from 'claude-code'

const USAGE = '/quoteの後にスペースか、/quoなどのTab補完で引用が入ります（Enterでは入りません）'
const NO_SELECTION =
  '選択テキストがありません。fullscreenレンダラー(/tui fullscreen)でマウス選択してから実行してください'
const COMMAND = '/quote'

// prompt.changeのうち置き換えないもの（履歴の呼び出し・クリア・undo・プラグインのfill・アプリの入力欄）。
// Tab補完の確定は`engine`で届く。型定義の指示どおり、知らないkindは`engine`として扱うため、置き換える側ではなく除外する側を列挙する。
const IGNORED_CHANGES: ReadonlySet<string> = new Set<PromptChangeOrigin['kind']>([
  'history',
  'clear',
  'undo',
  'plugin',
  'app',
])

// 選択テキストの各行頭に「> 」を付け、末尾に改行2つを付ける。
const toQuote = (text: string): string =>
  `${text
    .split('\n')
    .map(line => `> ${line}`)
    .join('\n')}\n\n`

// 選択テキストを引用にする。選択が無ければその旨をtoastで表示し、undefinedを返す。
const quoteSelection = async ($: EngineInterface): Promise<string | undefined> => {
  // 未選択とfullscreenでない場合はundefinedが返る。
  const selected = await $.ui.selection()
  // 選択が次の行まで及ぶと末尾が改行になり、「> 」だけの行ができるため取り除く。
  const text = selected?.text.replace(/\n+$/, '') ?? ''
  if (text === '') {
    $.ui.toast(NO_SELECTION)
    return undefined
  }
  return toQuote(text)
}

// カーソル直前が`/quote`と1つ以上のスペースで、`/quote`の直前が本文の先頭・空白・改行なら、`/quote`の開始位置を返す。
// 選択が無くて`/quote `を残した後に、選択し直してスペースを打っても置き換えられるよう、スペースは複数を許す。
const triggerStart = (text: string, cursor: number): number | undefined => {
  let end = cursor
  while (end > 0 && text[end - 1] === ' ') end -= 1
  if (end === cursor) return undefined
  const start = end - COMMAND.length
  if (start < 0 || !text.startsWith(COMMAND, start)) return undefined
  if (start > 0 && !/\s/.test(text[start - 1] ?? '')) return undefined
  return start
}

// 本文`text`の`start`からカーソル`cursor`までを引用`quoted`に置き換えた本文と、引用の直後のカーソル位置を返す。
const replaceTrigger = (
  text: string,
  start: number,
  cursor: number,
  quoted: string,
): { text: string; cursor: number } => ({
  text: text.slice(0, start) + quoted + text.slice(cursor),
  cursor: start + quoted.length,
})

// Tab補完の確定（`text`・`cursor`）が、直前の入力欄`prev`で入力中だった`/quote`の途中まで（`/quo`など）を補完したものなら真。
// 下書きの書き戻し（stashの復元など）もprompt.changeの`engine`で届くため、補完だと分かるときだけ置き換える。
// 補完は入力中の語を`/quote`に変え、直後にスペースが無ければ足し、あればその後ろへカーソルを移す。その前後の本文は変えない。
const isCompletion = (prev: PromptBox, text: string, cursor: number, start: number): boolean => {
  const typed = prev.text.slice(start, prev.cursor)
  const rest = (after: string): string => after.replace(/^ +/, '')
  return (
    typed.startsWith('/') &&
    COMMAND.startsWith(typed) &&
    prev.text.slice(0, start) === text.slice(0, start) &&
    rest(prev.text.slice(prev.cursor)) === rest(text.slice(cursor))
  )
}

// 入力`inputText`がスペースで終わり、反映後`edited`のカーソル直前が`/quote`とスペースなら、それを引用に置き換えた結果を返す。
// 置き換えない入力は文字列の比較だけで返す（prompt.editのフック自身の実行時間は50ミリ秒まで）。
const quoteOnSpace = async (
  $: EngineInterface,
  inputText: string,
  edited: PromptEditResult,
): Promise<PromptEditResult> => {
  if (!inputText.endsWith(' ')) return edited
  const start = triggerStart(edited.text, edited.cursor)
  if (start === undefined) return edited

  // 選択が無ければ`/quote`とスペースをそのまま残す。
  const quoted = await quoteSelection($)
  if (quoted === undefined) return edited
  return { ...edited, ...replaceTrigger(edited.text, start, edited.cursor, quoted) }
}

export const register: Register = on => {
  // 最後に分かっている入力欄。Tab補完の確定を見分けるため、prompt.editとprompt.changeのたびに更新する。
  let lastBox: PromptBox | undefined

  // Tab補完の候補に`/quote`を出すために登録する。実行（Enter）では引用を挿入しない。
  // 別のmodが先に`/quote`を登録していると断られて例外になる（2.1.332の実機で確認）。投げるとClaude Codeがこのフックを飛ばして
  // 起動のたびにエラーの行を出すため、受け止めて何も出さない。候補には別のmodの`/quote`が出て、スペースとTab補完での置き換えはそのまま動く。
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'quote',
        description: 'マウスで選択したテキストを引用形式(> )で差し込む（/quoteの後にスペースか、/quoなどをTabで補完。Enterでは挿入しない）',
        immediate: true,
      })
    } catch {
      // 断られても置き換えは動くので、続ける。
    }
    return next(e)
  })

  // `/quote`の後にスペースを入力した瞬間に、`/quote`とスペースを引用に置き換える。
  // スラッシュコマンドはプロンプトの先頭でしか認識されないが、これなら先頭でも文中でも同じ操作で差し込める。
  on('prompt.edit', async ($, e, next) => {
    const edited = await quoteOnSpace($, e.inputText, await next(e))
    lastBox = { text: edited.text, cursor: edited.cursor }
    return edited
  })

  // Tab補完で`/quote `を確定した瞬間にも同じ置き換えをする。
  // 補完の確定はprompt.editを通らず、prompt.change（`engine`）として届く。prompt.changeは観察だけで戻り値では本文を変えられないため、
  // `$.prompt.fill`で本文全体を書き戻す。書き戻しはprompt.change（`plugin`）として届くが、除外するので繰り返さない。
  on('prompt.change', async ($, e, next) => {
    // next(e)を待つ間の入力で更新された分を上書きしないよう、待つ前に記録する。
    const prev = lastBox
    lastBox = { text: e.text, cursor: e.cursor }
    const changed = await next(e)
    if (IGNORED_CHANGES.has(e.origin.kind) || prev === undefined) return changed
    const start = triggerStart(e.text, e.cursor)
    if (start === undefined || !isCompletion(prev, e.text, e.cursor, start)) return changed

    // 選択が無ければ`/quote`とスペースをそのまま残す。
    const quoted = await quoteSelection($)
    if (quoted === undefined) return changed
    // prompt.changeは入力を止めないため、ここまでの間に打った文字や送信で入力欄が変わっていることがある。
    // 古い本文で上書きしないよう、入力欄が補完の直後のままのときだけ書き戻す。
    const box = await $.prompt.read()
    if (box.text !== e.text || box.cursor !== e.cursor) return changed
    const filled = await $.prompt.fill({ mode: 'replace', ...replaceTrigger(e.text, start, e.cursor, quoted) })
    if (!filled.isFilled) {
      // 他のプラグインのhookによる拒否はrefusalを持たない。
      $.ui.toast(`プロンプトに挿入できませんでした（${filled.refusal ?? '理由不明'}）`)
    }
    return changed
  })

  // `/quote`→Enterは、プロンプトの先頭でしか使えず文中では送信になるため、引用を挿入せず操作を案内する。
  // 結果はtoastで示し、トランスクリプトとClaudeのコンテキストには残さない。
  on('command.run', { command: 'quote' }, $ => {
    $.ui.toast(USAGE)
    return {}
  })
}
