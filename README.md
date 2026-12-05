# quote-anywhere

Claude Codeのmodです。マウスで選択した文を、プロンプトに引用（`> `）として差し込みます。プロンプトの先頭でも、書きかけの文の途中でも、キーボードだけで入ります。

## 何をするか

- Claude Codeの画面で文をマウスで選択します。
- プロンプトで`/quote`の後にスペースを打つか、`/quo`などをTabで`/quote`に補完します。
- その`/quote`が、選択した文の引用に置き換わります。各行の頭に`> `が付き、最後に空の行が1つ入ります。
- `/quote`→Enterでは入りません。使い方の知らせが出るだけです。

## 例

選択した文が「関数を2つに分ける」のとき。

何も書いていないプロンプトで`/q`→Tabを押すと、こうなります。

```text
> 関数を2つに分ける

```

「この案だと」と書いた後に` /q`→Tabを押すと、こうなります。

```text
この案だと > 関数を2つに分ける

```

複数の行を選択したときは、行ごとに`> `が付きます。

```text
> 手順は2つ。
>
> 1. ビルドする

```

## 動く条件

- Claude Code v2.1.300以降（このmodが使う機能がそろった版）。v2.1.332で確認しました。
- fullscreenレンダラー（`/tui fullscreen`）。modがマウスの選択を読めるのは、fullscreenのときだけです。

## 入れ方

Claude Codeのプロンプトで、次の2つを実行します。

```text
/plugin marketplace add moyashimegane/quote-anywhere
/plugin install quote-anywhere@quote-anywhere
```

入れた後は、新しいセッションを開くか、`/reload-plugins`を実行します。

外すときは次を実行します。

```text
/plugin uninstall quote-anywhere@quote-anywhere
```

## 知っておくこと

- `/quote`の直前が、文の先頭・空白・改行のときだけ動きます。「a/quote」のような語の途中や、「/quotes」のような別の語では動きません。日本語の後ろで使うときは、`/quote`の前にスペースを入れます。
- 選択が無いときは`/quote `をそのまま残し、知らせを出します。選択し直してスペースを打てば、その場で入ります。
- 文の途中に入れたときは、`> `が行の途中に来ます。
- 日本語入力がオンのままだと`/`が「・」になり、`/quote`を打てません。英字の入力に切り替えてから打ちます。
- ほかのmodが先に`/quote`を登録していると、Tab補完の一覧に出る`/quote`はそのmodのものになります。スペースとTab補完での差し込みは、そのまま動きます。

## テスト

```sh
claude plugin test .
claude plugin validate .
```

## ライセンス

[MIT](./LICENSE)
