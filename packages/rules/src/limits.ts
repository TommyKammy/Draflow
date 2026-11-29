/**
 * Limits the host sets through options. A definition can never change them.
 * Byte sizes are UTF-8 bytes of compact JSON, as `JSON.stringify` writes it.
 */
export interface RuleLimits {
  /** Nesting depth of `all`/`any` groups, and of object/array output schemas. */
  maxDepth: number;
  /** Conditions in one definition, groups and leaves together. */
  maxConditions: number;
  /** Values in one `in` list. */
  maxInValues: number;
  /** Length, in UTF-16 code units, of any string in a definition or input. */
  maxStringLength: number;
  /** Fields in an input schema, and keys in an input. */
  maxInputFields: number;
  /** Size of the definition document. */
  maxDefinitionBytes: number;
  /** Size of the input. */
  maxInputBytes: number;
  /** Size of the constant output (`then`). */
  maxOutputBytes: number;
  /** Length, in UTF-16 code units, beyond which a string in a value-carrying trace is cut. */
  maxTraceStringLength: number;
}

export const DEFAULT_RULE_LIMITS: Readonly<RuleLimits> = Object.freeze({
  maxDepth: 16,
  maxConditions: 256,
  maxInValues: 256,
  maxStringLength: 4096,
  maxInputFields: 128,
  maxDefinitionBytes: 64 * 1024,
  maxInputBytes: 64 * 1024,
  maxOutputBytes: 16 * 1024,
  maxTraceStringLength: 256,
});

/**
 * JSON nesting allowed anywhere in a definition, derived from `maxDepth`. A group
 * level takes two JSON levels (`all`, index), and a leaf and its `in` list four
 * more; output schemas take two per level. The margin covers the document root.
 */
export function maxNesting(limits: RuleLimits): number {
  return 2 * limits.maxDepth + 8;
}

/** Issues collected for one call. Further issues are summarised as `too_many_issues`. */
export const MAX_ISSUES = 100;

/** Merges host overrides over the defaults; `undefined` when an override is not a positive safe integer. */
export function resolveLimits(overrides: Partial<RuleLimits> | undefined): RuleLimits | undefined {
  const limits: RuleLimits = { ...DEFAULT_RULE_LIMITS };
  if (overrides === undefined) return limits;
  if (typeof overrides !== 'object' || overrides === null) return undefined;
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(DEFAULT_RULE_LIMITS, key)) return undefined;
    const value = (overrides as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return undefined;
    limits[key as keyof RuleLimits] = value;
  }
  return limits;
}
