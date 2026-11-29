/** JSON values as accepted by Rules: plain data only (see plain.ts). */
export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** A non-null primitive a condition can compare against. */
export type Scalar = boolean | number | string;

export type FieldType = 'boolean' | 'number' | 'string';

/** One input field. The key in `InputSchema.fields` is its stable ID, not a display name. */
export interface FieldSchema {
  type: FieldType;
  required: boolean;
  nullable: boolean;
  /** Only for `number`: values must be safe integers. */
  integer?: boolean;
}

export interface InputSchema {
  id: string;
  revision: number;
  fields: { [fieldId: string]: FieldSchema };
}

export interface PrimitiveValueSchema {
  type: 'boolean' | 'number' | 'string';
  /** Only for `number`. */
  integer?: boolean;
  nullable?: boolean;
}

export interface ObjectValueSchema {
  type: 'object';
  fields: { [key: string]: PropertySchema };
  nullable?: boolean;
}

export interface ArrayValueSchema {
  type: 'array';
  items: ValueSchema;
  maxItems: number;
  nullable?: boolean;
}

export type ValueSchema = PrimitiveValueSchema | ObjectValueSchema | ArrayValueSchema;

/** A property of an object value: whether it must be present and may be null is always explicit. */
export type PropertySchema = ValueSchema & { required: boolean; nullable: boolean };

export type OutputSchema = ValueSchema & { id: string; revision: number };

export type EqualityOperator = 'eq' | 'neq';
export type OrderOperator = 'gt' | 'gte' | 'lt' | 'lte';
export type PresenceOperator = 'hasField' | 'isMissing' | 'isNull' | 'isNotNull';
export type Operator = EqualityOperator | OrderOperator | 'in' | PresenceOperator;

export type LeafCondition =
  | { field: string; op: EqualityOperator; value: Scalar }
  | { field: string; op: OrderOperator; value: number }
  | { field: string; op: 'in'; value: Scalar[] }
  | { field: string; op: PresenceOperator };

export interface AllCondition {
  all: Condition[];
}

export interface AnyCondition {
  any: Condition[];
}

export type Condition = AllCondition | AnyCondition | LeafCondition;

/** A `draflow.rule` document as stored by the host. */
export interface RuleDefinition {
  schema: 'draflow.rule';
  schemaVersion: 1;
  id: string;
  revision: number;
  semanticsVersion: 'strict/1';
  title?: string;
  description?: string;
  /** Host data carried with the definition. Never interpreted by the evaluator. */
  metadata?: JsonObject;
  inputSchema: InputSchema;
  /** Present exactly when `then` is. */
  outputSchema?: OutputSchema;
  when: Condition;
  /** Constant output of a match. Its presence, not its value, decides that the rule has an output. */
  then?: JsonValue;
}

export interface DefinitionRef {
  id: string;
  revision: number;
  contentDigest: string;
}

/** A definition the host has fetched at a fixed revision, with what it depends on. */
export interface ResolvedRuleDefinition {
  definition: RuleDefinition;
  /** Computed by the host at publication. Copied into evidence, never computed or checked here. */
  contentDigest: string;
  /** `strict/1` rules reference no other definitions, so this must be empty. */
  dependencies: readonly DefinitionRef[];
}
