# R1a 計画　Rules Core（`@draflow/rules`）

対象は Draflow main `bf92205`。機能拡張企画書 v0.3（Rules / Human Task & Approval / State Machine）の R1a を実装単位に分解する。企画書の参照ベースラインも `bf92205` で、HEAD との差分はない。R1a は Prood 側の準備（P1）や H1a を待たずに着手できる。

R1a の到達点は「型付きの宣言的な条件 AST を、定義と入力の事前検証つきで純粋に評価し、Node とブラウザで同じ結果を返す単独パッケージ」。Workflow ノード（R1b）、Designer（R1c）、決定表（R2）、State 判定（S1a）は含めない。

## 現状との照合

| 企画書の要求 | 現状 | 分類 |
| --- | --- | --- |
| 純粋評価・暗黙時刻なし | `ExpressionEngine` は `nowMillis` 省略時に `Date.now()` を補う。If/Filter は全条件を評価し、`loose` で型変換する。[式評価](../packages/core/src/expression/evaluator.ts)・[Filter](../packages/nodes/src/helpers.ts) | 設計判断：新規に書く。既存の意味論は変えない |
| 評価上限 | 式評価に `maxSteps`（100,000）と `maxDepth`（64）がある | 小さな拡張：同じ考え方で Rules 専用の上限を持つ。値は別に決める |
| 判断理由の記録 | Filter の `FilterTrace` は条件ごとに左右の値を記録する | 設計判断：Rules の既定 trace は値を含めない（企画書 6.2） |
| JSON 型 | core に `JsonValue` / `JsonObject` がある | 小さな拡張：同形の型を rules 内に定義し、core に依存しない |
| 配布物の検査 | `package:check` が tarball・依存・空ホストでの導入を検査。`size` が core/nodes/element/demo を計測 | 小さな拡張：両スクリプトに rules を追加 |
| ブラウザでの検証 | Playwright（`apps/demo/test`、Chromium） | 小さな拡張：同じ fixture を Node とブラウザで評価する spec を追加 |
| ADR の置き場 | なし | 新規：`docs/adr/` を作る |

## ADR-A（案）　パッケージ境界と Rule の意味論

[`docs/adr/0001-rules-package.md`](adr/0001-rules-package.md) として、R1a の実装を踏まえて記録した。

- **配置**　`packages/rules`、パッケージ名 `@draflow/rules`。runtime dependency は **0**（`@draflow/core` にも依存しない）。Prood や Nobita が Workflow を使わずに Rules だけを導入できるようにするため。`JsonValue` 等は同形の型を rules 内に持つ。少量の重複は企画書 4.3 の方針どおり許容する。
- **環境の保証**　`packages/rules/tsconfig.json` で `lib: ["ES2022"]`、`types: []` とし、DOM と Node の型をコンパイル時に使えなくする。`Date`、`Math.random`、`globalThis`、`fetch` の参照は境界試験で禁止する。
- **依存方向**　core、nodes、runtime、storage、element、apps/server から rules を import しない（R1b でオプションノードを追加するまで）。境界試験で検査する。
- **exports**　R1a は `.` のみ。S1a の State 判定は将来 `./state` subpath に置く予定とし、R1a では予約だけ記録する。
- **演算子名**　企画書の `exists` / `isMissing` を **`hasField` / `isMissing`** に改める。既存 Filter の `exists` は「null でも undefined でもない」を意味し、企画書の `exists`（null でもキーがあれば true）と意味が逆になるため。R1c の Designer で両方を扱うときの混同を避ける。
- **条件 ID**　各条件の ID は定義内の JSON Pointer（例 `/when/all/0`）とする。作成者に ID の付与を求めず、同じ revision の中では安定している。
- **digest**　`contentDigest` は評価器で算出・照合しない（企画書 6.2）。ホストが渡した値を evidence に複写する。

## 公開 API（案）

```ts
export const RULE_SCHEMA = 'draflow.rule';
export const SEMANTICS_STRICT_1 = 'strict/1';
/** 評価器の build 情報。ホストが監査メタデータとして記録する。決定結果の同値性には含めない（企画書 5.1・6.3）。 */
export const RULES_BUILD: string; // package.json の version と一致することを境界試験で確認

export type DefinitionRef = { id: string; revision: number; contentDigest: string };

export type ResolvedRuleDefinition = {
  definition: RuleDefinition;      // draflow.rule の JSON。ホストが固定 revision を取得済み
  contentDigest: string;           // ホストが公開時に算出した値
  dependencies: readonly DefinitionRef[]; // strict/1 では空配列のみ受理
};

export function validateRuleDefinition(
  resolved: ResolvedRuleDefinition, options?: { limits?: Partial<RuleLimits> },
): { ok: true } | { ok: false; issues: DecisionIssue[] };

export function evaluateRule(
  resolved: ResolvedRuleDefinition, input: JsonObject, options?: EvaluationOptions,
): RuleResult; // matched / notMatched / invalid（企画書 6.2 の型）

export type EvaluationOptions = {
  limits?: Partial<RuleLimits>;    // ホストだけが指定する。定義から上限を変えられない
  trace?: 'none' | 'conditions' | 'conditionsWithValues'; // 既定 'conditions'
};

export type DecisionIssue = {
  code: 'invalid_definition' | 'invalid_input' | 'unsupported_version' | 'limit_exceeded';
  reason: string;                  // 'unknown_operator'、'type_mismatch'、'missing_required' 等の安定した詳細コード
  path?: string;                   // 定義内の JSON Pointer
  field?: string;                  // 入力 field ID
};
```

`validateRuleDefinition` は Designer やホストの公開処理から定義だけを検査するために使う。`evaluateRule` は毎回、定義の検証 → 入力の検証 → 評価の順で実行する。R1a では検証結果のキャッシュを持たず、R1a-04 の計測で必要と判断した場合に限り、`compileRule` を追加するか判断する。

## 意味論で R1a が確定させること

企画書 6.1〜6.3 に従い、未定の細部を次のとおり決める。

| 項目 | R1a の扱い |
| --- | --- |
| 演算子 | `eq`、`neq`、`gt`、`gte`、`lt`、`lte`、`in`、`hasField`、`isMissing`、`isNull`、`isNotNull`。グループは `all`、`any`。NOT・正規表現・部分一致は持たない |
| 定数の型 | 葉の定数は対象 field のスキーマ型と一致しなければ定義エラー。`eq`、`neq`、`in` の定数に null は書けない |
| 数値 | 有限数のみ。`-0` は `0` と等しい（`===`）。`integer: true` の field と定数は `Number.isSafeInteger` を満たす必要がある |
| 文字列 | UTF-16 コード単位の完全一致。大文字小文字・Unicode 正規化・前後の空白を変更しない |
| 空 | `all: []`、`any: []` は定義エラー。`in: []` は定義上有効で、評価は未一致（意図的な区別） |
| 入力 | 平坦な plain object のみ。prototype が `Object.prototype` か null、全キーがデータ property、値はプリミティブ。スキーマ外のキー、`__proto__`、`constructor`、`prototype` は入力エラー |
| 欠落と null | 企画書の表どおり。任意 field の欠落値・null 値を比較演算子に渡した時点で `invalid`（短絡で評価しなかった条件なら影響しない） |
| 出力スキーマ | `boolean`、`number`（`integer` 可）、`string`、`object`（`fields`）、`array`（`items`、`maxItems`）、各型の `nullable`。深さは定義の深さ上限に含める |
| 出力 | `matched` のときだけ、検証済み定数のコピー（JSON の parse/stringify による複製）を返す。`then` の有無はプロパティの有無で判定する |
| trace | 既定は条件ごとの `{ path, op, field, result }`（`true`、`false`、`skipped`、`invalid`）。値は `conditionsWithValues` のときだけ含める |
| サイズ | UTF-8 のバイト数を自前で数える（`TextEncoder` は ES2022 の lib にないため）。JSON の直列化サイズで判定する |
| version | `schema` が `draflow.rule` 以外、`schemaVersion` が 1 以外、`semanticsVersion` が `strict/1` 以外は `unsupported_version` |

## 上限の初期値（R1a-01・R1a-03 で境界試験、R1a-04 の計測で見直す）

深さ・条件数・`in` の要素数・文字列の長さ・field 数は、定義を安全に検証するために必要なので R1a-01 で実装する。UTF-8 のバイト数による上限は R1a-03 で実装する。定義の JSON の入れ子は、`maxDepth` から導いた上限（`2 × maxDepth + 8`）を超えた部分を読まずに拒否する。これにより、悪意のある深い文書でも検証の時間とメモリが上限に比例する範囲に収まる。

| 上限 | 既定 | 超過時 |
| --- | --- | --- |
| 定義の UTF-8 サイズ | 64 KiB | `limit_exceeded`（定義） |
| 入力の UTF-8 サイズ | 64 KiB | `limit_exceeded`（入力） |
| AST の深さ（グループの入れ子） | 16 | 同上 |
| 条件の総数（葉＋グループ） | 256 | 同上 |
| `in` の要素数 | 256 | 同上 |
| 文字列の長さ（定数・入力値） | 4,096 | 同上 |
| 入力スキーマの field 数 | 128 | 同上 |
| 出力定数の UTF-8 サイズ | 16 KiB | 同上 |
| 値つき trace の文字列の長さ | 256 | 切り詰めて `truncated: true`（invalid にしない） |

ホストは `limits` で値を下げることも上げることもできる。定義の JSON からは変更できない。超過は常に `invalid` で、false や未一致には丸めない。

## Issue 分割

1 issue = 1 delta とする。上から順に依存し、R1a-01 と R1a-02 は順番に、R1a-03 は R1a-02 の後に進める。

| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| G0-02a | ADR-A と `docs/adr/` の作成 | `docs/adr/0001-rules-package.md` | 本書の ADR-A 節の内容がレビューで合意される |
| G0-04 | README の非目標の更新 | `README.md` | 企画書 v0.3 第1章の対応表と矛盾しない（forms・RBAC/SSO は引き続き非目標、不変 revision は追加） |
| R1a-00 | パッケージの骨組みと検査への登録 | `packages/rules/{package.json,tsconfig.json,src/index.ts}`、`tsconfig.json`、`scripts/size-report.mjs`、`scripts/package-check.mjs`、`packages/rules/test/boundary.test.ts` | 空の entry が build・pack・空ホストへの導入を通る。境界試験（依存方向、禁止 API、runtime dependency 0）が通る |
| R1a-01 | 型と定義の検証、構造の上限 | `src/types.ts`、`src/definition.ts`、`src/schema.ts`、`src/issues.ts`、`src/collector.ts`、`src/limits.ts`、`src/plain.ts` | R-01：全分岐の事前検証、未知の version・演算子・field、型の不一致、空グループ、null 定数、`integer` 違反、`dependencies` が空でない、を path 付きで拒否する。getter を実行せずに plain data を確認し、深さ・条件数・`in`・文字列・field 数の上限を境界値で試験する |
| R1a-02 | 入力の検証と厳密な評価 | `src/input.ts`、`src/evaluate.ts` | R-02、R-04：missing と null の仕様、型の不一致、数値・文字列・集合、短絡、`skipped`、invalid と未一致の分離、入力を変更しない |
| R1a-03 | 定数出力・trace・バイト数の上限 | `src/output.ts`、`src/trace.ts`、`src/limits.ts`、`src/utf8.ts` | R-03、R-05、R-11、R-12：false/0/空文字/null の出力と `then` 省略の区別、既定 trace に値がない、各上限の境界値（上限ちょうどは受理、+1 で拒否）、危険なキー |
| R1a-04 | 公開 entry・配布物・同値性・計測 | `src/index.ts`、`packages/rules/test/fixtures/*.json`、`apps/demo/test/rules-equivalence.spec.mjs`、`apps/demo/bench/rules.mjs`、`package.json`（`bench:rules`） | R-08、P-02：tarball だけで Node から評価できる。同じ fixture を Node（vitest）と Chromium（Playwright）で評価し結果が一致する。サイズ予算と評価時間を記録する |

### 各 Issue の補足

- **R1a-00**　`package-check.mjs` の空ホスト検査に「rules だけを導入した consumer」を加える。`@draflow/rules` だけを依存に持つ project で評価を実行し、esbuild でブラウザ向けにバンドルしたときの入力に `@draflow/rules` の dist 以外が含まれないことを確認する。
- **R1a-01**　検証は最初の誤りで止めず、全 issue を定義の走査順に集める（100件で打ち切り、`too_many_issues` を付ける）。同じ定義からは常に同じ配列を返す。`schemaVersion` と `semanticsVersion` が未対応のときは、文書の意味を推測せずその issue だけを返す。`hasField`/`isMissing` は任意 field、`isNull`/`isNotNull` は nullable な field にだけ書ける（正しい入力では常に同じ結果になる条件は定義の誤りとする）。定義は木でなければならず、循環参照に加えて共有参照（同じオブジェクトを2か所から参照）も拒否する。JSON から読んだ定義には現れず、共有を許すと後続の走査が深さに対して指数的になるため。
- **R1a-02**　評価中に例外を外へ投げない。想定外の値も `invalid` に変換する（proxy の trap が投げた場合などは `unexpected_error`）。fixture は `{ name, definition, input, options?, expected }` の JSON（`packages/rules/test/fixtures/evaluation.json`）とし、R1a-04 の同値性試験と共有する。`definition` は `ResolvedRuleDefinition`、`expected` は照合する結果のキーだけを持ち、任意の `absent` に結果が持ってはならないキーを並べる（R1a-03 で追加）。import せず `JSON.parse` で読む（`__proto__` キーと `-0` を保つため）。次の細部をここで確定した。
  - 入力は getter を実行せずに一度だけ読み、値を複写してから評価する。issue は値を含めず、キーが field ID の形のときだけ `field` に名前を入れる。キー数が `maxInputFields` を超える入力は個々のキーを読まずに `too_many_fields` とする。
  - 比較演算子が欠落値に当たると `missing_value`、null に当たると `null_value`（いずれも `invalid_input`、`path` は条件の JSON Pointer）。最初の `invalid` で評価を止め、残りの条件は `skipped`、外側のグループは `invalid` とする。
  - trace の `result` は文字列 `'true' | 'false' | 'skipped' | 'invalid'`。グループも1件として記録し、`when` の全条件を文書順に1回ずつ含む。
  - `then` の定数出力と `conditionsWithValues` は R1a-03 で加えた。
- **R1a-03**　`conditionsWithValues` でも文字列は上限の長さで切り詰める。evidence には定義の参照、`semanticsVersion`、入出力スキーマの参照だけを入れ、入力値を入れない。次の細部をここで確定した。
  - バイト数は compact JSON（`JSON.stringify` の出力）の UTF-8 バイト数で、エスケープ（`\"`、`\n`、`\u0001`、単独のサロゲート）も含めて自前で数える。全 UTF-16 コード単位で Node の計測と一致することを試験する。
  - 定義のサイズは plain data の検査と同じ走査で数え、上限を超えた時点で走査を止める（`too_large`、path は `""`）。巨大なオブジェクト・配列は、キーを読む前に括弧とカンマの分で超過を検出する。出力のサイズは `then` 部分木に同じ検査を `maxOutputBytes` で適用する（path `/then`）。入力のサイズは検査を通った値とすべてのキーで数える。入力のキーにも `maxStringLength` を適用する。
  - `conditionsWithValues` の trace は、評価した葉が読んだ入力値だけを `value` に入れる。欠落した field と `skipped` の葉には入れない。定数は繰り返さない（`path` で固定された定義から引ける）。`maxTraceStringLength`（既定 256）を超える文字列はサロゲートペアを分割せずに切り、`truncated: true` を付ける。trace 全体の大きさは条件数とこの長さで抑えられるので、別の上限は設けない。
  - 出力は `matched` のときだけ、`then` の複製（JSON の値として再帰的に複製）を返す。`notMatched` と `invalid` には `output` キー自体がない。
- **R1a-04**　サイズ予算は暫定で「バンドル・minify 後 8 KB gzip 以下」とし、計測値 +20% に締め直して `size-report.mjs` に固定する。評価時間は、条件数 16 と 256 の定義で p50/p95/p99 を、trace の有無に分けて記録する。収容件数や応答時間の保証値は、この計測を元に後で決める。結果は次節「R1a-04 の計測」に記す。
  - 同値性の spec は Node の API（`node:fs`）と esbuild を使うため、既存の Node 連携 spec に合わせて `.mjs` にした。Node と Chromium の両方で `packages/rules/dist` を評価し、結果の JSON 文字列が全 fixture で一致すること、さらに fixture の `expected` と `absent` にも合うことを確認する。
  - `package:check` の rules 単体ホストは、企画書 6.3 の期限変更ルールを tarball から評価する（matched・notMatched・invalid）。型検査は lib を ES2022 だけにし、DOM と Node の型なしで公開型が成り立つことを確かめる。

## R1a-04 の計測

計測環境：Apple Silicon の開発機、Node 22、`pnpm build` 後に `pnpm bench:rules`。全条件が true になる定義を `all` のグループだけで組み、短絡で飛ばす条件を作らない（trace の全件が `true` であることを bench で確かめる）。1 回の呼び出しごとに定義と入力の全検証を含めて計る。値は 1 回あたりのミリ秒。

| 条件数（定義の大きさ） | trace | p50 | p95 | p99 |
| --- | --- | --- | --- | --- |
| 16（1.2 KB） | none | 0.020 | 0.026 | 0.072 |
| 16 | conditions | 0.019 | 0.026 | 0.065 |
| 16 | conditionsWithValues | 0.021 | 0.026 | 0.058 |
| 16 | 定義の検証のみ | 0.019 | 0.023 | 0.054 |
| 256（10.4 KB） | none | 0.191 | 0.263 | 0.339 |
| 256 | conditions | 0.193 | 0.266 | 0.351 |
| 256 | conditionsWithValues | 0.198 | 0.269 | 0.352 |
| 256 | 定義の検証のみ | 0.183 | 0.247 | 0.326 |

- 時間のほとんど（約 95%）は毎回の定義の検証で、条件の評価と trace の作成は合わせても 0.01 ms 程度である。trace の種類による差は誤差の範囲だった。
- **`compileRule` は R1a では追加しない。** 256 条件でも 1 回 0.2 ms 程度で、R1b の Workflow ノードや Prood の条件判定の想定件数では問題にならない。同じ定義を大量の入力に繰り返し適用するホストが現れたら、検証済みの定義を保持する `compileRule` で 1 回あたり 0.01 ms 程度まで下げられる。その時点で API を追加する。
- サイズ：`@draflow/rules` だけを minify してバンドルすると 5.25 KB gzip。予算を計測値 +20% の **6.3 KB** に締め直し、`pnpm size` で検査する。既存の element（49.8 KB）と demo（81.1 KB）の値は変わっていない（P-02）。
- CI の test ジョブで `pnpm bench:rules` を実行する。時間の上限は設けず、結果の正しさだけを確認する。

## v0.3 受入ケースとの対応

| 受入ケース | 確認する Issue | 方法 |
| --- | --- | --- |
| R-01 定義・型・field・空グループ・未知 version | R1a-01 | vitest |
| R-02 missing/null・型不一致・数値・文字列・集合 | R1a-02 | vitest、fixture |
| R-03 各上限・危険なキー・任意実行の不在 | R1a-03、R1a-00 | vitest、境界試験 |
| R-04 明示時刻・Node/ブラウザ同値・IO なし | R1a-02、R1a-04 | fixture を Node と Chromium で評価 |
| R-05 定数出力・then 省略・trace の機密値 | R1a-03 | vitest |
| R-06 旧 If/Filter の回帰 | 全体 | 既存の試験を無変更で通す。nodes に差分を入れない |
| R-07 新版公開・依存欠落・意味論変更 | R1a-01 | 評価器側は `unsupported_version` と依存の拒否まで。別 revision への置き換えをしないことはホストの責務として ADR-A に記す |
| R-08 Rules だけの consumer | R1a-00、R1a-04 | `package:check` |
| R-11 整数の範囲 | R1a-01、R1a-02 | vitest |
| R-12 既定 trace と digest | R1a-03、R1a-00 | vitest、境界試験（ハッシュ処理の不在） |
| P-02 従来構成への非混入 | R1a-00、R1a-04 | 境界試験、`size` の既存予算が変わらないこと |

## 検証コマンド

各 Issue で次を実行する。既存の失敗があれば、着手前の状態として別に記録する。

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm size
pnpm package:check
```

R1a-04 では追加で次を実行する。

```bash
pnpm test:browser apps/demo/test/rules-equivalence.spec.mjs
pnpm bench:rules
```

## 互換性への影響

- 既存パッケージ（core、nodes、runtime、storage、element）と apps/server のソース・公開 API・Workflow JSON に変更はない。新規パッケージの追加だけである。
- `scripts/size-report.mjs` と `scripts/package-check.mjs` の対象に rules が加わる。既存パッケージの予算と検査内容は変えない。
- `tsconfig.json` の references に `packages/rules` が加わる。

## R1a でやらないこと

Workflow ノードとして登録すること（R1b）、条件ビルダー・シミュレーター（R1c）、決定表・公開管理（R2）、State 判定（S1a）、Rule 間の参照、動的な出力式、正規表現・部分一致、日付の解析、検証結果のキャッシュ、digest の算出。

## 未決事項

- 上限の初期値は、R1a-04 の計測と Prood の実データ量を見て、R1b-04 で据え置くことに決めた（[R1b 計画](rules-r1b-plan.md#上限の既定値r1b-04-で確定)）。
- 演算子名の `hasField` は [ADR 0001](adr/0001-rules-package.md) に記録し、企画書 v0.3 の記述も更新した（2026-11-30）。
