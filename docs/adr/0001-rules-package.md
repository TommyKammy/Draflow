# ADR 0001　Rules パッケージの境界と strict/1 の意味論

- **状態**　採用（2026-11-30）。R1a-00〜R1a-04（#53〜#57）で実装済み。
- **対象**　`packages/rules`（`@draflow/rules`）
- **関連**　機能拡張企画書 v0.3 第6章（Rules）、[R1a 計画](../rules-r1a-plan.md)

## 背景

企画書 v0.3 は、申請の経路選択や状態遷移の guard に使う条件判定を、Workflow とは別に使える部品として求めている。最初の利用者は Prood との I1a（R1b の Workflow ノードによる期限変更の経路選択）で、Nobita のフォームや State 判定（S1a）も同じ評価器を使う予定である。当初は Phase 8.4 の「もし」も候補だったが、R1b-04 で移さないと判断した（[R1b 計画](../rules-r1b-plan.md#phase-84-への適用可否r1b-04-で確定)）。

既存の `ExpressionEngine` と If/Filter ノードは、この用途にそのまま使えない。

- 式評価は `nowMillis` を省略すると `Date.now()` を補うので、同じ入力から同じ結果になるとは限らない。
- If/Filter は全条件を評価し、`loose` で型を変換する。旧 Workflow との互換のため、この意味は変えられない。
- Filter の `exists` は「null でも undefined でもない」を意味し、企画書 v0.3 が当初 `exists` と呼んだ演算子（キーがあれば null でも true）と逆になる。

そこで、パッケージの置き場所と依存の向き、そして意味論 `strict/1` の細部を、ここで固定する。

## 決定

### 1. パッケージの境界

- **置き場所。** 新しいパッケージ `packages/rules`（`@draflow/rules`）とする。
- **依存しない。** runtime dependency は 0 にし、`@draflow/core` にも依存しない。Prood や Nobita が Workflow なしで Rules だけを導入できるようにするためである。`JsonValue` などの型は、同じ形のものを rules の中に持つ。
- **使える環境を限る。** `tsconfig.json` で `lib: ["ES2022"]`、`types: []` とし、DOM と Node の型を使えなくする。さらに境界試験で、時計、乱数、IO、ホストのグローバルの参照を禁止する（`Date`、`Math.random`、`fetch`、`globalThis`、`TextEncoder`、`structuredClone` など）。import も rules 内の相対パスだけを許す。
- **依存の向き。** core、nodes、runtime、storage、element、apps/server は rules を import しない。境界試験で検査する。R1b では、rules を import してよいのは新しい `@draflow/rule-node` だけとし、既存のパッケージについてはこの規則をそのまま保った（[ADR 0002](0002-rule-node.md)）。
- **公開する入口。** R1a は `.` だけを公開した。その後、次の subpath を足した。root の API とサイズ予算は変えていない。
  - `./state`：State の判定（I1a-02。I1b の D-B4 で subpath のまま）
  - `./table`：決定表（R2、[ADR 0005](0005-decision-tables-publication.md)）
  - `./manage`：digest・差分・保存テスト・公開前の検証（R2、ADR 0005）。境界試験の例外として、`crypto.subtle.digest` の参照だけを許す
- **配布物の検査。** `pnpm package:check` は、rules だけを入れた空のホストで次を確かめる。
  - tarball から評価できること。
  - lib を ES2022 だけにしても型検査が通ること。
  - ブラウザ向けにバンドルしたとき、dist 以外のものが入らないこと。

  `pnpm size` では、単体でバンドルしたときの予算を 6.3 KB gzip とする。

### 2. API

```ts
validateRuleDefinition(resolved, { limits? }): { ok: true } | { ok: false; issues: DecisionIssue[] };
evaluateRule(resolved, input, { limits?, trace? }): RuleResult; // matched | notMatched | invalid
const RULES_BUILD: string; // 監査用の build 情報。判断結果の同値性には含めない
```

- **毎回すべて検査する。** `evaluateRule` は呼ぶたびに、オプション、定義全体、入力全体の順に検証してから評価する。検証結果はキャッシュしない。
- **`compileRule` は今は追加しない。** R1a-04 の計測では、256 条件の定義で 1 回 0.2 ms 程度、その約 95% が定義の検証だった。同じ定義を大量の入力に当てるホストが現れた時点で、検証済みの定義を保持する `compileRule` を追加する。
- **例外を投げない。** `evaluateRule` は想定外の値も `invalid` に変換する。proxy の trap が投げた場合などは `unexpected_error` とする。

### 3. 意味論 strict/1

| 項目 | 決定 |
| --- | --- |
| 条件の構造 | `all`、`any` と葉条件。配列の順序を保つ。NOT、正規表現、部分一致、日付の解析は持たない |
| 演算子 | `eq`、`neq`、`gt`、`gte`、`lt`、`lte`、`in`、`hasField`、`isMissing`、`isNull`、`isNotNull` |
| 定数 | 対象 field の型と一致しなければ定義エラー。`eq`、`neq`、`in` に null は書けない。大小比較は number だけ |
| 数値 | 有限数だけ。`-0` は `0` と等しい。`integer: true` の field と定数は `Number.isSafeInteger` を満たす必要がある |
| 文字列 | UTF-16 コード単位の完全一致。大文字小文字、Unicode 正規化、前後の空白を変えない |
| 空 | `all: []`、`any: []` は定義エラー。`in: []` は有効で、常に一致しない |
| 存在の判定 | `hasField` と `isMissing` は任意の field に、`isNull` と `isNotNull` は null を許す field にだけ書ける。正しい入力で結果が変わらない条件は、定義の誤りとする |
| 欠落と null | 比較演算子が欠落した値に当たると `missing_value`、null に当たると `null_value` で `invalid` になる |
| 短絡 | `all` は最初の false で、`any` は最初の true で止まる。最初の `invalid` でも止まり、残りの条件は trace で `skipped` とする |
| 結果 | `invalid` を `notMatched` として扱わない。ホストは明示的なエラー経路で扱う |
| 出力 | `then` があるときだけ、`matched` で複製を返す。出力の有無は `then` の値でなくプロパティの有無で決まり、`false`、`0`、`""`、`null` も出力になる |
| 条件 ID | 定義内の JSON Pointer（例 `/when/all/0`）。作者に ID を付けさせない |

**`exists` ではなく `hasField` と呼ぶ。** 既存 Filter の `exists` と意味が逆になるためである。R1c の Designer で両方を扱うときに混同しないよう、名前を分ける。企画書 v0.3 の記述も `hasField` に更新した（2026-11-30）。

### 4. 受け付けるデータ

- **plain data だけを受け付ける。** 定義も入力も JSON として表せるデータに限る。プロパティは記述子から読み、getter は実行しない。
- **拒否するもの。**
  - クラスのインスタンス、関数、`undefined`、有限でない数、疎な配列、symbol のキー
  - `__proto__`、`constructor`、`prototype` のキー
- **定義は木でなければならない。** 循環参照に加えて、同じオブジェクトを2か所から参照する共有参照も拒否する。JSON から読んだデータには現れず、許すと後続の走査が深さに対して指数的になるためである。
- **入力は平坦なオブジェクト。** 値はスキーマの型のプリミティブか null に限る。スキーマ外のキーはエラーとする。条件が参照しない field も含め、入力全体を評価の前に検査する。
- **proxy は見分けられない。** JavaScript では proxy と plain object を区別できない。ホストは、自分で parse したデータか、自分で組み立てたデータを渡す。

### 5. 上限

上限はホストだけが options で指定でき、定義からは変えられない。超えた場合は `limit_exceeded` で `invalid` になり、false や未一致には丸めない。

| 上限 | 既定 |
| --- | --- |
| `maxDepth`（グループと出力スキーマの入れ子） | 16 |
| `maxConditions`（グループと葉の合計） | 256 |
| `maxInValues` | 256 |
| `maxStringLength`（定義と入力の文字列、入力のキー） | 4,096 |
| `maxInputFields`（スキーマの field 数、入力のキー数） | 128 |
| `maxDefinitionBytes` | 64 KiB |
| `maxInputBytes` | 64 KiB |
| `maxOutputBytes` | 16 KiB |
| `maxTraceStringLength`（値つき trace の文字列。超えたら切り詰める） | 256 |

- **バイト数の数え方。** compact JSON（`JSON.stringify` が書く形）の UTF-8 バイト数で、エスケープも含める。`TextEncoder` を使わずに自前で数える。
- **走査の打ち切り。** 定義の JSON の入れ子は `2 × maxDepth + 8` まで読む。サイズも走査しながら数え、超えた時点で止める。こうすることで、悪意のある文書でも時間とメモリは上限に比例する範囲に収まる。
- **初期値は据え置く。** R1b-04 で Prood の実データ量を見て、既定値を変えないことにした（[R1b 計画](../rules-r1b-plan.md#上限の既定値r1b-04-で確定)）。

### 6. issue、trace、evidence

- **issue の形。** issue は安定した `code`（`invalid_definition`、`invalid_input`、`unsupported_version`、`limit_exceeded` の4種）と、詳細な `reason` を持つ。定義の位置は JSON Pointer の `path`、入力の field は `field` で示す。値は含めない。件数は100件で打ち切り、最後に `too_many_issues` を付ける。同じ定義と入力からは、いつも同じ並びになる。
- **trace の既定。** 既定の `conditions` は、`when` のすべての条件を文書の順に1件ずつ、`{ path, op, field?, result }` で記録する。値は含めない。
- **値を含む trace。** `conditionsWithValues` は、評価した葉が読んだ入力値だけを足す。定数は `path` から定義を引けるので繰り返さない。ブラウザに配る評価では既定で使わないことを推奨する。
- **evidence の内容。** evidence には、定義の参照、`semanticsVersion`、入出力スキーマの参照だけを入れる。入力値は入れない。

### 7. digest と version

- **digest。** `contentDigest` は、ホストが公開時に算出した値として受け取る。評価器は算出も照合もせず、evidence に複写する。ブラウザの WebCrypto は非同期で、同期のハッシュ実装を同梱するとサイズ予算に反するためである。照合が必要なら、ホストが定義を取得するときに行う。算出規約は R2 で固定し、`./manage` の `computeContentDigest` を参照実装とした（[ADR 0005](0005-decision-tables-publication.md) の3）。評価器が digest を扱わないことは変わらない。
- **未対応の version。** `schemaVersion` が 1 以外、または `semanticsVersion` が `strict/1` 以外なら、`unsupported_version` だけを返す。文書の意味を推測しない。
- **依存定義。** `strict/1` は他の定義を参照しないので、`dependencies` は空の配列だけを受け付ける。実行中の参照を別の revision に置き換えないこと、旧 revision が欠けたら停止することは、ホストの責務とする。

## 検討した代替案

| 案 | 採らなかった理由 |
| --- | --- |
| `@draflow/core` の中に置く | Rules だけを使うホストに Workflow 一式を入れさせることになる。サイズと依存の向きの両方で、企画書の成功基準に反する |
| 既存の If/Filter と ExpressionEngine を拡張する | 旧 Workflow の意味（型変換、全条件の評価、暗黙の時刻）を保つ必要があり、厳密な意味論と両立しない |
| 企画書どおり `exists` と呼ぶ | 既存 Filter の `exists` と意味が逆で、同じ画面で扱うと誤読を招く |
| 評価器で digest を算出・照合する | 非同期化するか同期ハッシュを同梱する必要があり、API とサイズの両方に影響する |
| `compileRule` で検証結果をキャッシュする | R1a の計測で必要性が示されなかった。必要になってから追加できる |
| 共有参照を許す | 共有を辿る走査が深さに対して指数的になる。JSON のデータでは起こらないので、拒否しても失うものがない |

## 結果

- **得られること。** Rules は Workflow から独立して導入できる。Node と Chromium で同じ fixture が同じ結果になることを、CI で確かめている。
- **型の重複。** `JsonValue` など少量の型が core と重複する。企画書 4.3 の方針どおり許容する。
- **毎回の検証コスト。** 評価のたびに全検証が走る。条件数に比例する費用で、計測値は R1a 計画に記録した。
- **意味論の変更。** 意味論を変えるときは、新しい `semanticsVersion` を作る。`strict/1` の結果は変えない。
