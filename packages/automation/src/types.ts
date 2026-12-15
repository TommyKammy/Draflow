import type { DefinitionRef, FieldType, Scalar } from '@draflow/rules';

export interface Named {
  id: string;
  label: string;
}

export interface AutomationField extends Named {
  type: FieldType;
  required: boolean;
  /** Omit for an unrestricted scalar. An empty list permits no values. */
  choices?: readonly { value: Scalar; label: string }[];
}

export type WorkflowRef = Pick<DefinitionRef, 'id' | 'revision'>;

export interface AutomationEvent extends Named {
  fields: readonly AutomationField[];
  /** Published Rule revisions the host permits with this event's input. */
  rules?: readonly DefinitionRef[];
}

export interface AutomationOperation extends Named {
  arguments: readonly AutomationField[];
  /** Published workflows the host permits for this operation. */
  workflows?: readonly WorkflowRef[];
}

export interface AutomationCatalog {
  events: readonly AutomationEvent[];
  operations: readonly AutomationOperation[];
}

export type ArgumentBinding = { value: Scalar } | { field: string };

export interface AutomationDefinition {
  schema: 'draflow.automation';
  schemaVersion: 1;
  id: string;
  revision: number;
  event: string;
  condition?: DefinitionRef;
  wait?: {
    afterMs: number;
    key: string;
    cancel?: { event: string; key: string; condition?: DefinitionRef };
    recheck?: DefinitionRef;
  };
  operation: string;
  arguments: Record<string, ArgumentBinding>;
  workflow?: WorkflowRef;
}

export function matchesType(value: unknown, type: FieldType): value is Scalar {
  return typeof value === type && (type !== 'number' || Number.isFinite(value));
}
