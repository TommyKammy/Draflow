/** The designer's labels and messages in English (the keys) and Japanese, as `@draflow/element` does. */
export type Locale = 'en' | 'ja';

const japanese: Record<string, string> = {
  'Rule designer': 'ルールデザイナー',
  'No issues': '誤りはありません',
  '{n} issues': '誤り {n} 件',
  '1 issue': '誤り 1 件',
  'Read only': '読取専用',
  'This definition has content this version cannot read. It is shown as it is and cannot be edited.':
    'この定義には、この版では読めない内容があります。そのまま表示し、編集はできません。',
  'Decision tables are not edited in this version yet. The definition is shown as it is.':
    '決定表の編集にはまだ対応していません。定義をそのまま表示します。',
  Title: 'タイトル',
  Description: '説明',
  When: '条件',
  Then: '出力',
  'No output': '出力なし',
  'Output editing comes with decision tables. The output is shown as it is.': '出力の編集は決定表と合わせて対応します。出力をそのまま表示します。',
  Conditions: '条件',
  Condition: '条件',
  Group: 'グループ',
  Match: '一致の条件',
  'All of these are true': 'すべてを満たす',
  'Any of these is true': 'いずれかを満たす',
  Field: '項目',
  Operator: '演算子',
  Value: '値',
  Values: '値',
  'Value {n}': '値 {n}',
  'Add value': '値を追加',
  'Remove value': '値を削除',
  'no field': '項目なし',
  'Choose an operator': '演算子を選ぶ',
  'unknown field': '不明な項目',
  'Add condition': '条件を追加',
  'Replace with a condition': '条件に置き換える',
  'No condition': '条件がありません',
  'Add group': 'グループを追加',
  Ungroup: 'グループを解除',
  'Move up': '上へ移動',
  'Move down': '下へ移動',
  Remove: '削除',
  'Issues outside the conditions': '条件の外の誤り',
  'The input schema has no fields.': '入力スキーマに項目がありません。',
  equals: '等しい',
  'does not equal': '等しくない',
  'is greater than': 'より大きい',
  'is at least': '以上',
  'is less than': 'より小さい',
  'is at most': '以下',
  'is one of': 'いずれかに等しい',
  'is present': '値がある',
  'is missing': '値がない',
  'is null': 'null である',
  'is not null': 'null でない',
  true: '真',
  false: '偽',
  // Values the designer could not take from an input.
  'Enter a number.': '数値を入力してください。',
  'This number is too large to keep exactly.': 'この数値は正確に保てない大きさです。',
  'Enter true or false.': 'true か false を入力してください。',
  // Issues of the headless check, by reason.
  'A group needs at least one condition.': 'グループには条件が1つ以上必要です。',
  'This field is not in the input schema.': '入力スキーマにない項目です。',
  'This operator cannot be used with this field.': 'この項目には使えない演算子です。',
  "The value does not match the field's type.": '値が項目の型と合いません。',
  'To compare with null, use “is null”.': 'null と比べるときは「null である」を使います。',
  'This field takes whole numbers in the safe range only.': 'この項目は、安全な範囲の整数だけを受け付けます。',
  'Required content is missing.': '必要な内容がありません。',
  'The value has the wrong type.': '値の型が誤っています。',
  'Conditions are nested too deeply.': '条件の入れ子が深すぎます。',
  'There are too many conditions.': '条件が多すぎます。',
  'There are too many values.': '値が多すぎます。',
  'The text is too long.': '文字列が長すぎます。',
  'The definition is too large.': '定義が大きすぎます。',
  'The rule has an output but no output schema.': '出力がありますが、出力スキーマがありません。',
  'The rule has an output schema but no output.': '出力スキーマがありますが、出力がありません。',
  'A required value is missing.': '必要な値がありません。',
  'There are too many items.': '項目が多すぎます。',
  'The identifier is not valid.': '識別子が正しくありません。',
  'The revision is not valid.': 'revision が正しくありません。',
};

export function translator(locale: Locale) {
  return (label: string, values?: Record<string, string | number>): string => {
    let text = locale === 'ja' && Object.hasOwn(japanese, label) ? japanese[label]! : label;
    for (const [key, value] of Object.entries(values ?? {})) text = text.replace(`{${key}}`, String(value));
    return text;
  };
}
export type Translate = ReturnType<typeof translator>;

/** The message for an issue of the headless check; the reason itself when it has none. */
const MESSAGES: Record<string, string> = {
  empty_group: 'A group needs at least one condition.',
  unknown_field: 'This field is not in the input schema.',
  operator_not_applicable: 'This operator cannot be used with this field.',
  type_mismatch: "The value does not match the field's type.",
  null_value: 'To compare with null, use “is null”.',
  not_integer: 'This field takes whole numbers in the safe range only.',
  missing_property: 'Required content is missing.',
  invalid_type: 'The value has the wrong type.',
  too_deep: 'Conditions are nested too deeply.',
  too_many_conditions: 'There are too many conditions.',
  too_many_values: 'There are too many values.',
  string_too_long: 'The text is too long.',
  too_large: 'The definition is too large.',
  then_without_output_schema: 'The rule has an output but no output schema.',
  output_schema_without_then: 'The rule has an output schema but no output.',
  missing_required: 'A required value is missing.',
  too_many_items: 'There are too many items.',
  invalid_id: 'The identifier is not valid.',
  invalid_revision: 'The revision is not valid.',
};

export function issueMessage(reason: string, t: Translate): string {
  return Object.hasOwn(MESSAGES, reason) ? t(MESSAGES[reason]!) : reason;
}

/** Operators and group kinds as the designer names them; `@draflow/rules` keeps the codes. */
export const OPERATOR_LABELS: Record<string, string> = {
  eq: 'equals',
  neq: 'does not equal',
  gt: 'is greater than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  in: 'is one of',
  hasField: 'is present',
  isMissing: 'is missing',
  isNull: 'is null',
  isNotNull: 'is not null',
};
export const GROUP_LABELS = { all: 'All of these are true', any: 'Any of these is true' } as const;
