/** Registers `<draflow-rule-designer>` on import, as `@draflow/element/define` does for the editor. */
import { defineRuleDesigner } from './element/designer.js';

export type { FieldLabel, FieldLabels, RuleChangeDetail, RuleDesignerElement } from './element/designer.js';

defineRuleDesigner();
