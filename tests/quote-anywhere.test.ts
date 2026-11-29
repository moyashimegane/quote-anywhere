import { describe, expect, test } from 'claude-code/testing'
import type { Engine, EngineCall } from 'claude-code/testing'
import type {
  CommandRunResult,
  CommandSpec,
  On,
  PromptBox,
  PromptChangeInput,
  PromptChangeResult,
  PromptEditResult,
  PromptFillInput,
  PromptFillResult,
} from 'claude-code'

const USAGE = '/quoteの後にスペースか、/quoなどのTab補完で引用が入ります（Enterでは入りません）'
const NO_SELECTION =
  '選択テキストがありません。fullscreenレンダラー(/tui fullscreen)でマウス選択してから実行してください'

interface Stubs {
  // undefinedは「選択なし」（fullscreenでない場合を含む）。関数なら呼ばれた時点の値を返す（途中で選択し直すテスト用）
  selection?: string | (() => string | undefined)
  fill?: PromptFillResult
  // `$.prompt.read()`が返す入力欄。省略すると、最後に届いたprompt.changeのまま（補完の後に何も打っていない）とする
  box?: PromptBox
  // 指定すると、`$.command.register`をこのメッセージで断る（別のmodが先に同じ名前を登録したときの実機の動き）
  registerRefusal?: string
}

interface Calls {
  registered: CommandSpec[]
  fills: PromptFillInput[]
  changes: PromptChangeInput[]
  toasts: string[]
  selectionReads: number
}

// modが呼ぶmods APIと、modがnext(e)で渡すprompt.edit・prompt.changeをすべてスタブし、呼ばれた内容を記録する。
// テストキットの規約で、スタブは最初の$呼び出しより前に登録する。
const stub = (on: On, stubs: Stubs): Calls => {
  const calls: Calls = { registered: [], fills: [], changes: [], toasts: [], selectionReads: 0 }
  on('session.start', () => ({ cwd: '/work' }))
  on('command.register', ($, e) => {
    calls.registered.push(e)
    if (stubs.registerRefusal !== undefined) throw new Error(stubs.registerRefusal)
    return { value: { command: e.name } }
  })
  on('ui.selection', () => {
    calls.selectionReads += 1
    const text = typeof stubs.selection === 'function' ? stubs.selection() : stubs.selection
    return { value: text === undefined ? undefined : { text } }
  })
  on('prompt.fill', ($, e) => {
    calls.fills.push(e)
    return stubs.fill ?? { isFilled: true }
  })
  // エンジンが編集を反映する処理の代わりに、置換範囲を入力内容に置き換え、カーソルを入力の後ろに置く。
  on('prompt.edit', ($, e) => ({
    text: e.text.slice(0, e.start) + e.inputText + e.text.slice(e.end),
    cursor: e.start + e.inputText.length,
  }))
  // prompt.changeは観察だけで、エンジンは本文をそのまま返す。
  on('prompt.change', ($, e) => {
    calls.changes.push(e)
    return { text: e.text }
  })
  on('prompt.read', () => {
    const last = calls.changes.at(-1)
    return { value: stubs.box ?? (last ? { text: last.text, cursor: last.cursor } : { text: '', cursor: 0 }) }
  })
  on('ui.toast', ($, e) => {
    calls.toasts.push(e.text)
    return { value: undefined }
  })
  return calls
}

// fullscreenのプロンプトから`/quote <args>`を入力して実行する。
const runQuote = ($: Engine, args: string): Promise<CommandRunResult> =>
  $.command.run({
    command: 'quote',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

// テストキットの$の型(Engine)はprompt.edit・prompt.changeを持たないが、実行時には$.prompt.edit・$.prompt.changeで発火できる。
type PromptEditCaller = { edit: EngineCall<'prompt.edit'> }
type PromptChangeCaller = { change: EngineCall<'prompt.change'> }

// プロンプトの本文`text`のcursorの位置に`inputText`を入力する（既定はスペース1つ）。
const typeAt = ($: Engine, text: string, cursor: number, inputText = ' '): Promise<PromptEditResult> =>
  ($.prompt as unknown as PromptEditCaller).edit({
    origin: { kind: 'composer' },
    text,
    cursor,
    start: cursor,
    end: cursor,
    inputText,
  })

// 本文が`text`、カーソルが`cursor`になった変更を、`origin`の起こした変更（既定はTab補完の確定と同じ`engine`）として届ける。
const changeTo = (
  $: Engine,
  text: string,
  cursor: number,
  origin: PromptChangeInput['origin'] = { kind: 'engine' },
): Promise<PromptChangeResult> => ($.prompt as unknown as PromptChangeCaller).change({ text, cursor, origin })

// 本文が`text`、カーソルが`cursor`（既定は末尾）になるまで入力した状態にする（カーソルの直前の1文字を入力する）。
const typed = async ($: Engine, text: string, cursor = text.length): Promise<void> => {
  await typeAt($, text.slice(0, cursor - 1) + text.slice(cursor), cursor - 1, text.slice(cursor - 1, cursor))
}

describe('登録', () => {
  test('session.startで/quoteを引数ヒントなし・immediate付きで登録する', async ($, on) => {
    const calls = stub(on, {})
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
    expect(calls.registered).toHaveLength(1)
    expect(calls.registered[0]).toMatchObject({ name: 'quote', immediate: true })
    expect(calls.registered[0]?.argumentHint).toBeUndefined()
  })

  test('/quoteの登録を断られても（別のmodが先に登録した）、session.startを止めず、スペースでの置き換えは動く', async ($, on) => {
    const calls = stub(on, { selection: 'text', registerRefusal: '"/quote" refused: the plugin other-mod registered it already' })
    // テストキットは、フックが投げた例外をsession.startの結果に出さない（実機では「session.start hook skipped: threw」の行が出る）。
    // そのため、ここでは断られた後も置き換えが動くことだけを確かめる。
    await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
    expect(calls.registered).toHaveLength(1)
    const edited = await typeAt($, '/quote', 6)
    expect(edited).toEqual({ text: '> text\n\n', cursor: 8 })
    expect(calls.toasts).toEqual([])
  })
})

describe('/quote（Enterで実行）', () => {
  test('引用を挿入せず、選択も読まずに、スペースかTabでの差し込み方をtoastで表示する', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    const answer = await runQuote($, '')
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
    expect(calls.toasts).toEqual([USAGE])
    expect(answer.text).toBeUndefined()
  })

  test('選択が無くても同じtoastを表示する', async ($, on) => {
    const calls = stub(on, {})
    await runQuote($, '')
    expect(calls.fills).toEqual([])
    expect(calls.toasts).toEqual([USAGE])
  })

  test('引数があっても（廃止したcopyを含む）同じtoastを表示する', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    const answer = await runQuote($, 'copy')
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
    expect(calls.toasts).toEqual([USAGE])
    expect(answer.text).toBeUndefined()
  })
})

describe('/quoteの後のスペース（入力した場所で置き換え）', () => {
  test('プロンプトの先頭で、/quoteとスペースを引用（各行頭に「> 」、末尾に改行2つ）に置き換える', async ($, on) => {
    const calls = stub(on, { selection: 'first line\nsecond line' })
    const edited = await typeAt($, '/quote', 6)
    const quoted = '> first line\n> second line\n\n'
    expect(edited).toEqual({ text: quoted, cursor: quoted.length })
    expect(calls.fills).toEqual([])
    expect(calls.toasts).toEqual([])
  })

  test('文の途中（空白の後）でも置き換える', async ($, on) => {
    stub(on, { selection: 'text' })
    const edited = await typeAt($, '次を見て /quote', 11)
    expect(edited).toEqual({ text: '次を見て > text\n\n', cursor: 13 })
  })

  test('文の途中（改行の後）でも置き換える', async ($, on) => {
    stub(on, { selection: 'text' })
    const edited = await typeAt($, '指示\n/quote', 9)
    expect(edited).toEqual({ text: '指示\n> text\n\n', cursor: 11 })
  })

  test('カーソルより後ろの本文はそのまま残す', async ($, on) => {
    stub(on, { selection: 'text' })
    const edited = await typeAt($, '前 /quote\n後ろ', 8)
    expect(edited).toEqual({ text: '前 > text\n\n\n後ろ', cursor: 10 })
  })

  test('選択し直せば、1つのプロンプトで何度でも置き換える', async ($, on) => {
    let selected = 'first'
    stub(on, { selection: () => selected })
    const once = await typeAt($, '/quote', 6)
    selected = 'second'
    const twice = await typeAt($, `${once.text}/quote`, once.cursor + 6)
    expect(twice).toEqual({ text: '> first\n\n> second\n\n', cursor: 19 })
  })

  test('/quoteの後にスペースが既にあっても（選択が無くて残した後など）、/quoteとスペースをまとめて置き換える', async ($, on) => {
    stub(on, { selection: 'text' })
    const edited = await typeAt($, 'abc /quote ', 11)
    expect(edited).toEqual({ text: 'abc > text\n\n', cursor: 12 })
  })

  test('まとめて届いた入力（速い入力）でも、スペースで終わっていれば置き換える', async ($, on) => {
    stub(on, { selection: 'text' })
    const edited = await typeAt($, '/quot', 5, 'e ')
    expect(edited).toEqual({ text: '> text\n\n', cursor: 8 })
  })

  test('選択が改行で終わっても、末尾に「> 」だけの行を作らない', async ($, on) => {
    stub(on, { selection: 'first line\nsecond line\n' })
    const edited = await typeAt($, '/quote', 6)
    expect(edited.text).toBe('> first line\n> second line\n\n')
  })

  test('選択が無ければ/quoteとスペースをそのまま残し、その旨をtoastで表示する', async ($, on) => {
    const calls = stub(on, {})
    const edited = await typeAt($, '/quote', 6)
    expect(edited).toEqual({ text: '/quote ', cursor: 7 })
    expect(calls.toasts).toEqual([NO_SELECTION])
  })

  test('選択テキストが空文字なら選択なしとして扱う', async ($, on) => {
    const calls = stub(on, { selection: '' })
    const edited = await typeAt($, '/quote', 6)
    expect(edited).toEqual({ text: '/quote ', cursor: 7 })
    expect(calls.toasts).toEqual([NO_SELECTION])
  })

  test('選択テキストが改行だけなら選択なしとして扱う', async ($, on) => {
    const calls = stub(on, { selection: '\n\n' })
    const edited = await typeAt($, '/quote', 6)
    expect(edited).toEqual({ text: '/quote ', cursor: 7 })
    expect(calls.toasts).toEqual([NO_SELECTION])
  })

  // 選択し直してからスペースを打てば置き換えられるよう、スペースのたびに選択を確かめ直す。
  test('選択が無いまま/quoteの後にスペースを重ねると、そのたびに選択を確かめてtoastで知らせる', async ($, on) => {
    const calls = stub(on, {})
    const edited = await typeAt($, '/quote ', 7)
    expect(edited).toEqual({ text: '/quote  ', cursor: 8 })
    expect(calls.selectionReads).toBe(1)
    expect(calls.toasts).toEqual([NO_SELECTION])
  })

  test('語中の/quote(a/quote)は置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    const edited = await typeAt($, 'a/quote', 7)
    expect(edited).toEqual({ text: 'a/quote ', cursor: 8 })
    expect(calls.selectionReads).toBe(0)
    expect(calls.toasts).toEqual([])
  })

  test('/quoteで始まる別の語(/quotes)は置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    const edited = await typeAt($, '/quotes', 7)
    expect(edited).toEqual({ text: '/quotes ', cursor: 8 })
    expect(calls.selectionReads).toBe(0)
  })

  test('スペース以外の入力では置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    const edited = await typeAt($, '/quote', 6, '\n')
    expect(edited).toEqual({ text: '/quote\n', cursor: 7 })
    expect(calls.selectionReads).toBe(0)
  })

  test('削除で/quoteとスペースが残っても置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    const edited = await ($.prompt as unknown as PromptEditCaller).edit({
      origin: { kind: 'composer' },
      key: { key: 'backspace' },
      text: '/quote x',
      cursor: 8,
      start: 7,
      end: 8,
      inputText: '',
    })
    expect(edited).toEqual({ text: '/quote ', cursor: 7 })
    expect(calls.selectionReads).toBe(0)
  })
})

describe('Tab補完での/quoteの確定（prompt.changeのengine）', () => {
  test('プロンプトの先頭で、/quoとTabで確定した/quoteとスペースを引用（各行頭に「> 」、末尾に改行2つ）に置き換える', async ($, on) => {
    const calls = stub(on, { selection: 'first line\nsecond line' })
    await typed($, '/quo')
    const changed = await changeTo($, '/quote ', 7)
    const quoted = '> first line\n> second line\n\n'
    // 変更はそのまま下（他のプラグインとエンジン）へ渡す。
    expect(calls.changes).toEqual([{ text: '/quote ', cursor: 7, origin: { kind: 'engine' } }])
    expect(changed).toEqual({ text: '/quote ' })
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: quoted, mode: 'replace', cursor: quoted.length })
    expect(calls.toasts).toEqual([])
  })

  test('文の途中でも置き換える', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, 'tt 前置き /quo')
    await changeTo($, 'tt 前置き /quote ', 14)
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: 'tt 前置き > text\n\n', mode: 'replace', cursor: 15 })
  })

  // 補完は、直後にスペースがあれば新しく足さず、カーソルをそのスペースの後ろへ移す（2.1.329の実機で確認）。
  test('直後にスペースがある/quoを補完しても置き換え、後ろの本文はそのまま残す', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, '前 /quo 後ろ', 6)
    await changeTo($, '前 /quote 後ろ', 9)
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: '前 > text\n\n後ろ', mode: 'replace', cursor: 10 })
  })

  test('カーソルより後ろの本文はそのまま残す', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, '前 /quo\n後ろ', 6)
    await changeTo($, '前 /quote \n後ろ', 9)
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: '前 > text\n\n\n後ろ', mode: 'replace', cursor: 10 })
  })

  test('/quoteまで打ってからTabで確定しても置き換える', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, '/quote')
    await changeTo($, '/quote ', 7)
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: '> text\n\n', mode: 'replace', cursor: 8 })
  })

  test('履歴から呼び出した本文の/quoを補完しても置き換える', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await changeTo($, 'abc /quo', 8, { kind: 'history' })
    await changeTo($, 'abc /quote ', 11)
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: 'abc > text\n\n', mode: 'replace', cursor: 12 })
  })

  test('選択が改行で終わっても、末尾に「> 」だけの行を作らない', async ($, on) => {
    const calls = stub(on, { selection: 'first line\nsecond line\n' })
    await typed($, '/quo')
    await changeTo($, '/quote ', 7)
    expect(calls.fills[0]?.text).toBe('> first line\n> second line\n\n')
  })

  test('選択が無ければ/quoteとスペースをそのまま残し、その旨をtoastで表示する', async ($, on) => {
    const calls = stub(on, {})
    await typed($, '/quo')
    await changeTo($, '/quote ', 7)
    expect(calls.fills).toEqual([])
    expect(calls.toasts).toEqual([NO_SELECTION])
  })

  // エンジン自身の拒否理由(dialog・no_composer)はテストで再現できない。
  test('書き戻しを拒否されたらその旨をtoastで表示する', async ($, on) => {
    const calls = stub(on, { selection: 'text', fill: { isFilled: false } })
    await typed($, '/quo')
    await changeTo($, '/quote ', 7)
    expect(calls.fills).toHaveLength(1)
    expect(calls.toasts).toEqual(['プロンプトに挿入できませんでした（理由不明）'])
  })

  // 選択を読む間に打った文字や送信を、補完の直後の本文で上書きしない。
  const changedBoxes: [string, PromptBox][] = [
    ['続けて文字を打った', { text: '/quote x', cursor: 8 }],
    ['送信して空になった', { text: '', cursor: 0 }],
  ]
  for (const [what, box] of changedBoxes) {
    test(`書き戻す前に入力欄が変わっていたら（${what}）、書き戻さない`, async ($, on) => {
      const calls = stub(on, { selection: 'text', box })
      await typed($, '/quo')
      await changeTo($, '/quote ', 7)
      expect(calls.fills).toEqual([])
      expect(calls.toasts).toEqual([])
    })
  }

  // stashの復元など、補完でない書き戻しもengineで届く。
  test('直前の入力欄で/quoteの途中を打っていなければ（下書きの書き戻しなど）、置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, 'abc')
    await changeTo($, 'draft /quote ', 13)
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
    expect(calls.toasts).toEqual([])
  })

  test('直前の入力欄が分からなければ（読み込み直後の書き戻しなど）、置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await changeTo($, '/quote ', 7)
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
  })

  test('補完した語の前後の本文が直前と違えば、置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, 'abc /quo')
    await changeTo($, 'xyz /quote ', 11)
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
  })

  test('語中の/quote(a/quote)は置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, 'a/quo')
    await changeTo($, 'a/quote ', 8)
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
  })

  test('カーソルの直前がスペースでなければ（/quoteの直後など）置き換えない', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, '/quo x', 4)
    await changeTo($, '/quote x', 6)
    expect(calls.fills).toEqual([])
    expect(calls.selectionReads).toBe(0)
  })

  // 履歴の呼び出し・クリア・undo・プラグインのfill（自分の書き戻しを含む）・アプリの入力欄。
  const ignored: PromptChangeInput['origin'][] = [
    { kind: 'history' },
    { kind: 'clear' },
    { kind: 'undo' },
    { kind: 'plugin', name: 'quote-anywhere' },
    { kind: 'app' },
  ]
  for (const origin of ignored) {
    test(`engine以外の変更(${origin.kind})では、カーソルの直前が/quoteとスペースでも置き換えない`, async ($, on) => {
      const calls = stub(on, { selection: 'text' })
      await typed($, '/quo')
      await changeTo($, '/quote ', 7, origin)
      expect(calls.fills).toEqual([])
      expect(calls.selectionReads).toBe(0)
      expect(calls.toasts).toEqual([])
    })
  }

  // 型定義の指示（知らないkindはengineとして扱う）に従う。
  test('知らない種類の変更はengineとして扱い、置き換える', async ($, on) => {
    const calls = stub(on, { selection: 'text' })
    await typed($, '/quo')
    await changeTo($, '/quote ', 7, { kind: 'completion' } as unknown as PromptChangeInput['origin'])
    expect(calls.fills).toHaveLength(1)
    expect(calls.fills[0]).toMatchObject({ text: '> text\n\n', mode: 'replace', cursor: 8 })
  })
})
