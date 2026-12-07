# ADR 0002　Rule Evaluate ノードと core の2つの拡張

- **状態**　採用（2026-11-30）。R1b-00〜R1b-03（#61〜#65）で実装済み。R1b-04（#66）で Phase 8.4 への適用と上限を判断した。
- **対象**　`packages/rule-node`（`@draflow/rule-node`）、`packages/core` の `NodeType.errorModes` と `ParamSchema.literal`
- **関連**　機能拡張企画書 v0.3 第6.3節・第6.4節（R1b）、[R1b 計画](../rules-r1b-plan.md)、[ADR 0001](0001-rules-package.md)

## 背景

ADR 0001 で、`@draflow/rules` は Workflow に依存しない単独パッケージにした。依存の向きは「core、nodes、runtime、storage、element、apps/server は rules を import しない」とし、R1b でオプションノードを足すときに見直すことにしていた。

企画書 v0.3 は R1b に、次の4点を求めている。

- Rule Evaluate ノードはオプションのレジストリから登録し、標準ノードセットに必須で加えない。
- 定義の解決と入力の射影はアダプターが行い、純粋評価器に渡す。
- 判定値と評価証跡を下流に渡し、`invalid` は明示的なエラーにする。
- Workflow からの Rule 参照は ID・revision・内容で固定し、実行中に `latest` へ解決し直さない。旧 revision が欠けたら停止する。

既存の core には、これを守るための仕組みが2つ欠けていた。

- **`onError: 'continue'` が誤った経路に流す。** engine は失敗したノードの入力 item を出力 0 に流す。Rule Evaluate の出力 0 は `Matched` なので、`invalid` が一致として下流に進んでしまう。
- **`noExpression` は値を固定しない。** `noExpression` はエディターに式の入力欄を出さないという指定だけで、engine は `=` で始まる値を評価する。既存の動作もこれに依存している。HTTP ノードの `authentication` は `noExpression` だが、`'={{ $json.auth }}'` のような動的な値を使え、公開 preview はこれを `runtime` として扱う。また `'=none'` は `none` に展開される。

## 決定

### 1. パッケージの境界

- **置き場所。** 新しいパッケージ `packages/rule-node`（`@draflow/rule-node`）とする。`@draflow/rules` は runtime dependency 0 のまま変えず、`@draflow/nodes` と `standardNodes` も変えない。
- **依存。** 実行時の依存は `@draflow/core` と `@draflow/rules` の2つだけとする。core からは `import type` / `export type` だけで読む。ホストのバンドルに、このパッケージ経由で core のコードが入ることはない。
- **依存の向き。** core、nodes、runtime、storage、element、rules、apps/server は、rule-node を import しない。dependencies、peerDependencies、optionalDependencies にも入れない。rules を import してよいのは rule-node だけであり、ADR 0001 の規則は既存のパッケージについてそのまま保つ。
- **試験だけの依存。** apps/server は、ホスト上の試験のために rule-node を devDependencies に持つ。ソースからは import しない。
- **境界試験。** `packages/rule-node/test/boundary.test.ts` で、上の規則を検査する。あわせて、時計、乱数、IO、ホストのグローバルを参照しないこと（`Date`、`Math.random`、`fetch`、`globalThis`、`process` など）も検査する。ホストのサービスは resolver を通してだけ使う。

### 2. ノードの契約

```ts
registry.register(createRuleEvaluateNode({
  resolve: (ref: { id: string; revision: number }, signal: AbortSignal) =>
    ResolvedRuleDefinition | undefined | Promise<ResolvedRuleDefinition | undefined>,
  limits?: Partial<RuleLimits>,
}));
```

- **登録はファクトリーで行う。** `NodeContext` には、ホストのサービスを渡す口がない。そこでホストが resolver と上限を渡してノードを作る。上限はホストだけが決め、Workflow の作成者は変えられない。
- **固定参照。** `ruleId`、`revision`、`contentDigest` を持つ。resolver は実行ごとに1回、`{ id, revision }` で呼ぶ。返った定義はホストの上限で検証し、3つの値がすべて一致しなければエラーにする。resolver は、その revision がなければ `undefined` を返す。別の revision や latest を返してはならない。
- **入力の射影。** 入力は、定義の `inputSchema` に宣言された field だけで作る。
  - `inputs`（field ID から値への JSON オブジェクト。値は式にできる）に書いた field は、その値を使う。
  - 書いていない field は、item の同じ ID の own property から読む。
  - 宣言外のキーは読まない。値が `undefined` の field は欠落として扱う。
- **出力。** If と同じく、出力 0 を `Matched`、出力 1 を `Not matched` とする。各 item の `json[resultField]`（既定は `rule`）に、`{ status, output?, evidence, trace? }` を入れる。binary と pairing は保つ。
- **trace。** 選べるのは `conditions`（値を含まない）と `none` だけとする。`conditionsWithValues` は出さない。item の JSON は実行台帳に保存されるので、入力値が複写されると機密値が残るためである。
- **失敗。** 次の場合は `RuleEvaluateError`（message は `<code>: …`）でノード全体を失敗にし、何も流さない。message は code・path・field ID だけを持ち、入力値は持たない。

  | code | 状況 |
  | --- | --- |
  | `invalid_rule_reference` | 固定参照のパラメーターの型が正しくない |
  | `invalid_node_parameter` | ノードのパラメーターの値が正しくない |
  | `rule_not_found` | resolver がその revision を返さなかった |
  | `rule_definition_invalid` | 返った定義がホストの上限で検証を通らない |
  | `rule_reference_mismatch` | 返った定義の id・revision・digest が固定した値と一致しない |
  | `unknown_input_mapping` | `inputs` に宣言外の field がある |
  | `rule_input_invalid` | 1件でも item が `invalid` になった |
  | `rule_conflict` | UNIQUE の決定表で、1件でも item が2行以上に当たった（R2-06、ADR 0005 の10）。message は当たった行の `id` を持つ |

- **外部作用。** `externalEffect: 'none'` を宣言する。公開 preview はノードの先の分岐まで辿り、ノード自身の外部作用は出さない。

### 3. core の拡張1：`NodeType.errorModes`

- **宣言。** ノード型は、許す `onError` のモードを `errorModes` で宣言できる。省略した場合は、今までどおりすべてを許す。`'stop'` は宣言の有無にかかわらず常に許す。既定値であり、item を流さないためである。
- **拒否と多重の防御。** `validateWorkflow` は、宣言外のモードを `ON_ERROR_UNSUPPORTED` で拒否する。`ExecutionEngine.run` は開始時に検証するので、そうした Workflow は実行されない。さらに `resolveNodeSettings(node, nodeType)` も、宣言外のモードを `'stop'` に解決する。
- **Rule Evaluate の宣言。** `['errorOutput']` を宣言する。`errorOutput` はエラーの item を error 出力に送り、`Matched` には何も流さない。

### 4. core の拡張2：`ParamSchema.literal`

- **評価しない。** `literal: true` のパラメーターは、engine が評価せず、値（または既定値）の複製を返す。
- **式を拒否する。** `validateWorkflow` は、値のどこかに `=` で始まる文字列があれば `LITERAL_PARAMETER_EXPRESSION` で拒否する。
- **付けられる場所。** いちばん外側のパラメーターだけに付けられる。collection の中の field に付けても、collection を読むと中身が評価されてしまう。そのため `NodeRegistry.register` は、入れ子の field に `literal` を付けたノード型を拒否する。collection 全体を `literal` にすれば、中の field はすべて評価されない。
- **`noExpression` との関係。** エディターに式の入力欄を出さないよう、`literal` のパラメーターには `noExpression` も付ける。`noExpression` の意味は変えない。

### 5. 配布物の検査とサイズ

- **`pnpm package:check`。** 空のホストに tarball から rule-node を登録し、Manual → Set → Rule Evaluate で企画書 6.3 の期限変更ルールを評価して、`Matched` に流れることを確かめる。`@draflow/rules` だけを入れたホストの検査（ADR 0001）はそのまま残す。
- **`pnpm size`。** rules を external にしたノード自身のコードの予算を 2.1 KB gzip とする（計測値 1.74 KB の +20%）。core のコードがバンドルに入らないことも、同じ検査で確かめる。

### 6. 利用者と上限

- **利用者。** ノードを最初に使うのは、I1a の期限変更の経路選択（企画書 13.2 の手順2）である。
- **Phase 8.4 の「もし」は移さない。** Prood が、配送の振り分け、試運転、適用の直前の3か所で、自分のトランザクションの中で評価しているためである。根拠と strict/1 での書き方は、[R1b 計画](../rules-r1b-plan.md#phase-84-への適用可否r1b-04-で確定)に記録した。
- **上限の既定値。** ADR 0001 の値を据え置く。

## 検討した代替案

| 案 | 採らなかった理由 |
| --- | --- |
| `@draflow/rules/workflow` の subpath に置く | 純粋なパッケージに、Workflow 向けの入口と core の型への依存が入る |
| `@draflow/nodes` の中に置く（`standardNodes` には入れない） | nodes が rules に実行時依存し、ADR 0001 の依存の向きが変わる。rules を使わないホストの依存も増える |
| 1出力にして、後段の If で `rule.status` を見て分ける | 経路の選択が2段になり、`invalid` や未一致の誤配線が起きやすい |
| `ruleId` と `revision` だけで固定する | 公開済み revision の内容を、ホストが差し替えないことに頼ることになる。企画書は内容まで固定することを求めている |
| `noExpression` を engine でも評価しない指定に変える | HTTP の `authentication` の動的な値と、`=none` の展開という既存の機能を壊す。実際に `preview.test.mjs` が失敗した |
| ノードが `continue` のときも安全に振る舞うよう工夫する | ノードは自分の `onError` の設定を読めない。出力の順序を変えても、invalid を未一致に丸めることになる |
| 値を含む trace も選べるようにする | 実行台帳に入力値が残る。保存先と保持期間を決めてから加える |

## 結果

- **得られること。** ホストは `standardNodes` に1行足すだけで Rule Evaluate を使える。Prood のワーカーも同じ形で登録できる。公開した Workflow は、決まった revision と内容の Rule だけで判定し、再起動しても再開しても変わらない。revision が欠けた実行は停止する。
- **core の拡張。** core に任意のプロパティが2つ増えた。どちらも宣言しないノードの動作は変わらない。
- **エディターは未対応。** On Error の選択肢をノード型の宣言で絞ることと、Rule を選ぶ UI は、R1c 以降で加える。今のエディターは `continue` を選べるが、検証で拒否される。R1c で、On Error の選択肢を `errorModes` で絞ることと、ホストの一覧から Rule を選ぶ一般の口を element に加えると決めた（[ADR 0006](0006-rule-designer.md)、R1c-06）。R1c-06 で加えた。エディターは宣言されたモードだけを出し、Rule Evaluate はパラメーターの組 `rule`（`ruleId`・`revision`・`contentDigest`）を宣言して、ホストの一覧から3項目を一度に入れる（[embedding.md](../embedding.md#rule-evaluate-ノードをつなぐ)）。
- **評価ごとの検証。** item ごとの評価で定義を検証し直す。計測では問題にならない規模であり、`compileRule` は引き続き必要になってから追加する。
