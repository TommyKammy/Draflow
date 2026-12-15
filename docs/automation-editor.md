# 自動化エディター

`@draflow/automation-editor` は [ホストが登録したイベント・操作](automation.md) から自動化定義を組み立てる任意の Web Component。日本語の画面で公開済みの条件とワークフローを選ぶ。条件自体は [Rule Designer](rule-designer.md) で編集し、ホストが公開する。サーバー検証だけを使う場合はエディターを導入する必要はない。

## ホストに置く

```ts
import { defineAutomationEditor } from '@draflow/automation-editor';
import type { AutomationCatalog, AutomationDefinition, WorkflowRef } from '@draflow/automation';

export function mountAutomation(
  container: HTMLElement,
  catalog: AutomationCatalog,
  draft: AutomationDefinition,
  label: (kind: 'rule' | 'workflow', ref: WorkflowRef) => string,
  save: (draft: AutomationDefinition) => void,
  requestPublication: (candidate: AutomationDefinition) => void,
) {
  defineAutomationEditor();
  const editor = document.createElement('draflow-automation-editor');
  editor.catalog = catalog;
  editor.referenceLabel = label;
  editor.definition = draft;
  editor.addEventListener('draflow-automation-save', e => save(e.detail.definition));
  editor.addEventListener('draflow-automation-publish', e => requestPublication(e.detail.definition));
  container.append(editor);
  return editor;
}
```

- `catalog` にホストの許可内容を渡す。差し替えると編集中の文書をそのまま再検証する。選択肢や項目の廃止、型の変更、参照する版の不一致を該当欄に表示する。削除された引数は明示的に削除できる。
- `definition` は下書きの写し。新規作成時はホストが ID と revision を発行し、`event` と `operation` を空文字、`arguments` を空オブジェクトにする。代入すると未確定の入力を含めて文書が置き換わる。保存後に公開版を固定し、次の版を開く判断はホストが行う。
- `referenceLabel` はホストの表示名を返す。省略時は ID を使う。選択した条件には ID、revision、contentDigest が入る。ワークフローには ID と revision が入る。
- `readonly` 属性で編集・保存・公開の操作を無効にする。認可はホストが行う。外観には Rule Designer と共通の `--draflow-*` 変数が使える。

## 編集と確認

操作を切り替えるとその操作の引数とワークフローを設定し直す。固定値は型に応じて選択欄または入力欄で指定し、入力項目の候補は必須指定、型、選択肢が合うものに絞る。数値は Rule Designer の `parseScalar` で検査する。待ち時間は正の整数と単位で指定し、ミリ秒で保持する。取り消しは別イベントとその対象キーで関連付ける。本番の予約と業務処理はホストが担当する。

`draflow-automation-change`、`draflow-automation-save`、`draflow-automation-publish` はいずれも `bubbles` と `composed` が有効で、`detail` に `definition` の写しと `check` の結果が入る。数値を読み取れないときや値の指定途中は以前の値を送らず、保存と公開を止める。検証エラーを含む下書きは保存を依頼できる。検証を通った候補だけが公開を依頼できる。サーバーでは現在の権限からカタログを作り直し、候補の検証・認可・版の競合確認を行う。

## 下書きの試行

ホストのボタンから `openAutomationTrial(editor, { rules, sample })` を呼ぶ。`rules` は許可された固定版の Rule、`sample` はサンプル入力の初期値。信頼できるホストが表示可能なデータだけを渡す。`editor.hasPendingInput` が真のときは、前の確定値での試行を止める。

「下書きを試す」で起点の担当者や時刻を変更し、「期限まで進める」を押す。次は「待機中のイベント」に「返信が届いた」を指定して同じ下書きを試す。直前の結果、条件の成否、時刻、引数と見送り理由を比較できる。「状態を変更」で変更後の確認待ちを「いいえ」にすれば期限時に再判定する。模擬応答を「応答なし」にすると操作予定を残して停止する。

[試行の契約](adr/0007-automation-trial.md) に従い、モーダルを開いたときの下書きの写しとサンプルだけで計算する。指定できる途中のイベントは1件。各試行で時計を起点から進め直す。保存・公開の要求や実送信は発生しない。

## デモ

`pnpm dev` で「自動化」を開く。「空の定義から作成」で起点を「確認待ちになった」、実行時期を「一定時間後に実行」、取り消しイベントを「返信が届いた」にする。両方の対象を「レコード ID」にし、期限時に「確認待ちが続いている」を再判定する。操作を「案内を送る」にし、宛先を入力項目「担当者 ID」、案内文を固定値「確認のお願い」にする。

「下書きを保存」後に再読み込みし、ホスト設定で「案内文を廃止」「項目の型を変更」を試せる。デモの保存先はそのブラウザーの localStorage。公開もデモ内の版を記録するだけで、実際の通知や業務更新は発生しない。

「項目の型を変更」では「確認待ちになった」の担当者 ID が数値に変わる。既存の下書きの参照は自動では変わらない。リマインダーの宛先に「レコード ID」を選び、実行条件と期限時の再判定を数値型に対応する「確認待ちが続いている · v3」に選び直す。
