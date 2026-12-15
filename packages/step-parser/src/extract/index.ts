// Layer 3: semantic extraction. extractSemantics runs every extractor over a bound model; the pieces are exported
// for callers that want only some of them.

import type { StepModel } from '../bind.ts';
import type { Diagnostic } from '../model.ts';
import { extractProducts, type ProductStructure } from './products.ts';
import { extractValidationProperties, type ValidationProperty } from './properties.ts';
import { Reader } from './reader.ts';
import { extractStyles, type Styles } from './styles.ts';
import { Units } from './units.ts';

/** What a file means, as `extractSemantics` reads it. */
export interface Semantics {
  /** Products, the assembly tree with its placements, and the shape representations reached. */
  structure: ProductStructure;
  /** Styled items and layers, as written. */
  styles: Styles;
  /** Geometric and assembly validation properties. */
  validation: ValidationProperty[];
  /** Problems the extractors met, by severity and instance id. */
  diagnostics: Diagnostic[];
}

/**
 * Run every Layer 3 extractor over a bound model, through one Reader and one Units; problems are diagnostics, never
 * throws.
 */
export function extractSemantics(model: StepModel): Semantics {
  const r = new Reader(model);
  const units = new Units(r);
  const structure = extractProducts(r, units);
  const styles = extractStyles(r);
  const validation = extractValidationProperties(r, units);
  return { structure, styles, validation, diagnostics: r.diagnostics };
}

export { Reader, numberOf, numbersOf } from './reader.ts';
export { Units, type Unit, type UnitKind, type RepresentationContext } from './units.ts';
/** 4x4 transform matrices, column-major in a Float64Array(16): identity, products, inverses and the like. */
export * as math from './math.ts';
export type { Mat4, Vec3 } from './math.ts';
export { placement, operator, transformation, mappedItem, point, direction } from './placement.ts';
export {
  extractProducts, productInstances, productRepresentations, type ProductStructure, type Product, type ProductDocument,
  type Occurrence, type ShapeRepresentation, type RelatedRepresentation, type ProductInstance,
} from './products.ts';
export { extractStyles, effectiveStyle, colour, type Styles, type Style, type StyledItem, type Layer,
  type Rgb } from './styles.ts';
export { extractValidationProperties, type ValidationProperty, type ValidationValue,
  type PropertyTarget } from './properties.ts';
export { semanticJson, SEMANTIC_JSON_FORMAT, SEMANTIC_JSON_VERSION, type SemanticJsonOptions } from './json.ts';
