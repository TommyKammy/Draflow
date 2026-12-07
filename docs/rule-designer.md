# Rule Designer

`@draflow/rule-designer` は、Draflow の定義（`draflow.rule`・`draflow.decisionTable`）を編集する任意のパッケージである。カスタム要素 `<draflow-rule-designer>` として、ホストの画面に置く。決定は [ADR 0006](adr/0006-rule-designer.md)、計画と進み具合は [R1c 計画](rules-r1c-plan.md) にある。

今の版で編集できるのは、規則（`draflow.rule`）の条件・出力・タイトル・説明（R1c-02・R1c-03）と、決定表（`draflow.decisionTable`）の行・ヒットポリシー・既定の出力・タイトル・説明（R1c-03）である。下書きは Simulator でサンプル入力を使って試し、保存テストを実行できる（R1c-04）。公開した revision の一覧と差分を見て、公開前の検査を通した下書きの公開をホストに頼める（R1c-05）。

- 依存は `@draflow/rules` だけである。`@draflow/element` にも `@draflow/core` にも依存しない。Designer を使わないホストの配布物は変わらない。
- 検査は headless と同じ `validateRuleDefinition` で行う。画面と公開処理で結果が食い違わない。
- 定義の保存と公開はホストが行う。Designer は保存の手段を持たず、変更をイベントで知らせるだけである（D-R1c-5）。

## ホストに置く

[パッケージの入手](embedding.md#パッケージを入手する)と同じく、`pnpm pack:packages` で作った tarball から `@draflow/rules` と `@draflow/rule-designer` をインストールする。`@draflow/rule-designer/define` を読み込むと要素が登録される。登録だけを遅らせたいときは、`@draflow/rule-designer` の `defineRuleDesigner()` を呼ぶ。この入口は読み込んでも何も登録しないので、Node でも読み込める。

```ts
import '@draflow/rule-designer/define';
import type { RuleDefinition } from '@draflow/rules';

const definition: RuleDefinition = {
  schema: 'draflow.rule', schemaVersion: 1, id: 'escalation', revision: 3, semanticsVersion: 'strict/1',
  inputSchema: {
    id: 'ticket', revision: 2,
    fields: {
      priority: { type: 'string', required: true, nullable: false },
      amount: { type: 'number', required: true, nullable: false, integer: true },
    },
  },
  when: { all: [{ field: 'priority', op: 'eq', value: 'high' }, { field: 'amount', op: 'gte', value: 100 }] },
};

const designer = document.createElement('draflow-rule-designer');
designer.setAttribute('locale', 'ja');
designer.fieldLabels = { priority: { label: '優先度' }, amount: { label: '金額' } };
designer.definition = definition;
const drafts = new Map<string, unknown>();
designer.addEventListener('draflow-rule-change', (event) => {
  // 下書きを残すかはホストが決める。公開の前に、ホストの側でもう一度検査する。
  if (event.detail.status !== 'readOnly') drafts.set(definition.id, event.detail.definition);
});
// 公開した revision の一覧と取得は、ホストの公開 API（Prood の一覧・取得と同じ形）から渡す。
designer.revisions = [{ revision: 3, contentDigest: 'sha256:…', publishedBy: 'kim', publishedAt: Date.UTC(2026, 11, 1) }];
designer.loadRevision = async (revision) => (await fetch(`/api/rules/escalation/revisions/${revision}`)).json();
designer.addEventListener('draflow-rule-publish', (event) => {
  // 公開はホストが行い、権限と検査をもう一度確かめる。
  void fetch('/api/rules/escalation/revisions', { method: 'POST', body: JSON.stringify({ definition: event.detail.definition, tests: event.detail.tests }) });
});
document.body.append(designer);
```

demo の Designer のページ（`apps/demo/rules.html`、`pnpm dev` で開くページからリンクしている）は、ホストの例である。`apps/demo/rule-host.ts` が下書き・保存テスト・公開した revision を持ち、公開の依頼を受けるとホストの側で `checkPublication` をもう一度実行してから revision を足す。

## プロパティと属性

| 名前 | 種類 | 内容 |
| --- | --- | --- |
| `definition` | プロパティ | 表示する定義。代入すると開き直す。読むと、編集後の文書の写しを返す（読取専用の定義は渡された値そのもの） |
| `fieldLabels` | プロパティ | field ID ごとの表示名（`{ label, description? }`）。表示中の locale のものをホストが渡す。定義には入れない |
| `tests` | プロパティ | 保存テストの文書（`draflow.ruleTests`、`@draflow/rules/manage` と同じ形）。ないときは `undefined`。Simulator が実行し、サンプルから足した case を含む新しい文書をイベントで返す。代入すると前の実行結果を捨てる |
| `revisions` | プロパティ | 公開した revision の一覧（`{ revision, contentDigest, publishedBy?, publishedAt? }` の配列。`publishedAt` は epoch からのミリ秒）。順序は問わない。読めない項目と重複した revision は除いて、そのことを示す。日付にできない `publishedAt` は表示しない。代入すると、読んだ revision と検査の結果を捨てる |
| `loadRevision` | プロパティ | revision を1つ読む関数（`(revision) => { definition, contentDigest }`、Promise でもよい）。差分と公開前の検査で、必要になった revision を1回ずつ呼ぶ。描画の中では呼ばない |
| `options` | プロパティ | ホストの上限（`{ limits, tableLimits }`、`@draflow/rules` と同じ形）。上限を超えた定義は誤りとして示し、直せる。代入すると、保存テストの前の実行結果を捨てる |
| `status`・`issues` | 読取専用プロパティ | 今の分類（`valid`・`invalid`・`readOnly`）と検査の結果 |
| `locale` | 属性 | `en`（既定）・`ja` |
| `theme` | 属性 | `light`・`dark`・`auto`（既定） |
| `readonly` | 属性 | 表示だけにする。編集の操作と変更の通知を出さない。Simulator でサンプルを試し、保存テストを実行し、revision を比べ、公開前の検査をすることはできるが、case の保存と公開の依頼はできない。表示を隠しても認可にはならないので、ホストは保存と公開の処理で権限を確かめる |

`<draflow-rule-designer>` の登録前に代入したプロパティも、登録時に反映される。

## イベント

`draflow-rule-change` は、編集のたびに送られる（`bubbles`・`composed`）。`detail` は次のとおり。

| 項目 | 内容 |
| --- | --- |
| `definition` | 編集後の文書全体（写し）。触っていない部分は読み込んだ値のまま、キーの順序も同じ |
| `kind` | `rule`・`decisionTable`・`unknown` |
| `status` | `valid`・`invalid`（誤りがあるが編集できる）・`readOnly` |
| `issues` | `@draflow/rules` の検査結果。`path` は文書の中の JSON Pointer |

誤りが残る編集（空のグループ、整数でない値など）も受け付けて、`invalid` として知らせる。下書きとして残すかはホストが決める。

`draflow-rule-tests-change` は、Simulator でサンプルを保存テストの case として保存したときに送られる（`bubbles`・`composed`）。`detail.tests` は、case を末尾に足した保存テストの文書全体で、`tests` プロパティもこの値になる。保存するかはホストが決める。

- 足す case は `{ id, title?, input, expect }` で、`expect` はそのときの結果（`status` と、出力・ヒットした行・最初の誤りのコードのうちあるもの）である。trace は入れない（R-12）。
- ID は、文書のどの case とも重ならない `case-N` である。
- 文書のほかの部分（`metadata`、既存の case など）は、渡された値のまま、キーの順序も同じで返す。`tests` がないときは、定義の ID を `target.id` とする新しい文書を作る。
- `cases` が配列でない文書など、Designer が case を足せない文書は書き換えない。「保存できない」と示し、保存のボタンを押せなくする。
- case を足した文書を保存テストの検査（`runSavedTests` と同じ上限）にかけ、通らないとき（文字列が長すぎる、case が多すぎるなど）は送らない。その文書ではどの case も実行できなくなるためである。理由を保存のボタンの下に示す。
- ホストの文書は記述子で読み、getter を実行しない。getter を持つ case は一覧に出すが、「入力を使う」は押せない。

## 編集

- **条件：** グループ（「すべてを満たす」「いずれかを満たす」）と、項目・演算子・値の条件を、入れ子で編集する。条件の追加・グループの追加・上下の移動・削除・グループの解除ができる。条件が1つの規則に条件を足すと、まとめて「すべてを満たす」のグループになる。
- **項目：** 入力 schema の field から選ぶ。schema にない field を参照する条件は「不明な項目」として誤りを示し、schema の field に選び直せる。項目や演算子が欠けた条件も、空の選択肢として表示し、選べば直せる。条件のない規則は「条件を追加」で、条件として読めない値は「条件に置き換える」で、最初の field の条件を入れられる。schema は表示も編集もしない（D-R1c-3）。
- **演算子：** field の型に合うものだけを出す。大小の比較は数値だけ、「値がある」「値がない」は省略できる field だけ、「null である」「null でない」は null を許す field だけである。
- **値：** 型どおりに入力する。数値は丸めない。整数の field に小数を入れると、検査の誤りとしてその条件に示す（R-11）。数値として読めない文字列、数値では正確に保てない大きさの整数、整数に丸まってしまう小数（`9007199254740990.5` など）は、文書に入れずに入力欄で知らせる。「いずれかに等しい」の値は1つずつ入力欄を持ち、「値を追加」「値を削除」で増減する。空の一覧は、項目を変えても空のまま残る。1つの値を編集しても、ほかの値は空文字列や改行を含む文字列もそのまま残る。
- **出力：** 規則の `then`、決定表の各行の `then`、既定の出力（`default.then`）を、同じ編集欄で出力 schema どおりに編集する。schema は表示も編集もしない（D-R1c-3）。
  - 真偽値は選択欄、数値と文字列は条件の値と同じ入力欄で編集する（丸めない。改行と改行文字を保つ）。整数の出力に小数を入れると、検査の誤りとして示す（R-11）。
  - オブジェクトは、schema の順に項目を並べる。省略できる項目は「「名前」を追加」「「名前」を削除」で足し引きする。足した項目と新しい出力は、schema が求める項目だけを既定値（`''`・`0`・`false`、オブジェクトは必須の項目、配列は空）で持つ。
  - 配列は、要素ごとに入力欄を持ち、「要素を追加」・上下の移動・削除ができる。`maxItems` に達すると「要素を追加」は押せない。
  - null を許す値には「null」のチェックボックスを出す。外すと、型の既定値に戻る。
  - 型の違う値（文字列の項目に数値など）はそのまま表示し、「値に置き換える」で既定値に置き換えられる。
  - 規則に出力 schema があって `then` がないときは「出力を追加」、`then` があって出力 schema がないときは「出力を削除」で直す。
- **決定表：** ヒットポリシー（「最初に一致した行」`first`・「一致してよい行は1つだけ」`unique`）を選び、行を編集する。
  - 各行は、条件（規則と同じ編集欄）と出力を持つ。行の ID は表示だけで、変えない（trace・差分・保存テストが ID で行を呼ぶため）。
  - 「行を追加」は、最初の field の条件と、出力 schema の既定値を持つ行を末尾に足す。ID は、表のどの行とも重ならない `row-N` である。上下の移動と削除もできる。
  - 既定の出力（どの行にも一致しないときの出力）は「既定の出力を追加」「既定の出力を削除」で足し引きする。ないときの結果は「一致なし」（`notMatched`）である。
  - 行が1つもない表（`no_rows`）は、「行を追加」で直せる。
- **誤り：** 検査の誤りは、該当する条件・出力の値・行の下に示し、入力欄に `aria-invalid` と `aria-describedby` を付ける。どこにも属さない誤りは上にまとめる。
- **キーボード：** すべての操作は Tab と Enter・Space・文字の入力でできる。追加・移動・削除の後は、追加した条件の項目（行なら、その条件の項目）、移動した条件・行・要素の同じボタン、削除した位置の次の「削除」へ focus が移る。出力の項目や要素を足すと、その最初の入力欄へ移る。値（条件と出力）は Enter か、欄を離れたときに確定する。確定前の文字は、ホストが `fieldLabels`・`options`・`locale`・`theme` を変えても残り、`definition` を代入すると捨てられる。文字列の値は複数行の欄で、Shift+Enter で改行する。改行を含む値を貼り付けても、そのまま入る。値の改行文字（`\r\n`・`\r`）は、編集していなければ変わらない。改行がすべて同じ種類なら、編集した後もその種類を保つ。入力メソッドの変換を確定する Enter では確定しない。

`draflow-rule-publish` は、公開前の検査を通った下書きで「revision N として公開」を押したときに送られる（`bubbles`・`composed`）。`detail` は次のとおり。公開と、その可否の最終判定はホストが行う（D-R1c-5）。Designer は何も保存しない。

| 項目 | 内容 |
| --- | --- |
| `definition` | 検査した文書全体（写し） |
| `tests` | 検査で実行した保存テスト（ホストが渡した値のまま）。ないときは `undefined` |
| `check` | `checkPublication` の結果（`publishable`・`reasons`・`contentDigest`・`changes`・`tests`） |

## Simulator

定義の下に置く。下書きを、利用者が入力したサンプルで評価する。評価は headless と同じ `evaluateRule`・`evaluateDecisionTable` で、ホストの上限（`options`）の下で行うので、Node で同じ定義と入力を評価した結果と同じになる（R-04）。

- **サンプル入力：** 入力 schema の field ごとに、与え方（「値」「null」「与えない」）と値を選ぶ。必須の field は型の既定値（`false`・`0`・`''`）から、省略できる field は「与えない」から始まる。値は条件の値と同じ入力欄で、Enter か欄を離れたときに確定する（数値は丸めない）。
- **結果：** 「一致」「一致なし」「無効」と、出力、決定表ならヒットした行（または既定の出力）を示す。ヒットした行は、行の欄にも「サンプルが一致」と示す。「無効」のときは誤りを field の表示名つきで示す。条件が比べる値が与えられていない・null のときは、「値がある」「null である」などで確かめるよう案内する。
- **trace：** 評価した条件を入れ子のまま並べ、それぞれの結果（真・偽・評価せず・無効）と、読んだ値を示す（`conditionsWithValues`）。決定表は行ごとに示す。サンプルと trace は画面にだけ置き、ホストには送らない。
- **編集との関係：** 定義を編集すると、同じサンプルで評価し直す。サンプルを変えても定義は変わらず、`draflow-rule-change` も送らない。定義に誤りがある間は評価せず、「定義の問題を直すと試せます」と示す。
- **保存テスト：** `tests` の case を一覧にし、「保存テストを実行」で下書きに対して実行する（`runSavedTests`）。case ごとに「合格」か、食い違った点（状態・出力・ヒット・誤りのコード）を示す。「入力を使う」で case の入力をサンプルに戻す（schema にない field や型の違う値を持つ入力は戻せない）。
- **case の保存：** 「case の名前」を入れて（省略できる）「サンプルを保存テストの case にする」を押すと、`draflow-rule-tests-change` を送る。`readonly` のときは出さないサンプルに読めない文字が残っている間は押せない（その field は前の値のままなので、画面と違う入力の case になるため）。

## revision と公開

Simulator の下に置く。ホストが渡した revision を見せ、下書きの公開をホストに頼む。

- **一覧：** 新しい順に、revision・digest（先頭 12 文字。全体は title）・公開した人・日時（表示中の locale の書式）を示し、最新に印を付ける。
- **差分：** 「比較元」と「比較先」を、公開した revision と下書きから選ぶ。初めは最新の revision と下書きである。`diffDefinitions` の変更を、部分（行の出力・入力の項目など）・種類（追加・削除・変更・移動）・場所（行の ID・項目の表示名・JSON Pointer）と、前後の値で示す。読んでいる間・読めなかったとき・`loadRevision` がないときは、そう示す。比べても定義は変わらない。
- **公開前の検査：** 「公開前の検査」で、下書きを最新の revision と保存テストに対して `checkPublication` にかける（ホストの上限で）。公開できるか、できない理由、digest、最新からの変更の数、保存テストの結果を示す。
  - 下書きの revision が公開済みの revision と同じで内容が違う、または小さいときは、「revision N にする」で次の revision（公開済みと下書きのうち大きいほうの次）を下書きに入れられる。この編集も `draflow-rule-change` で知らせる。
  - 検査の結果は、検査した下書きと保存テストが変わらない間だけ示す。編集したり、ホストが `tests`・`revisions`・`loadRevision`・`options` を代入したりすると（同じ値を代入し直しても）、検査し直す。
  - 定義に誤りがある間と、値の欄に読めない文字が残っている間は、検査も公開の依頼もできない。WebCrypto のないページ（安全でない文脈）では digest を計算できないので、そう示す。
- **公開の依頼：** 検査を通ると「revision N として公開」が出て、`draflow-rule-publish` を送る。`readonly` のときは出さない。

## 読めない定義

この版で読めない内容（未対応の `schemaVersion`・意味論、未知の演算子・項目、plain data でない値など）を含む定義は、読取専用で開く（D-R1c-4）。元の JSON をそのまま表示し、編集の操作も変更の通知も出さない。表示のために getter や `toJSON` を実行することはない。同じオブジェクトは1回だけ書き出し、2回目からは `[shared]`（自身の中への参照は `[circular]`）と示す。とても大きな定義は、先頭の 10,000 個の値までを表示し、その先を `…` で切る。`definition` は渡された値をそのまま返す。

## テーマと部品

`<draflow-editor>` と同じ CSS 変数（`--draflow-background`・`--draflow-text`・`--draflow-accent`・`--draflow-on-accent`・`--draflow-success`・`--draflow-error`・`--draflow-warning`・`--draflow-border`・`--draflow-border-strong`・`--draflow-muted`・`--draflow-font-family`・`--draflow-font-mono`・`--draflow-radius`）を受ける。意味と既定値は [embedding.md](embedding.md#見た目をホストに合わせる) と同じである。

`::part()` の部品名は、互換性を保つ公開 API として扱う。

| 部品名 | 対象 |
| --- | --- |
| `designer` | Designer 全体 |
| `header` / `title` / `status` | 見出しの行 / 定義の名前 / 誤りの件数や読取専用の表示 |
| `conditions` / `output` | 条件の欄 / 出力の欄 |
| `group` / `condition` | 条件のグループ / 1つの条件 |
| `values` | 「いずれかに等しい」の値の一覧 |
| `rows` / `row` / `default` | 決定表の行の欄 / 1つの行 / 既定の出力の欄 |
| `output-object` / `output-list` / `output-value` | 出力のオブジェクト / 配列 / 1つの値（真偽値・数値・文字列・null） |
| `simulator` / `sample` / `result` / `tests` | Simulator の欄 / サンプル入力 / 結果と trace / 保存テスト |
| `manage` / `revisions` / `diff` / `publication` | revision と公開の欄 / revision の一覧 / 差分 / 公開前の検査 |
| `control` | 入力欄と選択欄 |
| `button` / `add-button` | ボタン / そのうち追加のボタン |
| `issues` / `issue` | 誤りの一覧 / 1件の誤り |
| `source` | JSON の表示（読取専用の定義、型の違う値） |

```css
draflow-rule-designer { --draflow-accent: #6d28d9; --draflow-radius: 6px; }
draflow-rule-designer::part(condition) { border-radius: 0; }
```
