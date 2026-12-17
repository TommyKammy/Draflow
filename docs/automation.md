# 自動化の定義と公開前の検証

`@draflow/automation` は任意で導入する。ホストが許可するイベントと操作を登録し、編集画面とサーバーで同じ検証を行う。既存のエディター、標準ノード、実行環境の設定は変わらない。

## 登録と検証

確認待ちになった時点から1時間後に案内を送る。返信があれば取り消す。ここではホストが取得した公開済みの Rule と Workflow の参照を例示する。実際の digest はホストに保存した値を使う。

```ts
import {
  createAutomationCatalog, type AutomationCatalog, type AutomationDefinition,
} from '@draflow/automation';

const record = { id: 'recordId', label: 'レコード', type: 'string', required: true } as const;
const pending = { id: 'still-pending', revision: 2, contentDigest: 'sha256:example' };
const workflow = { id: 'reminder', revision: 5 };
const permissions: AutomationCatalog = {
  events: [
    { id: 'entered', label: '確認待ちになった', fields: [
      record, { id: 'pending', label: '確認待ち', type: 'boolean', required: true },
    ], rules: [pending] },
    { id: 'answered', label: '返信が届いた', fields: [record] },
  ],
  operations: [{
    id: 'notify', label: '案内を送る', workflows: [workflow],
    arguments: [
      record,
      { id: 'template', label: '文面', type: 'string', required: true,
        choices: [{ value: 'reminder', label: '確認のお願い' }] },
    ],
  }],
};

const draft: AutomationDefinition = {
  schema: 'draflow.automation', schemaVersion: 1, id: 'follow-up', revision: 7,
  event: 'entered', condition: pending,
  wait: {
    afterMs: 3_600_000, key: 'recordId',
    cancel: { event: 'answered', key: 'recordId' }, recheck: pending,
  },
  operation: 'notify', workflow,
  arguments: { recordId: { field: 'recordId' }, template: { value: 'reminder' } },
};

const editor = createAutomationCatalog(permissions);
if (!editor.check(draft).ok) throw new Error('Unexpected invalid draft');

// サーバーが独自に取得した最新の許可内容で、画面を通らない JSON も検証する。
const current = createAutomationCatalog({ events: permissions.events, operations: [] });
const result = current.check(JSON.parse(JSON.stringify(draft)));
if (!result.issues.some(i => i.path === '/operation' && i.reason === 'unknown_operation'))
  throw new Error('Expected the revoked operation to fail');
```

- 登録には信頼できるホストが用意した型付きデータを使う。ID の重複や選択肢の型違いなど登録側の誤りは例外になる。`events` と `operations` は表示用の写しで、変更しても検証時の許可内容は変わらない。
- `check` は JSON として読み込んだ候補を検証し、`ok` と `issues` を返す。各指摘は JSON Pointer の `path` と機械判定用の `reason` を持つ。例えば `/arguments/template/value` の `choice_mismatch` は許可された文面に選び直せば直る。未知のプロパティも拒否する。
- 項目と引数は Rules の非 null の文字列、有限数、真偽値を扱う。固定値と起点イベントの項目参照のどちらか一方を指定する。必須引数には必須項目だけを割り当てられる。省略可能な参照元に値がなければ引数を省く。選択肢を持つ引数には、取り得る値がすべて許可されている項目だけを割り当てられる。
- 待機と取り消しの `key` はそれぞれのイベントにある必須の文字列項目を指す。対象の識別に使うため、両者に共通する値が少なくとも1つ必要になる。再入場で同じ対象に新しい待機が生じたときは別の世代として管理する。

## 保存・公開・実行の境界

1. ホストは上の文書全体を下書きとして保存する。公開時は、対象と権限に応じてカタログを作り直し、同じ候補を再検証する。クライアントの検証結果は信頼しない。検証の成功だけで公開は許可されない。ホストが認可、参照先との整合、保存テスト、現行版との競合を確認し、許可内容の変更と競合しないように公開を確定する。
2. 公開の単位は自動化の ID と revision で特定する不変の文書全体。ホストは登録内容の版またはその写しも保持する。起点イベントの受付時に公開版を固定し、待機、再開、再配送で同じ版を読む。見送り・循環停止も版と理由を保存し、再配送時に新版で再評価しない。旧版が失われていたら停止する。
3. 条件と再判定には起点イベントに対応する Rule を登録する。再判定ではホストが同じ入力形式で最新状態を取得する。取り消し条件には取り消しイベントの Rule を使う。ホストは各入力に適合する公開版だけを登録し、[Rule Evaluate](embedding.md) の `ruleId`、`revision`、`contentDigest` に対応付ける。指定した Workflow は操作に登録された ID と revision で取得する。参照するグラフと引数・権限の整合はホストが検査する。
4. 実行時にはホストがイベント入力と解決後の値、選択肢、最新の権限を再確認する。操作 ID を [Host Command](adr/0004-modes-commands-lifecycle.md) の `type` に、解決した引数を `input` に対応付け、固定の step とホストの operationId で送る。固定値だけで 4 KiB を超える場合は公開前に拒否する。参照値を含む全体の上限は実行時にも検査する。

公開前に `checkAutomationSource({ definition, catalog, rules })` を呼ぶと、カタログで許可された版と Rule の実体を照合できる。開始条件、再判定、取り消し条件を検査し、欠損、同一 ID・版の重複、digest の不一致、不正な定義には `invalid_rule`、型の不一致や必須項目を保証できない場合には `incompatible_rule_input` と該当箇所の JSON Pointer を返す。ホストは本文と digest の対応も確認する。新しい規約の定義では [ADR 0005](adr/0005-decision-tables-publication.md) に従い `computeContentDigest` を使える。

自動化 ID は4,096 UTF-16コード単位まで。固定値は正しい Unicode を使い、待機時間と期限には [ADR 0007 の上限](adr/0007-automation-trial.md) を適用する。固定値と必須の参照元から必ず生成される引数だけで4 KiB を超える定義は公開できない。入力はホストが確定した JSON データを渡す。

このパッケージは保存、認可、Rule の取得、実際の予約やコマンド送信を行わない。

期限の計算と再判定、Wait とホスト台帳への接続は [自動化の待機と再開](automation-wait.md) を参照。

イベントを受け付ける際の循環検出、操作 ID、ホストでの一括確定は [自動化の循環停止と二重適用の防止](automation-causality.md) を参照。
