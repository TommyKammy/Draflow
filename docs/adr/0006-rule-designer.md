# ADR 0006　Rule Designer／Simulator

- **状態**　採用（2026-12-06）。PO が D-R1c-1〜D-R1c-5 を推奨案で確定した。実装は R1c-01 以降。
- **対象**　新しい任意のパッケージ `packages/rule-designer`（`@draflow/rule-designer`）、`packages/element`（On Error の絞り込みとパラメーターの選択肢の口）、`apps/demo`
- **関連**　機能拡張企画書 v0.3 第6.4節・第11.2節・第13.1節（R1c / U1）、受入ケース R-09・U-01、[R1c 計画](../rules-r1c-plan.md)、[ADR 0001](0001-rules-package.md)、[ADR 0002](0002-rule-node.md)、[ADR 0005](0005-decision-tables-publication.md)

## 背景

企画書 v0.3 は R1c に、headless API と同じ validator・evaluator を使う条件ビルダーとシミュレーターを求めている。編集 → JSON 保存 → 再読込で条件の順序・型・ネスト・参照 revision を保ち、扱えない定義は黙って削除・書換えをせず、読取専用か編集拒否にする（R-09）。R2 では画面を作らず、revision の一覧・差分・保存テスト・決定表の編集を R1c の `rule-designer` に回した（ADR 0005 の6）。

R1c の時点で、次のことが決まっていなかった。

- **範囲。** 企画書の段階は「R1c / U1」で、汎用 Inbox（U1）を含む。一方、受信箱と回答の画面はホストの責務である（D1）。
- **置き場所。** UI パッケージは `@draflow/element` だけで、パラメーターの編集欄に部品を差し込む口がない。
- **schema と読めない定義。** field ID はホストの射影の名前である。検査の誤りには、この版で扱えないものと、扱えるが誤っているものが混ざる。
- **ホストとの境界。** 定義の正本と公開はホストにある（ADR 0005 の5）。

## 決定

### 1. 範囲（PO 決定）

- R1c は、Designer（`draflow.rule` と `draflow.decisionTable`）、Simulator（サンプルでの評価と保存テスト）、管理の画面（revision の一覧・差分・公開前の検査）、エディターとの接続（On Error の絞り込みと Rule の選択）とする。
- **汎用 Inbox（U1）は Draflow では作らない。** 受信箱と回答の画面はホストの責務で（D1）、Draflow は回答を受け取らない。
- **State Designer（S2）は扱わない。** `state` の利用者は Draflow の試験だけである（I1b の D-B4）。
- **Prood への依頼はない。** Prood の Automation Studio は独自の語彙のまま（R1b-04）。R1c の完了は、demo のメモリー上のホストとブラウザ試験で判定する。

### 2. パッケージ（PO 決定）

- 新しい任意のパッケージ `@draflow/rule-designer` に、custom element `<draflow-rule-designer>` として置く。
- 依存は `@draflow/rules`（root・`table`・`manage`）だけとする。`@draflow/element` にも `@draflow/core` にも依存しない。実行時の第三者の依存も持たない。
- element と同じ CSS 変数（`--draflow-*`）と `theme`・`locale`（`en`・`ja`）の属性を受ける。`::part()` の部品名は R1c-02 で決め、公開 API として扱う。
- element には入れない。`<draflow-editor>` の予算（120 KB gzip）と、規則を使わないホストの配布物は変わらない（P-02）。

### 3. schema（PO 決定）

- 入力 schema と出力 schema はホストが渡し、Designer では読取専用とする。新しい定義を作るときも、ホストが schema と `id` を渡す。
- Designer が編集するのは、規則の `when`・`then`、決定表の行（追加・削除・並べ替え・条件・出力）・`default`・`hitPolicy`、共通の `title`・`description` である。
- field の表示名と説明は、ホストが locale ごとに渡す。定義には入れない。

### 4. 読めない定義（PO 決定）

読み込んだ定義を、headless の検査（`validateRuleDefinition`・`validateDecisionTable`）の結果で3つに分ける。

| 分類 | 条件 | 画面 |
| --- | --- | --- |
| 編集できる | 検査に通る | 編集できる |
| 誤りがあるが編集できる | 誤りがすべて、この版で扱えるもの（型の不一致、空のグループ、知らない field、上限超過など） | 誤りを該当箇所に示し、直せる |
| 読取専用 | `unsupported_version`、未知の演算子、未知の項目、文書の形の誤り（plain data でない、循環など）を1つでも含む | 元の JSON を表示する。編集の操作も変更の通知も出さない |

- `metadata` は、どの分類でも読み込んだ値のまま保ち、表示も編集もしない。
- 編集は、読み込んだ文書に対する操作として表す。触っていない部分は読み込んだ値のまま残す。編集せずに保存した文書は、`canonicalJson` が同じで、`diffDefinitions` の変更がない。

### 5. ホストとの境界（PO 決定）

- Designer は定義を保存せず、公開もしない。
- ホストが渡すもの：定義の文書とその revision の digest、schema、field の表示名、保存テスト、revision の一覧と取得。
- Designer が出すもの：
  - `draflow-rule-change`：編集のたびに、文書全体と検査の結果。下書きを保存するかはホストが決める。
  - `draflow-rule-publish`：「公開」の操作で、文書・保存テストと、手元で実行した `checkPublication` の結果。公開と、その可否の最終判定はホストが行う。
- 編集の可否はホストが `readonly` 属性で渡す。表示を隠しても認可にはならない。ホストは公開の処理で権限をもう一度確かめる。
- Simulator は、利用者が入力したサンプルで値付きの trace を表示する。ホストからサンプルを受け取る経路は持たない。サンプルをホストに渡すのは、利用者が保存テストの case として保存したときだけで、その case にも trace は入れない（R-12）。保存した case は、保存テストの文書全体として `draflow-rule-tests-change` で渡す（R1c-04 で決めた）。
- revision の一覧と取得は、ホストが `revisions`（一覧）と `loadRevision`（1つを読む関数）で渡す。形は Prood の公開 API の一覧・取得と同じである。公開の依頼は、Designer が手元で `checkPublication` を通した後にだけ出す。下書きの revision が公開済みと衝突するときは、利用者が「次の revision にする」編集で直す（R1c-05 で決めた）。

### 6. エディターとの接続

- element は、ノード型の `errorModes` を読んで On Error の選択肢を絞る。rule-node に限らない一般の処理である。
- element に、パラメーターの選択肢をホストから受け取る一般の口を足す。Rule Evaluate では、ホストが自分の定義の一覧から `ruleId`・`revision`・`contentDigest` の組を返し、選んだ組が一度に入る。口の形は R1c-06 で、既存の `resourceLocator` 型との関係を確かめてから決める。
  - **R1c-06 で決めた形：** ノード型が `parameterSets`（`{ name, label, description?, parameters }` の配列）で、まとめて入れる最上位のパラメーターを宣言する（core の `NodeType`）。組に入れられるのは値が1つの欄（string・text・code・number・boolean・select・json・hidden）だけで、入れ子の欄は登録の時点で拒否する。ホストは element の `loadParameterSets`（`({ nodeType, typeVersion, set }) => { label, description?, values }[]`、Promise でもよい）で項目を返す。element は項目を宣言した欄の型で確かめ、組のパラメーターをすべて一度に書く。Rule Evaluate は組 `rule` に3項目を宣言する。
  - **`resourceLocator` を使わない理由：** `resourceLocator` は1つの値を `{ __rl, mode, value }` に包んで保存し、一覧はノード型の `methods.listSearch` が返す形である。Rule の固定は、実行時にそのまま読む3つの普通のパラメーターで、包むと保存の形と実行時の読み取りが変わる。一覧もノード型ではなくホストが持つ（ブラウザでノード型のコードを実行しない）。element の `resourceLocator` は今も値を表示するだけで、変えていない。
- element は `@draflow/rules` に依存しない。

## 検討した代替案

| 案 | 採らなかった理由 |
| --- | --- |
| エディターとの接続を R1c から外す | 選べるのに検証で拒否される `continue`（ADR 0002）が続く |
| 部品を element の中に置く | 規則を使わないホストも含め、すべての利用者の配布物が大きくなる |
| 部品を demo の中だけに置く | ホストが使えず、作り直しになる（ADR 0005 で demo だけの画面を採らなかった理由と同じ） |
| Designer で schema も編集する | ホストの射影との突き合わせを Designer の外に別に作る必要がある |
| 検査に通らない定義をすべて読取専用にする | 上限を下げたときなどに、既存の定義を直せなくなる |
| Designer が公開の API を直接呼ぶ | ホストごとの API の形と認証を Designer が知る必要があり、正本の持ち主があいまいになる |

## 結果

- **得られること。** Draflow の定義を、ホストが自分の画面に埋め込める部品で編集・試験・比較できる。検査と評価は headless と同じなので、画面と公開処理で結果が食い違わない。
- **ホストの作業。** 定義の保存・下書き・公開・権限の判定と、schema と表示名の提供はホストに残る。Designer を使わないホストへの影響はない。
- **残ること。** パラメーターの選択肢の口の形は、R1c-06 で決めた（第6節）。大きな決定表は全行を描くと R1c-03 で決めた（上限の 256 行で表示が中央値 83 ms）。`::part()` の部品名は R1c-02 で決め、[rule-designer.md](../rule-designer.md#テーマと部品) に記録した。R1c-07 で demo に Designer のページ（`apps/demo/rules.html`）を足し、R-09・U-01・R-04 をブラウザで確かめて、R1c の項目はすべて終わった。
