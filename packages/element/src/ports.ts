import type { PortData, PortDef } from '@draflow/core';
import type { Translate } from './locale.js';

export interface PortSlot { port: PortDef; key: string; index: number }

/** Numbers each port within its type, matching `PortData[type][index]`. */
export function portSlots(ports: readonly PortDef[]): PortSlot[] {
  const seen = new Map<string, number>();
  return ports.map(port => {
    const index = seen.get(port.type) ?? 0;
    seen.set(port.type, index + 1);
    return { port, key: port.type, index };
  });
}

/** Port label lookup keyed like `PortData`, for ports that declare one. */
export function portLabels(ports: readonly PortDef[]): Record<string, (string | undefined)[]> {
  const labels: Record<string, (string | undefined)[]> = {};
  for (const { port, key, index } of portSlots(ports)) (labels[key] ??= [])[index] = port.label;
  return labels;
}

/** `True · main[0]`, or `main[0]` for an unlabeled port. */
export function slotName(t: Translate, key: string, index: number, label?: string) {
  return (label ? t(label) + ' · ' : '') + key + '[' + index + ']';
}

export function itemCount(data: PortData | undefined, key: string, index: number) {
  return data?.[key]?.[index]?.length ?? 0;
}
