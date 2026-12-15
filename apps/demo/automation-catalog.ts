import type { AutomationCatalog } from '@draflow/automation';
import { answered, earlier, numericOwner, pending } from './automation-rules.js';

const waiting = { id: 'pending', label: '確認待ち', type: 'boolean', required: true } as const;
export const workflow = { id: 'send', revision: 3 };
const record = { id: 'record', label: 'レコード ID', type: 'string', required: true } as const;

export function permissions(policy: string): AutomationCatalog {
  const allowed = policy === 'missing' ? [pending] : [pending, earlier];
  const templates = [{ label: '再確認のお願い', value: 'followup' }];
  if (policy !== 'retired') templates.unshift({ label: '確認のお願い', value: 'first' });
  const catalog: AutomationCatalog = {
    events: [
      { id: 'entered', label: '確認待ちになった', rules: policy === 'changed' ? [numericOwner] : allowed, fields: [
        record, waiting, { id: 'owner', label: '担当者 ID', type: policy === 'changed' ? 'number' : 'string', required: true },
        { id: 'count', label: '確認回数', type: 'number', required: true },
        { id: 'memo', label: '備考', type: 'string', required: false },
      ] },
      { id: 'reply', label: '返信が届いた', fields: [record], rules: [answered] },
      { id: 'updated', label: '状態が変わった', fields: [record, waiting], rules: allowed },
    ],
    operations: [
      { id: 'notify', label: '案内を送る', workflows: [workflow], arguments: [
        { id: 'to', label: '宛先', type: 'string', required: true },
        { id: 'template', label: '案内文', type: 'string', required: true, choices: templates },
        { id: 'priority', label: '優先通知', type: 'boolean', required: false },
      ] },
      { id: 'update', label: '状態を変更する', arguments: [
        record,
        { id: 'state', label: '変更先', type: 'string', required: true, choices: [
          { label: '確認中', value: 'checking' }, { label: '確認済み', value: 'done' },
        ] },
        { id: 'count', label: '確認回数', type: 'number', required: false },
      ] },
    ],
  };
  return policy === 'revoked' ? { ...catalog, operations: catalog.operations.filter(o => o.id !== 'notify') } : catalog;
}
