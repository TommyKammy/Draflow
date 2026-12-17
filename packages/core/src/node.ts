import type {
  BinaryRef,
  ExecutionMode,
  Item,
  JsonObject,
  JsonValue,
  NodeSettings,
  OnErrorMode,
  ParamValue,
  PairedItem,
  PortData,
  TaskHint,
  WorkflowNode,
} from './types.js';

export type NodeCategory = 'trigger' | 'core' | 'transform' | 'flow' | 'network' | 'human';

export interface NodeMeta {
  /** Host declaration for a static publication preview. Omission means unknown. */
  externalEffect?: 'none' | 'read' | 'write';
  label: string;
  category: NodeCategory;
  description?: string;
  icon?: string;
  color?: string;
  docsUrl?: string;
  tags?: string[];
  hidden?: boolean;
}

export interface PortDef {
  type: string;
  label?: string;
  required?: boolean;
  multiple?: boolean;
}

export type NodeOutput = Item[] | Item[][] | PortData | void;

export interface CredentialSlot {
  name: string;
  label: string;
  required?: boolean;
}

export interface WaitRequest {
  mode: 'time' | 'event';
  dueAt: number;
}

/**
 * A wait the host handles for the node, such as an approval held by a host system.
 * The host stores `request`, does any IO itself, and resumes the node with
 * `reason: 'result'`. `dueAt` is when the host checks on it, not a timeout: no
 * branch is taken because the time passed. A host may use its own setting for a
 * `kind` instead, as it does for approvals. A host that does not handle `kind`
 * fails the run instead of waiting.
 */
export interface HostWaitRequest {
  mode: 'host';
  kind: string;
  dueAt: number;
  request: JsonObject;
}

export type SuspensionRequest =
  | WaitRequest
  | HostWaitRequest
  | { mode: 'child' | 'pages' }
  | { mode: 'return'; pairing: PairedItem[][] };

export interface WaitResult {
  reason: 'event' | 'time' | 'expired' | 'canceled' | 'result';
  items?: Item[];
  returnPairing?: PairedItem[][];
  failure?: string;
  data: JsonObject;
}

/**
 * Keys a recorded effect by a business operation instead of by the run (ADR 0004 §3):
 * every run that reaches the same step of the same operation shares one effect.
 */
export interface JournalScope {
  /** Read from the item, such as an operation ID. 1 to 256 characters. */
  operationKey: string;
  /** Names the effect within the workflow. Omitted: the node ID. */
  step?: string;
}

export type JournalItem = (index: number, fingerprint: string,
  send: (key: string) => Promise<JsonObject>, scope?: JournalScope) => Promise<JsonObject>;

export interface NodeType {
  /** Trusted host declaration for strict workflows. Change the implementation ID when
   * semantics change without a new typeVersion. External results cannot feed decisions. */
  determinism?: { kind: 'input' | 'pure' | 'external'; implementationId: string };
  /**
   * The `settings.onError` modes this node type supports. Omitted means all of them.
   * `'stop'` is always allowed. Declare this when an error mode would misroute items,
   * for example when `'continue'` would send the failed input to output 0 as a success.
   * Validation rejects other modes, and the engine runs them as `'stop'`.
   */
  errorModes?: readonly OnErrorMode[];
  /**
   * Parameters filled in together from a list the host supplies, such as the rule ID,
   * revision and content digest that pin a published rule. The editor asks the host for
   * the entries of each set and writes all of a set's parameters when one is chosen; the
   * parameters stay ordinary fields, so a host without a list still types them in.
   * Registration rejects a set that names no parameter, a nested or missing parameter,
   * a parameter another set already names, or one with structure of its own (collection,
   * fixed collection, filter, multi-select, resource locator): a set fills only string,
   * text, code, number, boolean, select, json and hidden parameters.
   */
  parameterSets?: readonly ParameterSet[];
  /**
   * `false`: the node's output must come from executing it. Validation and the engine
   * refuse pin data for it, and partial runs never reuse an earlier output. For nodes
   * whose output records a decision made elsewhere, such as an approval. Omitted: true.
   */
  pinnable?: boolean;
  journalMode?: (node: WorkflowNode) => 'keyed' | 'manual' | undefined;
  wait?: (ctx: NodeContext) => SuspensionRequest;
  type: string;
  version: number;
  meta: NodeMeta;
  ports: { inputs: PortDef[]; outputs: PortDef[] };
  /** At a join, treat connected branches skipped due to empty output as empty inputs. */
  acceptSkippedInputs?: boolean;
  parameters: ParamSchema[];
  /** Values written when adding a new node in the editor. Existing documents keep their schema defaults. */
  initialParameters?: WorkflowNode['parameters'];
  credentials?: CredentialSlot[];
  execute?: (ctx: NodeContext) => Promise<NodeOutput> | NodeOutput;
  trigger?: (ctx: TriggerContext) => Promise<TriggerHandle> | TriggerHandle;
  webhook?: (ctx: WebhookContext) => Promise<WebhookResult> | WebhookResult;
  methods?: NodeMethods;
}

/** Parameters of a node type that a host fills in together (see `NodeType.parameterSets`). */
export interface ParameterSet {
  /** Names the set within its node type. */
  name: string;
  label: string;
  description?: string;
  /** Top-level parameter names, all written when an entry is chosen. */
  parameters: readonly string[];
}

export interface NodeMethods {
  loadOptions?: Record<string, (ctx: LoadOptionsContext) => Promise<Option[]> | Option[]>;
  listSearch?: Record<string, (ctx: ListSearchContext) => Promise<Option[]> | Option[]>;
}

export type ParamSchema =
  | StringParam
  | TextParam
  | CodeParam
  | NumberParam
  | BooleanParam
  | SelectParam
  | MultiSelectParam
  | JsonParam
  | CollectionParam
  | FixedCollectionParam
  | ResourceLocatorParam
  | FilterParam
  | NoticeParam
  | HiddenParam;

interface BaseParam {
  name: string;
  label: string;
  description?: string;
  hint?: string;
  required?: boolean;
  default?: ParamValue;
  displayOptions?: DisplayOptions;
  placeholder?: string;
  /** Editor hint: offer no expression mode. The engine still evaluates "=" values. */
  noExpression?: boolean;
  /**
   * The stored value is used as is: the engine never evaluates it, so it cannot vary by
   * item or run, and validation rejects any string in it that starts with "=". For
   * values that pin something, such as a rule id and revision. Set `noExpression` too,
   * so the editor offers no expression mode. Only top-level parameters may set it:
   * `NodeRegistry.register` rejects it on a field inside a collection, because reading
   * the collection would evaluate that field. Mark the whole collection literal instead.
   */
  literal?: boolean;
}

export interface StringParam extends BaseParam {
  type: 'string';
  password?: boolean;
  rows?: number;
  requiresDataPath?: 'single' | 'multiple';
}

export interface TextParam extends BaseParam {
  type: 'text';
  rows?: number;
}

export interface CodeParam extends BaseParam {
  type: 'code';
  language?: 'javascript' | 'json' | 'text';
  rows?: number;
}

export interface NumberParam extends BaseParam {
  type: 'number';
  min?: number;
  max?: number;
  precision?: number;
}

export interface BooleanParam extends BaseParam {
  type: 'boolean';
}

export interface Option {
  label: string;
  value: string;
  description?: string;
  disabled?: boolean;
}

export type DynamicOptions = (ctx: LoadOptionsContext) => Promise<Option[]> | Option[];

export interface SelectParam extends BaseParam {
  type: 'select';
  options: Option[] | DynamicOptions;
}

export interface MultiSelectParam extends BaseParam {
  type: 'multiSelect';
  options: Option[] | DynamicOptions;
}

export interface JsonParam extends BaseParam {
  type: 'json';
  rows?: number;
}

export interface CollectionParam extends BaseParam {
  type: 'collection';
  fields: ParamSchema[];
  addLabel?: string;
}

export interface FixedCollectionParam extends BaseParam {
  type: 'fixedCollection';
  fields: ParamSchema[];
  multiple: boolean;
  itemTitle?: string;
  min?: number;
  max?: number;
}

export interface ResourceLocatorMode {
  name: string;
  label: string;
  type: 'string' | 'list';
  placeholder?: string;
  searchListMethod?: string;
}

export interface ResourceLocatorValue {
  __rl: true;
  mode: string;
  value: string;
  cachedResultName?: string;
  cachedResultUrl?: string;
}

export interface ResourceLocatorParam extends BaseParam {
  type: 'resourceLocator';
  modes: ResourceLocatorMode[];
}

export interface FilterCondition {
  left: string;
  operator: FilterOperator;
  right?: string;
}

export type FilterCombinator = 'and' | 'or';

export interface FilterValue {
  combinator: FilterCombinator;
  conditions: FilterCondition[];
}

export interface FilterParam extends BaseParam {
  type: 'filter';
  maxConditions?: number;
  allowedCombinators?: FilterCombinator[];
}

export interface NoticeParam extends BaseParam {
  type: 'notice' | 'callout';
  noticeType?: 'info' | 'warning' | 'danger' | 'success';
}

export interface HiddenParam extends BaseParam {
  type: 'hidden';
}

export type Condition =
  | string
  | number
  | boolean
  | null
  | { _cnd: Record<string, unknown> }
  | { eq: unknown }
  | { not: unknown }
  | { gte: number }
  | { lte: number }
  | { gt: number }
  | { lt: number }
  | { between: { from: number; to: number } }
  | { includes: string }
  | { startsWith: string }
  | { endsWith: string }
  | { regex: string }
  | { exists: true };

export interface DisplayOptions {
  show?: Record<string, Condition[]>;
  hide?: Record<string, Condition[]>;
}

export type FilterOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith'
  | 'regex'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'isEmpty'
  | 'isNotEmpty'
  | 'isTrue'
  | 'isFalse'
  | 'exists'
  | 'notExists';

export type EvidenceKind = 'dependency' | 'decision';

export interface NodeContext {
  /** Record an immutable decision dependency for an opted-in host. */
  recordEvidence?(kind: EvidenceKind, value: unknown): void;
  /** Input row of the callable entry associated with this output row. */
  callablePairing?(index: number): PairedItem[];
  resume?: WaitResult;
  journalItem?: JournalItem;
  /** All items of the primary input. */
  readonly items: readonly Item[];
  readonly itemCount: number;
  readonly runIndex: number;
  readonly mode: ExecutionMode;

  param<T = ParamValue>(name: string, itemIndex?: number, fallback?: T): T;
  /** Resolves expressions inside an arbitrary parameter value for the given item. */
  resolve<T>(value: T, itemIndex?: number): T;
  input(port?: string, index?: number): readonly Item[];
  firstInput(port?: string, index?: number): Item | undefined;
  forItem(index: number): ItemContext;
  each(fn: (item: Item, ctx: ItemContext, index: number) => void | Promise<void>): Promise<void>;

  /** Returns the items unchanged. A convenience for node authors. */
  output(items: Item | Item[]): Item[];
  /**
   * Records why the node produced its result; stored on the task as `hints`.
   * Only the first `MAX_TASK_HINTS` hints of an attempt are kept. Pass a function
   * to build the hint lazily: it is not called once the limit is reached.
   * Returns whether the hint was recorded.
   */
  hint(hint: TaskHint | (() => TaskHint)): boolean;

  readonly helpers: NodeHelpers;
  readonly credentials: CredentialReader;
  readonly logger: Logger;
  readonly signal: AbortSignal;
  readonly vars: Readonly<Record<string, JsonValue>>;
  readonly workflow: WorkflowInfo;
  readonly execution: ExecutionInfo;
}

export interface ItemContext {
  readonly item: Item;
  readonly itemIndex: number;
  param<T = ParamValue>(name: string, fallback?: T): T;
  resolve<T>(value: T): T;
}

export interface NodeHelpers {
  fetch: FetchLike;
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  random(): number;
  uuid(): string;
  hash(algo: 'sha256' | 'sha1', data: string | ArrayBuffer): Promise<string>;
  base64Encode(value: string): string;
  base64Decode(value: string): string;
}

export interface CredentialReader {
  /** Opaque transport for a configured slot. The node never receives the secret. */
  fetchForSlot?(slot: string, required: boolean): FetchLike;
  get(slot: string): Promise<Record<string, string> | null>;
}

export interface Logger {
  debug(message: string, data?: JsonObject): void;
  info(message: string, data?: JsonObject): void;
  warn(message: string, data?: JsonObject): void;
  error(message: string, data?: JsonObject): void;
}

export interface WorkflowInfo {
  id: string;
  name: string;
  timezone: string;
}

export interface ExecutionInfo {
  id: string;
  mode: ExecutionMode;
  startedAt: number;
}

export interface LoadOptionsContext {
  param<T = ParamValue>(name: string, fallback?: T): T;
  getCurrentNodeParameters(): Record<string, ParamValue>;
  readonly credentials: CredentialReader;
  readonly helpers: NodeHelpers;
  readonly node: WorkflowNode;
}

export interface ListSearchContext extends LoadOptionsContext {
  filter?: string;
  paginationToken?: string;
}

export interface TriggerContext {
  readonly node: WorkflowNode;
  readonly helpers: NodeHelpers;
  readonly credentials: CredentialReader;
  readonly logger: Logger;
  param<T = ParamValue>(name: string, fallback?: T): T;
  emit(items: Item | Item[]): Promise<void>;
  readonly signal: AbortSignal;
}

export interface TriggerHandle {
  stop(): Promise<void>;
  manualTrigger?(): Promise<Item[]>;
}

export interface WebhookRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
}

export interface WebhookResult {
  items?: Item[];
  response?: {
    status?: number;
    headers?: Record<string, string>;
    body?: string | JsonValue;
  };
  noResponse?: boolean;
}

export interface WebhookContext {
  readonly node: WorkflowNode;
  readonly request: WebhookRequest;
  readonly helpers: NodeHelpers;
  readonly credentials: CredentialReader;
  readonly logger: Logger;
  param<T = ParamValue>(name: string, fallback?: T): T;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface NodeTypeResolution {
  node: WorkflowNode;
  type: NodeType;
  settings: NodeSettings;
}

export function portItems(data: PortData | undefined, port: string, index: number): Item[] {
  return data?.[port]?.[index] ?? [];
}

export function primaryInput(data: PortData | undefined): Item[] {
  return portItems(data, 'main', 0);
}

export function binarySize(binary: Record<string, BinaryRef> | undefined): number {
  if (binary === undefined) return 0;
  let total = 0;
  for (const ref of Object.values(binary)) total += ref.byteSize ?? 0;
  return total;
}
