# R1c 計画　Rule Designer／Simulator

対象は Draflow main `3fa8323`（H2 の完了後）と Prood `619ccf7`（CI の `prood-integration` の固定コミット）。機能拡張企画書 v0.3 の R1c（第6.4節、第11.2節、第13.1節「R1c / U1」）を実装単位に分解する。

企画書は R1c を「条件ビルダー、シミュレーター」とし、完了条件を「headless API共用、JSON往復、テーマ・操作性・権限を検証」と定めている。受入は R-09（Designer での JSON 往復と未知 AST）と U-01（テーマ・キーボード）である。R2 では画面を作らず、revision の一覧・差分・保存テスト・決定表の編集を R1c に回した（D-R2-6、ADR 0005）。本書は、それらをどこに・どの範囲で作るかを第3節で決めた。PO は 2026-12-06 に D-R1c-1〜D-R1c-5 をすべて推奨案どおりに決定した（R1c-00）。決定は [ADR 0006](adr/0006-rule-designer.md) に記録した。

R1c の到達点は次のとおり。

- **Designer：** `draflow.rule` の条件と、`draflow.decisionTable` の行・出力・ヒットポリシーを画面で編集できる。検査は headless と同じ `validateRuleDefinition`・`validateDecisionTable` で行う。
- **JSON 往復（R-09）：** 編集 → 保存 → 再読込で、条件と行の順序・型・ネスト・参照 revision が保たれる。編集しなかった部分は変わらない。
- **読めない定義：** 未対応の `schemaVersion`・意味論・演算子・未知の項目を含む定義は、読取専用で表示し、元のデータを保持する。黙って削除・書換えをしない。
- **Simulator：** 下書きの定義をサンプル入力で評価し、`matched`・`notMatched`・`invalid` と trace を表示する。保存テストを実行し、サンプルを保存テストの case にできる。
- **管理の画面：** revision の一覧、2つの revision の差分、公開前の検査（`checkPublication`）の結果を表示する。公開そのものはホストが行う（D-R2-5）。
- **エディターとの接続：** Rule Evaluate ノードの On Error の選択肢をノード型の宣言で絞り、固定する Rule をホストの一覧から選べる（ADR 0002 で R1c 以降に回した2点）。

**担当の分け方。** 定義の正本はホストにある（D1、D-R2-5）。Draflow は定義を保存せず、公開もしない。

| 担当 | 作業 |
| --- | --- |
| Draflow | Designer・Simulator・管理の画面の部品。ホストとの境界（読み込み・変更の通知・公開の依頼）。demo とブラウザ試験 |
| ホスト | 定義の保存・下書き・公開・revision の一覧。入力と出力の schema（field ID）の提供。編集してよい人の判定 |

R1c は Draflow だけで完了する。Prood への依頼はない（D-R1c-1）。完了は、demo のテスト用の境界（メモリー上のホスト）とブラウザ試験で判定する。

## 1. 今あるもの

| 部品 | 今の状態 | R1c で使う部分 |
| --- | --- | --- |
| `@draflow/rules` | 検査・評価（root）、決定表（`table`）、digest・差分・保存テスト・公開前の検査（`manage`）。どれも DOM なしの純粋な API | すべて。Designer は独自の検査を持たない |
| `@draflow/element` | 唯一の UI パッケージ。`<draflow-editor>`（open Shadow DOM）、CSS 変数・`::part()`・`theme`・`locale`（`en`・`ja`）の公開契約（[embedding.md](embedding.md)）。予算 120 KB gzip | 見た目と言語の契約に合わせる。パラメーターの編集欄は型ごとに固定の switch（`details/fields.ts`）で、型やパラメーターごとに部品を差し込む口はない |
| If・Filter の条件欄 | `filter` 型の編集欄。演算子は固定の一覧で、`exists`/`notExists` を含む | 使わない。意味が違う（`hasField` と `exists` は逆、ADR 0001）。同じ画面に並べるときの混同を避ける |
| Rule Evaluate ノード（`draflow.ruleEvaluate`） | `ruleId`・`revision`・`contentDigest` で定義を固定する。エディターに専用の表示はない。On Error は `continue` を選べるが、検証で拒否される | 選択肢の絞り込みと Rule の選択（R1c-06） |
| demo | `<draflow-editor>` と標準ノードだけ。rules も rule-node も載っていない。予算 250 KB gzip | Designer の画面を足す（R1c-07、別のページ `rules.html`） |
| ブラウザ試験 | Playwright（Chromium）。キーボードだけの操作、`getByRole`・`getByLabel`、IME の確定、テーマの部品の試験がある | 同じ書き方で足す |

Prood は `@draflow/rules` を、サーバーの公開処理（`checkPublication`・digest）にだけ使う。公開の API（`POST .../rules/publish`、revision の一覧と取得）はあるが、Draflow の定義を編集する画面はない。Prood の Automation Studio の「もし」は Prood 独自の語彙で、`@draflow/rules` に置き換えないと R1b-04 で決めた。

## 2. 何が難しいか

- **往復で壊さないこと。** 条件の順序（`all`・`any` の中）と行の順序は意味を持つ（FIRST は定義順に試す）。定義には `metadata` があり、評価器は解釈しない。画面の状態から文書を作り直すと、触っていない部分の順序・`metadata`・数値の型（整数か）が変わりうる。編集は「読み込んだ文書に対する操作」として表し、触った部分だけを変える。
- **読めない定義の線引き。** 検査の結果には、「この版では扱えない」（`unsupported_version`、未知の演算子・項目）と、「扱えるが誤りがある」（型の不一致、空のグループ、上限超過）が混ざる。前者を編集させると、未知の内容を落として保存しうる。後者を編集させないと、誤りを直せない。
- **schema の持ち主。** 入力 schema の field ID は、ホストが業務の記録から射影する値の名前である（企画書第11.1節「表示名の変更で field ID を変えない」）。画面で field を足したり型を変えたりできると、ホストの射影と合わない定義ができる。
- **trace と値。** 既定の trace は値を含まない（R-12）。Simulator は利用者が入力したサンプルで評価するので、値を見せても漏えいにはならないが、ホストの実データを Simulator に流す経路を作ると、企画書第11.1節（非公開の事実を配布しない）に触れる。
- **大きさ。** 規則の条件は最大 256、決定表の行は最大 256 である（既定の上限）。上限いっぱいの定義でも、編集と再検査が操作を妨げない速さで動く必要がある。

## 3. PO の決定（2026-12-06）

PO は D-R1c-1〜D-R1c-5 を、すべて推奨案どおりに決定した。以下は決定の内容と理由、検討した代替案である。

### D-R1c-1　R1c の範囲

- **決定（推奨案）：** R1c は次の4つとする。
  - Designer（規則と決定表）
  - Simulator（サンプルでの評価と保存テスト）
  - 管理の画面（revision の一覧・差分・公開前の検査）
  - エディターとの接続（On Error の絞り込みと Rule の選択）
- **やらないもの：**
  - **汎用 Inbox（U1）：** D1 で、受信箱と回答の画面はホスト（Prood）の責務と決めた。Draflow は回答を受け取らない。U1 は Draflow では作らず、本書でその判断を記録する。
  - **State Designer（S2）：** I1b の D-B4 で `state` を独立させず、利用者が Draflow の試験だけであることを確かめた。需要が出てから別に計画する。
  - **Prood への組み込み：** Prood の Automation Studio は独自の語彙のまま（R1b-04）。Prood が利用者定義の条件を足す時点で、Designer の部品を使うかを Prood と決める。R1c で依頼書は出さない。
- **理由：** D-R2-6 で R1c に回した画面は、Draflow の定義（`draflow.rule`・`draflow.decisionTable`）を編集する人のためのもので、Draflow の側でしか作れない。U1 と S2 は、需要か責務の点で今 Draflow が作るものではない。
- **代替案：** エディターとの接続を R1c から外し、Designer だけにする。小さくなるが、ADR 0002 の残り（選べるのに拒否される `continue`）が続く。

### D-R1c-2　部品の置き場所

- **決定（推奨案）：** 新しい任意のパッケージ `@draflow/rule-designer` に、custom element（`<draflow-rule-designer>`）として置く。
  - **依存：** `@draflow/rules`（root・`table`・`manage`）だけ。`@draflow/element` にも `@draflow/core` にも依存しない。
  - **見た目と言語：** element と同じ CSS 変数（`--draflow-*`）・`theme`・`locale`（`en`・`ja`）の属性を受ける。`::part()` の部品名は R1c-02 で決めて、公開 API として扱う。
  - **element に入れない：** `<draflow-editor>` の予算（120 KB）と、規則を使わないホストの配布物を変えない（P-02）。Designer を使うホストだけが読み込む。
- **理由：** 企画書は「後続の Web Component は既存の CSS 変数・part・theme・locale の公開契約と調和させる」とし、Rules を Workflow なしで使えることを求める。独立したパッケージなら、Prood のように Workflow エディターを埋め込まないホストも使える。
- **代替案：**
  - **element の中に置く：** エディターの中で Rule を開くのは簡単になるが、すべての利用者の配布物が大きくなる。
  - **demo の中だけに置く：** 最も小さいが、ホストが使えない。R2 で demo だけの画面を採らなかった理由（D-R2-6）と同じく、作り直しになる。

### D-R1c-3　schema の編集

- **決定（推奨案）：** 入力 schema と出力 schema はホストが渡し、Designer では読取専用とする。Designer で編集するのは次の部分である。
  - 規則：`when`（条件）、`then`（定数の出力）
  - 決定表：行（追加・削除・並べ替え・条件・出力）、`default`、`hitPolicy`
  - 共通：`title`・`description`
  - 新しい定義を作るときも、ホストが schema（と `id`）を渡す。field の表示名と説明は、ホストが locale ごとに渡す（定義には入れない）。
- **理由：** field ID はホストの射影の名前で、ホストの外で足すと実行時に `missing_value` か `unknown_field` になる。企画書第11.1節は、field の削除・型変更のときに参照する Rule を検証するよう求めており、これはホストの業務の変更として扱うものである。
- **代替案：** Designer で schema も編集できるようにする。単独で定義を作れるが、ホストの射影との突き合わせを Designer の外に別に作る必要がある。

### D-R1c-4　読めない定義の扱い

- **決定（推奨案）：** 読み込んだ定義を検査し、結果で3つに分ける。
  - **編集できる：** 検査に通る。
  - **誤りがあるが編集できる：** 誤りがすべて「この版で扱える」もの（型の不一致、空のグループ、知らない field、上限超過など）。誤りを該当箇所に示し、直せるようにする。
  - **読取専用：** `unsupported_version`、未知の演算子、未知の項目、文書の形の誤り（plain data でない、循環など）を1つでも含む。元の JSON を表示し、編集の操作と変更の通知を出さない。
  - **`metadata`：** どの場合も、読み込んだ値をそのまま保つ。Designer は表示も編集もしない。
- **理由：** 企画書は「理解できない定義は読取専用または編集拒否にし、元データを保持する」と定める。読取専用でも内容を見られるほうが、拒否するより原因を調べやすい。「扱えるが誤りがある」まで読取専用にすると、上限を下げたときなどに既存の定義を直せなくなる。
- **代替案：** 検査に通らない定義はすべて読取専用にする。線引きは単純だが、上の理由で直せない定義が出る。

### D-R1c-5　ホストとの境界

- **決定（推奨案）：** Designer は定義を保存しない。ホストが次の境界を渡す。
  - **読み込み：** 定義の文書（とその revision の digest）、schema、field の表示名、保存テスト。
  - **revision の一覧と取得：** 管理の画面で使う（Prood の公開 API の一覧・取得と同じ形）。
  - **変更の通知：** 編集のたびに `draflow-rule-change` イベントで、文書全体と検査の結果を出す。下書きを保存するかはホストが決める。
  - **公開の依頼：** 「公開」の操作で `draflow-rule-publish` イベントを出す。中身は文書と保存テストと、Designer が手元で実行した `checkPublication` の結果である。公開と、その可否の最終判定はホストが行う（D-R2-5）。
  - **編集の可否：** ホストが `readonly` 属性で渡す。表示を隠しても認可にはならないので、ホストは公開の処理で権限をもう一度確かめる（企画書第11.2節）。
- **理由：** 定義の正本をホストに置く決定（D-R2-5）を保つ。element でも、Workflow の保存先はホストが渡す保存アダプターが決め、エディターは保存先を持たない。Designer は保存の手段も持たず、変更をイベントで知らせるだけにする。
- **代替案：** Designer が公開の API を直接呼ぶ。ホストごとの API の形と認証を Designer が知る必要があり、正本の持ち主があいまいになる。

## 4. 設計の要点

- **文書の操作：** Designer の状態は「読み込んだ文書」と「それに対する操作の列」である。操作は、条件の追加・削除・移動・演算子と値の変更、行の追加・削除・移動、出力の変更などで、純粋な関数として DOM なしで試験する（R1c-01）。触っていない部分は、読み込んだ値のまま残す。
- **往復の判定：** 「編集せずに保存した文書」と「読み込んだ文書」は、`canonicalJson` が同じで、`diffDefinitions` の変更がない。1か所を編集したら、`diffDefinitions` にはその変更だけが出る。
- **数値：** `integer: true` の field と出力には、整数でない値・安全な整数の範囲外の値を入れられない。入力欄で丸めず、誤りとして示す（R-11）。
- **新しい行の ID：** 決定表の行を足すときは、表の中で重ならない ID を作る。既存の行の ID は変えない（trace・差分・保存テストが行を ID で呼ぶため）。
- **Simulator の trace：** 利用者が入力したサンプルでは、値付きの trace（`conditionsWithValues`）を表示する。Designer はホストからサンプルを受け取る経路を持たない。サンプルをホストに送るのは、利用者が保存テストの case として保存したときだけで、その case にも trace は入れない（R-12）。
- **On Error の絞り込み：** element がノード型の `errorModes` を読んで選択肢を絞る。rule-node に限らない一般の処理で、element は rules に依存しない。
- **Rule の選択：** element に、パラメーターの選択肢をホストから受け取る一般の口を足す（例：`parameterOptions(nodeType, parameter)`）。ホストは自分の定義の一覧から、`ruleId`・`revision`・`contentDigest` の組を返す。固定の3項目は今と同じく literal で、選んだ組が一度に入る。

## 5. Issue 分割

1 issue = 1 delta とする。どれも Draflow だけで完了する。

| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| R1c-00 | 本書の決定の記録（完了） | `docs/rules-r1c-plan.md`、`docs/adr/0006-rule-designer.md` | D-R1c-1〜D-R1c-5 の PO の決定が記録される |
| R1c-01 | 文書のモデル（DOM なし）（完了） | `packages/rule-designer/src/model/*` | 操作の純粋関数、D-R1c-4 の3分類、往復の判定（第4節）を Node の試験で確かめる。`metadata`・未知の内容を保つ |
| R1c-02 | 条件ビルダー（規則）（完了） | `packages/rule-designer/src/*` | `all`・`any` と葉の編集。field は schema から、演算子は型に合うものだけ、値は型どおり。誤りを該当箇所に示す。キーボード・`theme`・`locale`・部品名 |
| R1c-03 | 決定表の編集（完了） | 同上 | 行の追加・削除・並べ替え、`hitPolicy`・`default`、出力の型。行の ID を保つ。出力の編集欄は規則の `then` と共通にし、ここで規則の `then` も編集できるようにする（R1c-02 から移した） |
| R1c-04 | Simulator（完了） | 同上 | サンプル入力の欄（schema から作る）、評価の結果と trace、ヒットした行。保存テストの実行と、サンプルからの case の作成 |
| R1c-05 | 管理の画面（完了） | 同上 | revision の一覧、2つの revision の差分（`diffDefinitions`）、公開前の検査の結果、`draflow-rule-publish` |
| R1c-06 | エディターとの接続（完了） | `packages/element/src/details/*`、`packages/core/src/node.ts`（必要なら） | On Error の選択肢が `errorModes` に絞られる。ホストの一覧から Rule を選ぶと3項目が一度に入る。element が rules に依存しない |
| R1c-07 | demo とブラウザ試験（完了） | `apps/demo/*`、`apps/demo/test/rule-designer*.spec.*` | メモリー上のホストで、R-09 の往復、読めない定義の読取専用、キーボードだけの操作、テーマの部品、Node と同じ評価の結果（R-04）をブラウザで確かめる |

**順序：**
- R1c-00 を最初に出す（PO の決定を記録済み）。
- R1c-01 → R1c-02・R1c-03（並行してよい）→ R1c-04 → R1c-05。
- R1c-06 は R1c-00 の後で、ほかと並行してよい。
- R1c-07 は R1c-05 と R1c-06 の後。試験は各 Issue で足し、R1c-07 で demo の画面と通しの試験をまとめる。

## 6. 受入ケースとの対応

| 受入ケース | 確認する Issue | 方法 |
| --- | --- | --- |
| R-09 Designer での JSON 往復と未知 AST | R1c-01、R1c-07 | 操作の試験（Node）と、ブラウザでの保存 → 再読込。未対応の定義が読取専用になり、元の JSON が変わらない |
| U-01 テーマ・キーボード | R1c-02〜R1c-05、R1c-07 | キーボードだけで条件・行を編集し、Simulator を実行する。focus の戻り、ラベル、入力の誤りの表示、`theme`・`locale`、部品名 |
| R-04 Node とブラウザの同値 | R1c-04、R1c-07 | Simulator の結果が、同じ fixture の Node の結果と同じ |
| R-11 整数 | R1c-02〜R1c-04 | 整数の field に小数・範囲外の値を入れると誤りになり、丸めない |
| R-12 既定の trace | R1c-04 | ホストに渡す保存テストの case に trace を入れない。値付きの trace は画面だけ |
| P-02 従来構成への非混入 | R1c-02、R1c-06 | element の予算と、rules・`table`・`manage` の予算が変わらない。rule-designer は element にも core にも依存しない |

## 7. 計測

- **サイズ：** `@draflow/rule-designer` を rules を外部にして単独でバンドルし、計測値 +20% を予算にする。R1c-02〜R1c-05 で改める。
  - **R1c-07：** demo に Designer のページ（`rules.html`）を足して、demo の JS は 83.8 KB（85,776 B）から 120.1 KB（122,937 B）gzip になった。ワークフローのページが読むのは 83.8 KB（85,828 B。2 つのページが共有する modulepreload の polyfill 399 B を別のファイルに分けたため +52 B）で、rules も Designer も含まない。Designer のページは 36.6 KB（37,508 B。`@draflow/rules` を含む）である。予算 250 KB は変えない（2 つのページを合わせても半分に収まる）。rule-designer は 25.4 KB で、予算 30.2 KB は変えない（R1c-05 で見直すとした予算は、R1c-06・R1c-07 で Designer に足したものがないので据え置く）。element・rules の各入口・rule-node の値は変わらない。
  - **R1c-06：** element（core を外部）は 49.8 KB（51,005 B）から 51.4 KB（52,593 B）gzip になった（+1,588 B）。予算 120 KB は変えない。rule-designer・rules の各入口・rule-node の値は変わらない。demo は 83.6 KB gzip（Rule Evaluate は載せていない）。
  - **R1c-05：** 管理の画面を足して 25.2 KB（25,813 B）gzip。予算を 30.2 KB にした（Codex の指摘への対応の後は 25.3 KB、25,893 B）（Designer の画面はこれで揃うので、以後は R1c-07 で見直す）。`@draflow/rules` を含めてホストが組み込んだときは 33.8 KB gzip（`pnpm package:check` の文書の例）。element・rules の各入口・demo の値は変わらない。
  - **R1c-04：** Simulator を足して 21.0 KB（21,531 B）gzip（Codex の指摘への対応で、保存前の検査と記述子での読み取りを足した後。最初は 21,301 B）。予算を 25.2 KB にした。`@draflow/rules/manage`（保存テストの実行）を新たに外部として使う。element・rules の各入口・demo の値は変わらない。
  - **R1c-03：** 決定表と出力の編集を足して 16.3 KB（16,668 B）gzip。予算を 19.6 KB にした。`@draflow/rules` を含めてホストが組み込んだときは 20.1 KB gzip。element・rules の各入口・demo の値は変わらない。
  - **R1c-02：** 文書のモデルと `<draflow-rule-designer>` を合わせて 12.9 KB（13,253 B）gzip（Codex の指摘への対応で、値ごとの入力欄・不完全な条件の表示・JSON の表示の上限・条件のない規則の修正・改行を含む値の入力と改行文字の保持・丸まる小数の拒否・入力中の文字の保持を足した後。最初は 11,673 B）。予算を 14.8 KB にした。`@draflow/rules` を含めてホストが組み込んだときは 16.8 KB gzip（`pnpm package:check` の文書の例）。element・rules の各入口・demo の値は変わらない（demo は Designer を載せていない）。
  - **R1c-01：** 文書のモデルだけで 3.22 KB（3,300 B）gzip（Codex の指摘への対応で、値の厳密な検査と読める深さの上限を足した後。最初は 3,121 B）。予算を 3.7 KB にした。rules の各入口・element・demo の値は変わらない。element の 120 KB は変えない（R1c-06 の増分を記録する）。demo の 250 KB は R1c-07 で見直す（変えなかった）。
- **画面の速さ：** 上限いっぱいの定義（条件 256、行 256）で、初回の表示と、1回の編集から再検査・再表示までの時間を、headless Chromium で計測する。予算は R1c-02・R1c-03 の計測で決め、`bench` に置く。
  - **R1c-02：** 条件 256 の規則で、初回の表示が中央値 50 ms、値の1回の編集から再検査・再表示（2フレーム）までが中央値 33 ms（手元の macOS、8回）。予算は CI の余裕を見て、表示の中央値 150 ms、編集の中央値 100 ms・p95 200 ms とした（`apps/demo/bench/rule-designer.spec.mjs`、`pnpm bench:canvas` で走る）。
  - **R1c-03：** 行 256（各行に条件1つと3項目の出力）の決定表で、初回の表示が中央値 83 ms、出力の値の1回の編集から再検査・再表示までが中央値 34 ms（同じ条件、8回）。全行を描いて予算に収まるので、見えている範囲だけを描く方式は採らない（第9節）。予算は表示の中央値 250 ms、編集の中央値 100 ms・p95 200 ms とした。
  - **R1c-05：** 差分の欄は描き直しのたびに `diffDefinitions` を実行する。行 256 の決定表に比べる revision を渡した計測を `bench` に足し、表示 100 ms・編集 50 ms（中央値）で、予算は変えない。条件 256 の規則は変わらない（表示 50 ms・編集 33 ms）。
  - **R1c-04：** Simulator は描き直しのたびに下書きをサンプルで評価する。同じ計測で、条件 256 の規則は表示 52 ms・編集 33 ms、行 256 の決定表は表示 85 ms・編集 50 ms（中央値）で、予算は変えない。

## 8. R1c でやらないこと

- 汎用 Inbox（U1）。D-R1c-1 のとおり、Draflow では作らない。
- State Designer と定義の移行支援（S2）。
- schema の編集（D-R1c-3）。
- 定義の保存・公開・権限の判定（ホストの責務、D-R1c-5）。
- Prood の画面への組み込みと、Prood への依頼。
- If・Filter の条件欄の置き換え。旧 Workflow の条件は `strict/1` に自動変換しない（企画書第6.4節）。
- COLLECT、動的な出力式、Rule 間の参照（企画書第6.5節）。

## 9. 未決事項

- ~~`::part()` の部品名と、element と共通にする部品の範囲~~：R1c-02 で決めた。部品名は [rule-designer.md](rule-designer.md#テーマと部品) に記録した。element と共通にするのは CSS 変数だけで、部品名は Designer 独自とした（element の部品は Workflow の画面の構造を指すため）。
- ~~決定表の大きな表での表示の方式（全行を描くか、見えている範囲だけを描くか）~~：R1c-03 で決めた。全行を描く。上限の 256 行で表示が中央値 83 ms に収まり（第7節）、全行が DOM にあるほうが、ページ内検索・支援技術・キーボードでの移動が素直に働く。
- ~~element の「パラメーターの選択肢をホストから受け取る口」の形~~：R1c-06 で決めた。ノード型の `parameterSets` と element の `loadParameterSets` である。`resourceLocator` は使わない（[ADR 0006](adr/0006-rule-designer.md) 第6節）。

## 10. 実施の記録

### R1c-00（決定の記録）

- PO は 2026-12-06 に D-R1c-1〜D-R1c-5 をすべて推奨案どおりに決定した。
- 決定は [ADR 0006](adr/0006-rule-designer.md) に記録した。ADR 0002 の「エディターは未対応」と、ADR 0005 の「管理画面（PO 決定）」に、R1c で扱う形を追記した。

### R1c-01（文書のモデル）

- **パッケージ：** `packages/rule-designer`（`@draflow/rule-designer` 0.1.0）を足した。依存は `@draflow/rules` だけで、R1c-01 の部分は DOM・IO・時計を使わない（tsconfig の `lib` は ES2022 だけ）。
- **draft：** `openDraft(document, { limits, tableLimits })` が、ホストの読み込んだ定義を開く。
  - 種類は `schema` で決める（`rule`・`decisionTable`・`unknown`）。`schema` は自身のデータ項目として読み、getter は実行しない（getter の文書は plain data でないので読取専用）。
  - 状態は `valid`・`invalid`・`readOnly`（D-R1c-4）。
    - 読めるかどうかは、上限を外した検査で文書の形だけを見て決める。ホストの上限を超えた定義は `invalid` で、読取専用にはしない。
    - 読取専用になるのは、`unsupported_version`、未知の演算子・項目・ヒットポリシー・field の型、条件として読めない値、plain data でない値、検査の件数の上限（100件）を超えたとき、または Designer が編集しない部分（schema、`id`、`revision` など）の誤りである。決定表の `rows` がない、または配列でないときも、行の操作が届かないので読取専用にする（空の配列は行を足して直せるので、編集できる誤り）。
    - 規則の `then` と `outputSchema` の片方だけがあるときは、`then` を足すか消して直せるので、編集できる誤りとして扱う。規則や行に `when` がないときも、条件を置けば直せるので編集できる誤りとする。
    - 入れ子は条件の深さ 256（既定の上限の16倍、JSON の入れ子で 520）までを読む。それより深い文書は、条件でも `metadata` でも読取専用にする。検査と写しの手間が有限になり、深い文書でスタックやメモリーが尽きない（深さ 50,000 の `metadata` でも開ける）。
  - 読める定義は写して持つ（キーの順序と `-0` を保つ）。読取専用の定義は、渡された値をそのまま持ち、写さない。
  - `issues` は、ホストの上限での `@draflow/rules` の検査結果である。パスは JSON Pointer で、編集の場所の指し方と同じ。
- **編集：** `applyEdit(draft, edit)` が新しい draft を返し、渡した draft は変えない。
  - 操作は、条件の挿入・削除・移動・置換、グループの種類の変更・包む・ほどく、出力の設定・削除、行の挿入・削除・移動、`default`・`hitPolicy`・`title`・`description` の設定である。場所は issue と同じ JSON Pointer で指す。
  - 写すのは、変えた部分までの経路だけである。ほかの部分（`metadata` を含む）は開いたときの値のままで、キーの順序も変わらない。
  - 行を足すときは、表のどの行とも重ならない ID（`row-N`）を作る。既存の行の ID は変えない。
  - 結果を毎回検査し直す。誤りが残る編集（空のグループ、整数でない値など）は受け付けて、`invalid` として示す。値は丸めない（R-11）。
  - 次の編集は受け付けない：
    - 読めない内容が残る編集（未知の演算子、未知のヒットポリシーなど）は `unreadable_result`。Designer は、開けないものを書かない。
    - plain data でない値（`Date`、関数、`NaN`、自分を含む値、同じオブジェクトを2回以上含む値（共有された参照は写すたびに増え、小さな値でも指数的に大きくなる。headless の検査も拒否する）、穴のある配列、getter、列挙できない項目、symbol のキー、プロトタイプに届くキー（`__proto__`・`constructor`・`prototype`。代入するとキーが消えて検査を通ってしまう）、`undefined`、読める深さを超える入れ子）は `invalid_value`。黙って別の値に変えない。
  - `replaceCondition` は、ない `when`（規則の根、行の根）にも条件を置ける。ほかの操作は、ある条件だけを指す。
- **補助：** `operatorsFor(field)` は、field に使える演算子を返す。検査が受け付ける組み合わせと一致することを、すべての field と演算子で確かめた。
- **試験：** `packages/rule-designer/test/model.test.ts`（46件）と `boundary.test.ts`（4件）。
  - 編集せずに開いた文書は、`canonicalJson` が同じで、`diffDefinitions` の変更がない。1か所の編集では、`diffDefinitions` にその変更だけが出る。
  - JSON で保存して開き直しても、同じ文書になる（R-09）。開いた値は凍結しても書き換えられない。
  - 読取専用になる17の場合と、循環する値、読める深さを超える文書（深さ 50,000 まで）。
- **配布物：** `package:check` に足した。tarball から入れた `@draflow/rule-designer` が決定表を開き、行を足す。
- **確かめたこと：** `pnpm typecheck`、vitest 761件、`pnpm size`、`pnpm package:check`。

### R1c-02（条件ビルダー）

- **要素：** `<draflow-rule-designer>` を足した。`@draflow/rule-designer/define` を読み込むと登録され、`defineRuleDesigner()` でも登録できる。パッケージの入口は読み込んでも何も登録しないので、Node でも使える（`pnpm package:check` で確かめる）。
  - プロパティは `definition`・`fieldLabels`・`options`、読取専用の `status`・`issues`。属性は `locale`・`theme`・`readonly`。編集のたびに `draflow-rule-change`（文書全体の写し、種類、分類、検査の結果）を送る。使い方は [rule-designer.md](rule-designer.md) にまとめた。
  - 規則の条件・タイトル・説明を編集する。決定表と出力（`then`）は、今はそのまま表示する。出力の編集欄は決定表の出力と共通にするので、R1c-03 に移した。
  - 読取専用の定義は、元の JSON を表示し、入力欄もボタンも出さない。`readonly` 属性では、すべてを表示して入力欄を無効にし、ボタンと通知を出さない。
- **条件：** グループの種類の切り替え、条件とグループの追加、上下の移動、削除、グループの解除。条件が1つの規則に条件を足すと、まとめて「すべてを満たす」のグループになる（`wrapCondition` と `insertCondition` を1回の変更として送る）。グループの中に足すグループは、外側と逆の種類で始める。
- **項目・演算子・値：** 判断は DOM なしの `src/leaf.ts` に置き、Node で試験した（`leaf.test.ts`、14件）。
  - 項目は入力 schema の field から選ぶ。schema にない field の条件は「不明な項目」として表示し、選び直せる。
  - 演算子は `operatorsFor` の結果だけを出す。今の演算子が合わないとき（必須の field に「値がない」など）は、それも出して誤りを示す。
  - 項目や演算子を変えたとき、値は型が合えば残し、合わなければ型の既定値（`''`・`0`・`true`）にする。別の型に変換しない。「いずれかに等しい」の空の一覧（何にも一致しない）は、空のまま残す（Codex の指摘）。
  - 数値は丸めない。小数を整数の field に入れると、検査の `not_integer` をその条件に示す（R-11）。数値として読めない文字列（`0x10`・`1,000` など）と、安全な範囲を超える整数（書いた値と違う数値になる。`9007199254740993.0` や `9.007199254740993e15` と書いても同じ）と、整数に丸まってしまう小数（`9007199254740990.5`・`1e-400`。検査が整数と見なし、書いたのと違う閾値になる。Codex の指摘）は、文書に入れず入力欄で知らせる。
  - 「いずれかに等しい」の値は、1つずつ入力欄を持つ（追加・削除のボタン付き）。1つの値を編集しても、ほかの値（空文字列、改行を含む文字列、前後の空白を含む）はそのまま残る。文字列の値は、1行から始まり行の数に合わせて伸びる複数行の欄で編集する。1行の入力欄は貼り付けた改行を落とすので使わない（Codex の指摘）。Enter で確定し、Shift+Enter で改行する。入力メソッドの変換を確定する Enter では確定しない。複数行の欄は改行をすべて `\n` として持つので、確定するときに元の値の改行文字を戻す（`withLineBreaks`）。改行がすべて `\r\n`（またはすべて `\r`）の値は、編集してもどの行もその改行文字を保つ。種類が混ざった値は、文字を変えなければそのまま残し、編集すると `\n` になる（Codex の指摘。文字列は厳密に比べるので、触っていない値が変わると一致する入力が変わる）。演算子を変えたとき、消える値の欄が送る `change` は、値の形（1つか一覧か）が合わないので無視する。
  - 項目や演算子が欠けた条件、型の違う条件（`missing_property`・`invalid_type`）も、空の選択肢として表示し、選べば直せる（`asLeaf`）。グループの中にあれば、移動・削除のボタンも出す。
  - 規則に `when` がないとき（`missing_property`）は「条件がありません」と示し、「条件を追加」で最初の field の条件を入れる。`{ "all": 3 }` のように条件として読めない値（`invalid_type`）はそのまま表示し、「条件に置き換える」で置き換えられる（Codex の指摘）。
- **誤りの位置：** 検査の issue を、パスが入る最も深い条件に示す。入力欄に `aria-invalid` と `aria-describedby` を付ける。条件の外の誤りは上にまとめる。
- **読取専用の表示：** 見出しの名前と JSON の表示は、自身のデータ項目を記述子から読む。getter や `toJSON` は実行せず、`[accessor]` と示す。
  - 同じオブジェクトは1回だけ書き出す。自身の中への参照は `[circular]`、すでに書いた物への参照は `[shared]` と示す。共有の参照を重ねた定義（`{ a: v, b: v }` を繰り返す）でも、文字数がオブジェクトの数に比例して収まる（Codex の指摘。最初は共有の参照を毎回展開し、16 個のオブジェクトで約 5.7 MB になった）。書き出す値は 10,000 個までで、その先は `…` で切る。
- **描き方：** 編集のたびに全体を組み立て、表示中の DOM に差分だけを当てる（`src/element/dom.ts` の `morph`）。要素は `data-focus`（`pointer#role`）と `data-pointer` で同じものと見なす。イベントは shadow root で1回だけ受け、そのときの draft を pointer で読む。
  - 入力して確定していない文字（Enter か `change` で確定する）は、キーごとに覚えておく。ホストが `fieldLabels`・`options`・`locale`・`theme` を変えて描き直しても、その文字を残す。編集とホストによる `definition` の代入では、覚えた文字を捨てる（Codex の指摘）。
  - 全体を置き換える最初の作りでは、値を入力して Tab で離れると focus が値の欄に戻り、値を入力してすぐボタンを押すとクリックが失われた。差分を当てる作りに改め、2つの場合をブラウザ試験に加えた。
  - 子の対応は順番どおりだが、`data-slot`（`issues`・`error`・`actions` など）も鍵として扱い、誤りの一覧が現れたり消えたりしても、後ろのボタンの要素を保つ（Codex の指摘）。保つ要素は動かさない。
  - 入力欄・選択欄の値は、子を合わせる前に読む。新しい選択肢は組み立てた側から移すので、後で読むと選択欄が別の選択肢を返していた（Codex の指摘。schema に項目を足した定義を代入すると、項目の欄が違う項目を示した）。
- **見た目：** element と同じ `--draflow-*` の CSS 変数を受ける。部品名は `designer`・`header`・`title`・`status`・`conditions`・`output`・`group`・`condition`・`values`・`control`・`button`・`add-button`・`issues`・`issue`・`source` とし、公開 API として扱う。
- **境界：** 境界の試験を、文書のモデル（clock・乱数・IO・DOM なし）と要素（DOM を使うが clock・乱数・IO・保存なし）に分けた。tsconfig の `lib` に DOM を足した。依存は `@draflow/rules` だけのまま。
- **試験：**
  - Node：`leaf.test.ts`（14件）、`boundary.test.ts`（6件）。`model.test.ts` は変わらない。
  - ブラウザ：`apps/demo/test/rule-designer.spec.mjs`（18件）。dist を esbuild で束ねて空のページに置き、demo と element を使わない。キーボードだけでの値・演算子・項目の変更と追加・移動・削除（focus の移り先を含む）、文書全体とキーの順序と `metadata` の保持、整数の誤りと丸めないこと、不明な項目の修正、1つの条件とグループの行き来、読取専用（getter を実行しない）、`readonly`、日本語・テーマ・部品、「いずれかに等しい」の値ごとの編集、欠けた条件の修正、誤りの一覧が変わるときのクリック、共有の参照と大きな定義の読取専用の表示、条件のない規則と壊れた条件の修正、schema に足した項目を選ぶ定義の代入、改行を含む値の貼り付けと入力、`\r\n`・`\r` の保持、表示だけの描き直しでの入力中の文字の保持。10回の繰り返しで安定。
  - 速さ：`apps/demo/bench/rule-designer.spec.mjs`（第7節）。

### R1c-03（決定表と出力の編集）

- **出力の編集欄：** 規則の `then`、行の `then`、既定の出力（`default.then`）を、1つの編集欄で出力 schema どおりに編集する。判断は DOM なしの `src/output.ts` に置き、Node で試験した（`output.test.ts`、6件）。
  - `outputPlace` が pointer から出力とその中の位置を、`schemaAt` がその位置の schema を返す。`withPart` は1か所を変えた出力を返し、経路の入れ物だけを写す（キーの順序を保ち、新しい項目は末尾。`__proto__` などのキーも普通のキーとして置く）。編集は出力全体の `setOutput`（既定の出力は `setDefault`）として送る。
  - 新しい出力・項目・要素は `defaultOutput` で作る。`''`・`0`・`false`、オブジェクトは必須の項目だけ（schema の順）、配列は空。null は入れない。
  - 真偽値・数値・文字列の入力は、条件の値と同じ扱いである（`parseScalar` で丸めず、`withLineBreaks` で改行文字を戻す）。オブジェクトの省略できる項目は足し引きでき、配列の要素は追加・上下の移動・削除ができる（`maxItems` まで）。null を許す値は「null」のチェックボックスで切り替える。型の違う値はそのまま表示し、既定値に置き換えられる。
  - 規則の出力の有無の誤り（`output_schema_without_then`・`then_without_output_schema`）は、パスが schema を指すが、出力の欄に示して「出力を追加」「出力を削除」で直す。
- **決定表：** ヒットポリシーの選択、行の追加・上下の移動・削除、既定の出力の追加・削除。各行の条件は規則と同じ条件ビルダーで編集する。
  - 行の ID は表示だけで変えない。新しい行の ID は文書のモデルの `row-N`（表のどの行とも重ならない番号）。
  - 行を足すと、その条件の項目へ focus が移る。移動の後は同じボタン、削除の後は次の行の「削除」（なければ前の行、なければ「行を追加」）へ移る。
  - `no_rows`・`too_many_rows`・`duplicate_id` の文言を足した。
- **描き方：** 全行を描く（第7節・第9節）。描き直しが DOM を差し替えている間に、消える入力欄が送る `change`・`input` は無視する。ホストが `definition` を代入したとき、focus のあった値の欄が古い値を新しい定義に書き込み、描き直しの途中でさらに描き直して出力の欄が空になっていた（試験を書く途中で見つけた）。
- **部品名：** `rows`・`row`・`default`・`output-object`・`output-list`・`output-value` を足した。
- **試験：**
  - Node：`output.test.ts`（6件）。`boundary.test.ts` の文書のモデルに `src/output.ts` を加えた。
  - ブラウザ：`apps/demo/test/rule-designer-table.spec.mjs`（6件）。キーボードでの行の追加・移動・削除と ID の保持、ヒットポリシー、触っていない部分とキーの順序の保持、行の条件の編集、出力の文字列・整数（丸めない、誤りの表示）・省略できる項目・null・配列（上限・移動・削除）、既定の出力、規則の出力の追加と削除、型の違う出力・出力のない行・行のない表の修正、`readonly`・日本語・部品。R1c-02 の試験（18件）と合わせて10回の繰り返しで安定。
  - 速さ：`apps/demo/bench/rule-designer.spec.mjs` に行 256 の決定表を足した（第7節）。
- **確かめたこと：** `pnpm typecheck`、vitest 790件、`pnpm size`、`pnpm package:check`、ブラウザ試験 24件（10回の繰り返し）、`bench`。

### R1c-04（Simulator）

- **ホストとの境界（ここで決めた）：** 保存テストは、ホストが `tests` プロパティで渡す（`draflow.ruleTests`）。サンプルを case として保存すると、case を末尾に足した文書全体を `draflow-rule-tests-change` で返す。保存するかはホストが決める（D-R1c-5 の「変更の通知」と同じ形）。サンプルと値付きの trace は画面にだけ置き、case には入力と期待する結果だけを入れる（R-12）。`readonly` のときも試行と保存テストの実行はでき、case の保存だけを出さない。
- **判断の置き場所：** DOM なしの `src/simulate.ts` に置き、Node で試験した（`simulate.test.ts`、7件）。
  - `sampleFor` が入力 schema からサンプルを作る（必須の field は `false`・`0`・`''`、省略できる field は「与えない」）。schema が変わっても、型の合う値は残す。`inputOf`・`sampleFromInput` がサンプルと入力を行き来する。schema にない field や型の違う値を持つ入力はサンプルに戻さない。
  - `simulate` は `evaluateRule`・`evaluateDecisionTable` を `trace: 'conditionsWithValues'` とホストの上限で呼ぶ。下書きには digest がないので、`contentDigest` は `'draft'` とする。`runTests` は `runSavedTests` を同じ上限で呼ぶ。
  - `withCase` は、渡された文書の最上位だけを記述子で写して case を足す。既存の case や `metadata` は辿らず、getter も実行しない。キーの順序を保つ。case の ID は重ならない `case-N`、`expect` は結果の状態と、出力・ヒット・最初の誤りのコード。`canAddCase` が偽の文書（`cases` が配列でないなど）は書き換えない。
- **画面：** 定義の下に Simulator を置く。サンプル入力（field ごとの与え方と値）、結果（状態・ヒット・出力・誤り）、trace（入れ子の深さ、真・偽・評価せず・無効、読んだ値）、保存テスト（一覧・実行・入力を使う・case の保存）。ヒットした行には「サンプルが一致」を示す。
  - 定義に誤りがある間は評価せず、保存テストの実行と case の保存も押せない（評価すると定義の誤りが結果に出て、サンプルの結果と区別できないため。画面で確かめる途中で見つけた）。
  - 条件が比べる値が与えられていない（`missing_value`）・null（`null_value`）ときは、strict の意味論で「無効」になる。結果の誤りには、確かめ方（「値がある」「null である」など）を案内する文言を足した。
  - サンプルの真偽値を「値」に切り替えたときの既定値を、条件の既定値（`true`）ではなくサンプルの既定値（`false`）にそろえた（試験で見つけた）。
- **Codex の指摘への対応：**
  - case を足した文書を保存の前に `runSavedTests` で検査し、通らない文書（上限を超える文字列、257件目の case など）は送らずに理由を示す。送ると、その文書ではどの case も実行できなくなる。
  - `options` を代入したら、前の上限で得た保存テストの結果を捨てる。
  - ホストの case（ID・名前・期待・入力、配列の要素）を記述子で読み、getter を実行しない。`withCase` も既存の case を記述子のまま写す。
  - サンプルに読めない文字が残っている間は、case を保存できない。その field は前の値のままなので、画面と違う入力の case になっていた。
- **部品名：** `simulator`・`sample`・`result`・`tests` を足した。
- **試験：**
  - Node：`simulate.test.ts`（7件）。`boundary.test.ts` の文書のモデルに `src/output.ts`・`src/simulate.ts` を加え、`@draflow/rules/manage` の読み込みを許した。
  - ブラウザ：`apps/demo/test/rule-designer-simulator.spec.mjs`（6件）。画面の結果（状態・出力・行ごとと条件ごとの trace）を、同じ定義と入力を Node で `packages/rules/dist` から評価した結果と比べる（R-04）。サンプルの編集（Enter での確定、null、真偽値、与えない、読めない文字）、ヒットした行の表示、field の表示名つきの誤り、編集した定義での評価し直し、誤りのある定義、保存テストの実行（合格・食い違い・読めない入力）、入力を使う、case の保存（文書全体とキーの順序の保持、trace を含まないこと（R-12）、ID、名前、無効のサンプル）、文書がないときの新しい文書、書き換えない文書、`readonly`・日本語・部品。既存の `readonly` の試験は、編集の欄にボタンがないことと保存のボタンがないことを確かめる形にした。保存を断る文書、上限の変更で捨てる結果、getter を持つホストの case も確かめる。R1c-02・R1c-03 の試験と合わせて30件、10回の繰り返しで安定。
  - 速さ：`bench` の予算は変えない（第7節）。
- **確かめたこと：** `pnpm typecheck`、vitest 797件、`pnpm size`、`pnpm package:check`、ブラウザ試験（rule-designer 30件を10回、全体 133件）、`bench`。

### R1c-05（管理の画面）

- **ホストとの境界（ここで決めた）：** D-R1c-5 の「revision の一覧と取得」を、`revisions`（`{ revision, contentDigest, publishedBy?, publishedAt? }` の配列）と `loadRevision`（`(revision) => { definition, contentDigest }`、Promise でもよい）の2つのプロパティにした。形は Prood の公開 API の一覧・取得と同じである（`docs/r2-p2-prood-handoff.md`）。公開の依頼 `draflow-rule-publish` は、文書・保存テスト・`checkPublication` の結果を持ち、Designer の検査を通ったときにだけ出す。
  - 下書きの revision は、文書のモデルの新しい編集 `setRevision`（1以上の安全な整数）で変える。`revision_conflict`・`revision_not_newer` のときに「revision N にする」として出す。`already_published`（内容も同じ）には出さない。公開するものがないためである。
- **判断の置き場所：** DOM なしの `src/manage.ts` に置き、Node で試験した（`manage.test.ts`、5件）。
  - `revisionList` はホストの一覧を記述子で読み（getter を実行しない）、revision の順に並べる。1以上の整数の revision と digest がない項目と、同じ revision の2つ目は除き、数を返す。`loadedRevision` は `loadRevision` の結果を読む。
  - `changesBetween` は `diffDefinitions` を、`checkDraft` は `checkPublication` をホストの上限で呼ぶ。`checkDraft` は WebCrypto がないときに拒否せず `undefined` を返す。`nextRevision` は公開済みと下書きのうち大きい revision の次を返す。
- **画面：** Simulator の下に「revision と公開」を置く。一覧（新しい順、最新の印、digest の先頭 12 文字、公開した人、locale の書式の日時）、差分（比較元・比較先の選択、部分・種類・場所・前後の値）、公開前の検査（理由・digest・変更の数・保存テスト、「revision N にする」「revision N として公開」）。
  - ホストの関数は描画の中では呼ばず、revision ごとに1回だけ呼ぶ。`revisions`・`loadRevision` を代入すると、読んだ revision と検査の結果を捨て、途中の読み込みの結果も使わない。
  - 検査の結果は、検査した下書き（文書のモデルの値そのもの）と保存テストが今のものと同じ間だけ示す。編集・`tests`・`options` の代入で古くなる。
  - Playwright の空のページ（`about:blank`）は安全な文脈でなく、WebCrypto がない。試験は localhost のページ（試験が返す。ネットワークは使わない）で動かし、空のページでは「digest を計算できない」の表示を確かめる（試験を書く途中で見つけた）。
- **Codex の指摘への対応：**
  - 検査が revision の読み込みや digest を待っている間にホストが `tests` を代入すると、「検査しています…」のまま次の検査を受け付けなくなっていた。`tests` の代入で途中の検査を終え、古くなった結果を捨てるときにも、その下書きの検査中の印を外す。`tests` を代入するたびに検査の結果も捨てる（同じ文書をその場で変えて代入し直しても、前の結果で公開できないように）。
  - 日付にできない `publishedAt`（`1e20` など）は一覧に入れない（`Intl.DateTimeFormat` が例外を出し、Designer 全体が描けなくなっていた）。
  - 最新の revision がホストの上限を超えて差分を計算できないとき、`checkPublication` の `changes` はない。これを「変更 0 件」ではなく「計算できなかった」と示す。
  - 定義の値の欄に読めない文字が残っている間は、検査も公開の依頼もできない。その値は前のままなので、画面と違う下書きを検査・公開することになっていた（R1c-04 の case の保存と同じ扱い）。
- **部品名：** `manage`・`revisions`・`diff`・`publication` を足した。
- **試験：**
  - Node：`manage.test.ts`（5件）。`boundary.test.ts` の文書のモデルに `src/manage.ts` を加えた。
  - ブラウザ：`apps/demo/test/rule-designer-manage.spec.mjs`（6件）。一覧（順序・最新・digest・公開者・日時・読めない項目）、差分（既定の比較、Node の `diffDefinitions` と同じ変更、選択の変更、変更なし、revision を1回ずつ読む）、読み込み中・読めない・読む手段がない、ホストの一覧の差し替えで途中の読み込みを捨てる、公開前の検査（理由、「revision N にする」の編集と focus、保存テストの差し替え、Node の `computeContentDigest` と同じ digest、`draflow-rule-publish` の中身、検査の後の編集で公開を隠す）、最初の revision、変更のない下書き、誤りのある定義、WebCrypto のないページ、ホストが古くした検査の終了、計算できない差分、日付にできない時刻、`readonly`・日本語・部品。
  - 速さ：`apps/demo/bench/rule-designer.spec.mjs` の決定表に、比べる revision を足した（第7節）。
- **確かめたこと：** `pnpm typecheck`、vitest 802件、`pnpm size`、`pnpm package:check`、ブラウザ試験（rule-designer 36件を10回、全体 140件）、`bench`。

### R1c-06（エディターとの接続）

- **On Error：** ノード詳細の設定の「エラー時の動作」に、ノード型が `errorModes` で宣言したモードと「停止」だけを出す（`isErrorModeSupported`）。Rule Evaluate では「続行」が出ない。rule-node に限らない一般の処理で、承認ノード・ホスト業務コマンドのノードも同じになる。
  - 読み込んだ文書がすでに使えないモードを持っているときは、「続行 — このノードでは使えません」のように選べない形で表示し、ほかを選ぶまで値を変えない。黙って書き換えると、利用者の知らないうちに文書が変わるためである。検証は引き続き拒否する。
- **パラメーターの組（ここで決めた）：** element の「パラメーターの選択肢をホストから受け取る口」を、次の2つにした。
  - **core：** `NodeType.parameterSets`（`{ name, label, description?, parameters }` の配列）。まとめて入れる最上位のパラメーターを宣言する。登録の時点で、パラメーターのない組、同じ名前の組、最上位にないパラメーター、2つの組に入るパラメーター、入れ子の欄（collection・fixedCollection・filter・multiSelect・resourceLocator）を拒否する。
  - **element：** `loadParameterSets`（`<draflow-editor>` のプロパティと `EditorOptions`）。`({ nodeType, typeVersion, set })` に `{ label, description?, values }` の配列を返す。Promise でもよい。差し替えても再マウントしない。
  - Rule Evaluate は組 `rule`（ラベル「公開済みのルール」）に `ruleId`・`revision`・`contentDigest` を宣言する。
  - `resourceLocator` を使わない理由は ADR 0006 第6節に記録した（1つの値を包む形で、一覧はノード型の `listSearch` が返す。Rule の固定は実行時にそのまま読む3つの普通のパラメーター）。
- **画面：** ノード詳細のパラメーターの先頭に、組ごとの選択欄を置く。
  - ホストの関数は描画の中では呼ばず、ノード詳細を開くたびに組ごとに1回呼ぶ。答えが来ると選択欄だけを描き直すので、入力中の欄の文字とフォーカスは残る。`loadParameterSets` の差し替えと開き直しで読み直し、古い一覧の答えは捨てる。
  - 項目は、組のすべてのパラメーターの値を持ち、ほかを含まず、値が欄の型に合うものだけを並べる（数値の `min`・`max`・`precision`、select の選択肢、必須の欄の空でない値、入れ子も含めて `=` で始まらない文字列）。ホストの値を式として評価しないためである。合わない項目の数を示す。
  - 選ぶと組のパラメーターをすべて1回の編集で書く。元に戻すと3項目がまとめて戻る。値が一覧のどれとも一致しないときは「一覧にない値」、読めないときは「一覧を読み込めませんでした。」と出し、下の欄で手入力できる。一覧を渡さないホストでは選択欄を出さない。`readonly` では選べない。
- **Codex の指摘への対応：**
  - 項目を選んだ後に3項目の欄を手で直しても、選択欄が前の項目を示したままだった。値の編集のたびに選択欄だけを描き直す（編集中の欄は置き換えない）。
  - JSON などの構造のある値の中に `=` で始まる文字列があると、その項目を受け付け、実行時に式として評価されていた。入れ子の文字列も確かめる。
  - 数値の `precision` が 0 以外のとき、欄の刻み（`min` から 10^-precision）に乗らない値を受け付け、選んでも保存されなかった。すべての `precision` で刻みを確かめる。刻みの判定は値の大きさで甘くしない（有効数字 15 桁で丸めて整数かを見る。`50000.005` は刻みに乗らない）。
  - 必須の文字列の欄に空の値を入れる項目を受け付け、選んでも保存されなかった。この項目は並べない。
  - select の欄では `=` で始まる値を受け付け、式として評価されていた（選択肢が動的なとき、または選択肢にその値があるとき）。文字列の欄と同じく拒否する。
  - collection の項目は JSON であることしか確かめず、中の欄の制約（数値の `min` など）に合わない値を受け付けていた。組に入れられる欄を値が1つのもの（string・text・code・number・boolean・select・json・hidden）に限り、core の登録の時点で拒否する。中の欄ごとの検査を element に持たないためである。
- **境界：** element は `@draflow/rules`・`@draflow/rule-node`・`@draflow/rule-designer` に依存しない（`packages/rule-node/test/boundary.test.ts` に試験を足した）。core に足したのは宣言の型と登録時の検査だけで、engine の動作は変わらない。
- **文書：** [embedding.md](embedding.md#rule-evaluate-ノードをつなぐ) に「Rule Evaluate ノードをつなぐ」を足した。例は `pnpm package:check` で、インストールした packages に対して型検査する。ADR 0002 の「エディターは未対応」に、R1c-06 で加えたことを追記した。
- **試験：**
  - Node：`packages/core/test/parameters.test.ts`（登録時の検査）、`packages/element/test/parameter-sets.test.ts`（3件。数値の刻みと入れ子の式、使える項目の判定、描画の後に1回だけ呼ぶこと、古い答えを捨てること、失敗）、`packages/rule-node/test/node.test.ts`（組の宣言と登録）、`boundary.test.ts`（element の依存）。
  - ブラウザ：`apps/demo/test/editor-rule-node.spec.mjs`（4件）。出荷する Rule Evaluate ノード（`packages/rule-node/dist`）を demo のエディタに登録する。読み込み中、入力中の欄の保持、項目の並びと使えない項目の数、選んだときの3項目と文書、手で直したときの選択欄、元に戻す、開き直しでの読み直しと古い答えの破棄、読込の失敗、一覧のないホストでの手入力、On Error の選択肢（Rule Evaluate と Set）、使えないモードを持つ文書（日本語）、`readonly`。5回の繰り返しで安定。
- **確かめたこと：** `pnpm typecheck`、vitest 807件、`pnpm size`、`pnpm package:check`、ブラウザ試験（全体 144件）。

### R1c-07（demo とブラウザ試験）

- **ページ：** demo に Designer のページ `apps/demo/rules.html`（`rules.ts`）を足した。ワークフローのページ（`index.html`）からリンクする。Vite の複数ページの設定（`vite.config.mjs`）で、2 つのページはそれぞれ自分のパッケージだけを読む。ワークフローのページは rules も Designer も読まない（P-02。`packages/rule-designer/test/boundary.test.ts` に試験を足した）。
  - 定義（規則・決定表・この版で読めない規則）、言語、テーマ、編集の権限（`readonly`）を選べる。選んだ値は URL に残り、再読込でも同じ画面になる。
  - 見本の定義は `rule-examples.ts` にある。Escalation（規則。revision 1・2 を公開済みで、保存テスト 2 件）、Routing（決定表。revision 4 を公開済み）、Score（`schemaVersion` 2、未知の演算子と項目を持つ規則）。field の表示名は locale ごとにページが渡し、定義には入れない。
- **ホスト：** `rule-host.ts` の `DemoRuleHost` が、定義ごとに公開済みの revision・下書き・保存テストを持つ（D-R1c-5）。
  - 状態はメモリー上に持ち、変わるたびに localStorage に写す。再読込で、保存した下書き・保存テスト・公開した revision を読み戻す（R-09 の「保存 → 再読込」）。「初期状態に戻す」で見本の状態に戻す。
  - `draflow-rule-change` で下書きを、`draflow-rule-tests-change` で保存テストを保存する。開いただけで編集しなかった定義は保存しない。読取専用の定義は Designer が変更を知らせないので、ホストも何も書かない。
  - `draflow-rule-publish` を受けると、ホストの側で `checkPublication` をもう一度実行する（最新の revision と、ホストが持つ保存テストで）。公開できるときだけ、ホストが計算した digest で revision を足し、下書きを消す。編集の権限がないときは公開しない（表示を隠しても認可にはならない）。
  - 見本の公開済みの revision の digest は、ページを開くときに `computeContentDigest` で計算する。
- **Codex の指摘への対応：**
  - 公開の依頼が重なると、どちらも同じ最新の revision に対して検査して通り、同じ revision が2回足された。ホストは定義の公開を1件ずつ順に処理する（後の依頼は、先に足した revision に対して検査されて `already_published` になる）。
  - 検査を待つ間に編集して保存した下書きを、公開の後に消していた。下書きは、公開した文書と同じときだけ消す。依頼の文書は受け取った時点で写す。
  - 検査を待つ間に別の定義を開くと、公開の後に前の定義の revision の一覧で画面を上書きしていた。開いている定義が依頼のときと同じときだけ画面を更新し、違うときは状態の行に定義の ID を添えて結果を示す。
- **ブラウザ試験：** `apps/demo/test/rule-designer-demo.spec.mjs`（6件）。demo のビルドしたページ（`pnpm build` の後の preview）で動かす。
  - **R-09：** 規則の条件を2か所キーボードで編集し、再読込すると同じ文書が開く（キーの順序と `metadata` を含めて同じ）。`diffDefinitions` の変更は条件だけで、Designer の差分の欄にも1件だけ出る。開いただけの決定表は下書きを保存せず、再読込しても `canonicalJson` が公開済みと同じ。
  - **読めない定義：** Score は読取専用で開き、元の JSON（未知の演算子と項目）を表示する。条件の欄に入力欄もボタンもない。残っているボタン（revision の欄）をすべて押しても、ホストは何も書かず、再読込しても文書は変わらない。
  - **キーボードだけの操作（U-01）：** 決定表に行を足し、条件と出力を入れ、Simulator で3つのサンプルを試し、サンプルを保存テストの case にし、公開前の検査・revision の繰り上げ・公開までをキーボードで行う。再読込すると revision 5 が開き、ホストの digest は Node で計算した digest と同じ。
  - **Node と同じ評価（R-04）：** 規則と決定表の Simulator の結果（状態・出力・trace の各条件の結果）が、同じ定義と入力を出荷する `@draflow/rules` で Node が評価した結果と同じ。値・null・与えない値を含む。ホストが渡した保存テストは下書きに対してすべて合格する。
  - **重なった公開：** 同じ revision の公開の依頼を2つ続けて送り、その間に下書きを編集する。revision は1回だけ足され、後の依頼は `already_published` で断られ、編集した下書きは再読込でも残る。公開の依頼の直後に別の定義を開くと、その定義の revision の一覧のまま、状態の行に結果が出る。
  - **言語・テーマ・権限：** ページの選択で、言語（field の表示名を含む）とテーマ（`data-theme` と背景色）が変わる。編集の権限を外すと、編集・case の保存・公開の操作が消え、サンプルは試せて、ホストは何も書かない。どれも再読込で保たれる。
- **確かめたこと：** `pnpm typecheck`、vitest 808件、`pnpm size`、`pnpm package:check`、ブラウザ試験（全体 149件、7件は skip）。新しい試験は3回繰り返して安定している。
