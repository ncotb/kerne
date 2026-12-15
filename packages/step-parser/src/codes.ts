// The parser's diagnostic codes (`step.`): each code's data and the builder of its message, as cad-scene's codes.ts.
// Logic tests a diagnostic's `code` and reads its `data`; the message is for people. Data holds kinds, ids, types,
// names and counts as the file gives them; `error` (a ParseError's text) is for people only, `parse` its code.

import type { Bound } from '@ncotb/step-schemas';
import type { ParseErrorCode } from './model.ts';
import { ENCODING_NAMES, type TextEncoding } from './strings.ts';

/** A value's kind as a problem names it: every list one kind; an enumeration's value or a typed value's type by
 * name. */
export interface ValueKind {
  /** The value's kind as `Value` tags it, except that `reals`, `ints` and `refs` are all `list`. */
  k: 'int' | 'real' | 'str' | 'enum' | 'ref' | 'bin' | 'unset' | 'derived' | 'list' | 'typed';
  /** An enumeration's value (without the dots), or a typed value's type. */
  name?: string;
}

/** A type an attribute's value was expected to be: a type or entity by name, a SELECT, or a reference to an entity. */
export interface Expected {
  /** The name of the type, SELECT or entity expected (a base type such as `REAL`, or an aggregate kind). */
  type: string;
  /** `select` when `type` is a SELECT, `reference` when a reference to an instance of entity `type` was expected. */
  as?: 'select' | 'reference';
}

/** What's wrong with one attribute's value against the schema. */
export type AttributeProblem =
  /** A value where the schema derives the attribute (*). */
  | { kind: 'valueForDerived' }
  /** * where the attribute isn't derived. */
  | { kind: 'derivedNotDerived' }
  /** $ in a mandatory attribute. */
  | { kind: 'unsetMandatory' }
  /** * inside a value. */
  | { kind: 'derivedInside' }
  /** A value of the wrong kind. */
  | { kind: 'expected'; expected: Expected; got: ValueKind }
  /** A type the schema doesn't define. */
  | { kind: 'unknownType'; type: string }
  /** A typed value where a plain one is expected (only SELECT values are typed). */
  | { kind: 'typedPlain'; type: string }
  /** An enumeration value its type doesn't have. */
  | { kind: 'notEnumValue'; value: string; type: string }
  /** A typed value whose type isn't one of the SELECT's. */
  | { kind: 'typedNotInSelect'; type: string; select: string }
  /** A value without a type name in a SELECT. */
  | { kind: 'untypedInSelect'; got: ValueKind; select: string }
  /** A reference to an instance the file doesn't define. */
  | { kind: 'dangling' }
  /** A reference to an instance of the wrong type (`types` empty: a malformed instance). */
  | { kind: 'referenceTo'; types: string[]; expected: Expected }
  /** An aggregate with too few or too many elements. */
  | { kind: 'aggregateSize'; agg: string; n: number; lo?: Bound; hi?: Bound }
  /** $ in an aggregate whose elements aren't optional. */
  | { kind: 'unsetInAggregate'; agg: string };

/** A file's syntax or layout gone wrong, found by the scan. */
export type SyntaxProblem =
  | { kind: 'unterminatedComment' }
  | { kind: 'unterminatedString' }
  | { kind: 'noFinalSemicolon' }
  | { kind: 'noInstanceId' }
  | { kind: 'instanceIdTooLarge' }
  | { kind: 'noEquals'; id: number }
  | { kind: 'noEntityType'; id: number }
  | { kind: 'unexpectedCharacter'; char: string }
  | { kind: 'sectionInSection'; keyword: string }
  | { kind: 'endsecOutside' }
  | { kind: 'keywordOutsideHeader'; keyword: string }
  | { kind: 'noMagic' }
  | { kind: 'sectionNotClosed'; section: string }
  | { kind: 'noEnd' }
  | { kind: 'noDataSection' };

/** A placement or transformation that can't be built as written. */
export type PlacementProblem =
  /** Not a placement (`types` empty: nothing). */
  | { kind: 'notPlacement'; types: string[] }
  | { kind: 'noLocation' }
  | { kind: 'zeroAxis' }
  /** ref_direction parallel to the axis: the default used. */
  | { kind: 'refParallel' }
  | { kind: 'operatorNoOrigin' }
  | { kind: 'operatorDegenerate' }
  /** An item-defined transformation's items in the opposite representations: `kept` as written (Alibre), else
   * swapped. */
  | { kind: 'itemsOpposite'; kept: boolean }
  | { kind: 'itemNotInRepresentation' }
  /** Not a transformation (`types` empty: nothing). */
  | { kind: 'notTransformation'; types: string[] }
  | { kind: 'mappedNoRepresentation' };

/** The product structure as written, where it can't be read as the standard says. */
export type ProductProblem =
  | { kind: 'noProduct' }
  | { kind: 'usageDefinitionsMissing' }
  /** A usage's `attr` a product definition shape, its definition used. */
  | { kind: 'shapeForDefinition'; attr: string }
  /** More than one placement for an occurrence: the first used. */
  | { kind: 'placements' }
  | { kind: 'cdsrNoRelationship' }
  | { kind: 'relationshipNotOccurrence' }
  /** rep_1 and rep_2 swapped (rep_1 the assembly). */
  | { kind: 'relationshipSwapped' }
  | { kind: 'placementFailed' }
  | { kind: 'noTransformationOrMappedItem' }
  | { kind: 'cycle' };

/** The kinds of unit a unit's entity declares, as units.ts names them. */
type DeclaredKind = 'length' | 'plane angle' | 'solid angle' | 'area' | 'volume' | 'other' | string;

/** A unit that can't be read as written. */
export type UnitProblem =
  | { kind: 'unknownSiName'; name?: string }
  | { kind: 'unknownSiPrefix'; prefix?: string }
  /** An area or volume unit named for a length (`read`: as its square or cube), or another unit of the wrong kind. */
  | { kind: 'namedAs'; declared: DeclaredKind; name?: string; read: boolean }
  | { kind: 'noConversionFactor'; name: string }
  /** A conversion based unit of kind `declared` converting from one of kind `from` (`read`: as its square or cube). */
  | { kind: 'convertsFrom'; declared: DeclaredKind; name: string; from: string; read: boolean }
  | { kind: 'derivedElement' }
  /** Not a unit (`types` empty: nothing). */
  | { kind: 'notUnit'; types: string[] }
  /** A context with more than one unit of `unit`'s kind. */
  | { kind: 'twoUnits'; unit: string };

/** A style or colour that can't be read as written. */
export type StyleProblem =
  | { kind: 'styledNoItem' }
  | { kind: 'unsupportedStyle'; types: string[] }
  | { kind: 'colourComponent' }
  /** A component above 1: scaled by the largest. */
  | { kind: 'colourAbove1' }
  | { kind: 'unknownColour'; name: string }
  | { kind: 'unsupportedColour'; types: string[] };

/** A validation property that can't be read as written. */
export type ValidationProblem =
  | { kind: 'pointCoordinates' }
  | { kind: 'measureUnusable' }
  | { kind: 'countNoValue' }
  | { kind: 'noDefinition' };

/** Each code's data (the parser's diagnostics' codes, `step.`). */
export interface StepDiagnosticData {
  /** A reference past the largest instance id (2^32 - 1), read as `$`. */
  'step.referenceBeyond': Record<string, never>;
  /** A 3D geometric context, or a validation point's representation, without a length unit. */
  'step.noLengthUnit': { what: 'context' | 'validationPoint' };
  /** The scan: the file's syntax or layout. */
  'step.syntax': SyntaxProblem;
  /** Two instances with one id. */
  'step.duplicateId': { id: number };
  /** Raw non-ASCII bytes in strings (Part 21 asks for ASCII, with escapes), read in this encoding, guessed or given. */
  'step.textEncoding': { encoding: TextEncoding; guessed: boolean };
  /** An empty parameter, as in EDGE_CURVE('',#1,#2,#3, ): not Part 21, read as $. */
  'step.emptyParameter': Record<string, never>;
  /** A header entity that can't be decoded (`error` for people). */
  'step.headerEntity': { error: string; parse: ParseErrorCode };
  /** A DATA section's parameters that can't be decoded (`error` for people). */
  'step.dataParameters': { error: string; parse: ParseErrorCode };
  /** More than one DATA section (edition 3). */
  'step.dataSections': { count: number };
  /** An instance that can't be decoded (`error` for people), `leftOut` of what's written (step2json). */
  'step.malformedInstance': { error: string; parse: ParseErrorCode; leftOut: boolean };
  /** An ANCHOR, REFERENCE or SIGNATURE section, ignored. */
  'step.sectionIgnored': { section: 'anchor' | 'reference' | 'signature' };
  /** No dictionary for the file's FILE_SCHEMA names (none given: `schemas` empty), bound with `fallback` if any. */
  'step.noDictionary': { schemas: string[]; fallback?: string };
  /** An instance not bound: `unknown` its types no schema defines; none, its types in no one schema. */
  'step.unbound': { types: string[]; unknown: string[] };
  /** An instance bound with the fallback dictionary, `types` not in the file's `schema`. */
  'step.boundWith': { types: string[]; schema: string; with: string };
  /** A complex instance's partials not in alphabetical order. */
  'step.partialsOrder': Record<string, never>;
  /** REPRESENTATION_ITEM() without its name in a complex instance, read as ''. */
  'step.itemNameMissing': Record<string, never>;
  /** A record with `count` attributes where the schema has `expected`: not bound. */
  'step.attributeCount': { type: string; count: number; expected: number };
  /** An attribute's value against the schema: the attribute `owner`.`name`. */
  'step.attribute': { owner: string; name: string; problem: AttributeProblem };
  /** A placement or transformation (extract's placement.ts), by its kind. */
  'step.placement': PlacementProblem;
  /** The product structure (extract's products.ts), by its kind. */
  'step.product': ProductProblem;
  /** A unit (extract's units.ts), by its kind. */
  'step.unit': UnitProblem;
  /** A style or colour (extract's styles.ts), by its kind. */
  'step.style': StyleProblem;
  /** A validation property (extract's properties.ts), by its kind. */
  'step.validation': ValidationProblem;
}

/** A parser diagnostic's code: what logic tests, `stepHasCode` narrowing its `data` to `StepDiagnosticData[code]`. */
export type StepDiagnosticCode = keyof StepDiagnosticData;

/** A value's kind in words. */
export function valueKindWords(v: ValueKind): string {
  switch (v.k) {
    case 'ref': return 'a reference';
    case 'enum': return `.${v.name}.`;
    case 'typed': return `${v.name}(...)`;
    case 'list': return 'a list';
    case 'str': return 'a string';
    case 'unset': return '$';
    case 'derived': return '*';
    case 'bin': return 'a binary';
    case 'int': return 'an integer';
    case 'real': return 'a real';
  }
}

const expectedWords = (e: Expected) => e.as === 'select' ? `SELECT ${e.type}`
  : e.as === 'reference' ? `a reference to ${e.type}` : e.type;
const typesWords = (types: string[], none: string) => types.join('+') || none;

function attributeWords(x: AttributeProblem): string {
  switch (x.kind) {
    case 'valueForDerived': return 'value where the schema derives the attribute (*)';
    case 'derivedNotDerived': return '* but the attribute isn\'t derived';
    case 'unsetMandatory': return '$ in a mandatory attribute';
    case 'derivedInside': return '* inside a value';
    case 'expected': return `expected ${expectedWords(x.expected)}, got ${valueKindWords(x.got)}`;
    case 'unknownType': return `unknown type ${x.type}`;
    case 'typedPlain': return `typed parameter ${x.type}(...) where a plain value is expected (only SELECT values are `
      + 'typed)';
    case 'notEnumValue': return `.${x.value}. is not a ${x.type} value`;
    case 'typedNotInSelect': return `typed parameter ${x.type}(...) is not in SELECT ${x.select}`;
    case 'untypedInSelect': return `${valueKindWords(x.got)} without a type name in SELECT ${x.select}`;
    case 'dangling': return 'dangling reference';
    case 'referenceTo': return `reference to ${typesWords(x.types, 'a malformed instance')}, expected `
      + `${expectedWords(x.expected)}`;
    case 'aggregateSize': return `${x.agg} of ${x.n} elements, expected [${x.lo ?? '?'}:${x.hi ?? '?'}]`;
    case 'unsetInAggregate': return `$ in ${x.agg}`;
  }
}

function syntaxWords(x: SyntaxProblem): string {
  switch (x.kind) {
    case 'unterminatedComment': return 'unterminated comment';
    case 'unterminatedString': return 'unterminated string';
    case 'noFinalSemicolon': return 'missing ; at end of input';
    case 'noInstanceId': return 'expected an instance id after #';
    case 'instanceIdTooLarge': return 'instance id too large';
    case 'noEquals': return `expected = after #${x.id}`;
    case 'noEntityType': return `expected an entity type in #${x.id}`;
    case 'unexpectedCharacter': return `unexpected character '${x.char}'`;
    case 'sectionInSection': return `${x.keyword} inside an unterminated section`;
    case 'endsecOutside': return 'ENDSEC outside a section';
    case 'keywordOutsideHeader': return `unexpected '${x.keyword}' outside the HEADER section`;
    case 'noMagic': return 'missing ISO-10303-21; at start';
    case 'sectionNotClosed': return `${x.section.toUpperCase()} section not closed by ENDSEC`;
    case 'noEnd': return 'missing END-ISO-10303-21;';
    case 'noDataSection': return 'no DATA section';
  }
}

function placementWords(x: PlacementProblem): string {
  switch (x.kind) {
    case 'notPlacement': return `expected a placement, got ${typesWords(x.types, 'nothing')}`;
    case 'noLocation': return 'placement without a valid location';
    case 'zeroAxis': return 'placement axis is a zero vector';
    case 'refParallel': return 'placement ref_direction is parallel to its axis; using the default';
    case 'operatorNoOrigin': return 'transformation operator without a valid local_origin';
    case 'operatorDegenerate': return 'transformation operator with degenerate axes';
    case 'itemsOpposite': return `transformation items are in the opposite representations; ${x.kept
      ? 'kept as written (Alibre)' : 'swapped back'}`;
    case 'itemNotInRepresentation': return 'transformation item not in its representation';
    case 'notTransformation': return `expected a transformation, got ${typesWords(x.types, 'nothing')}`;
    case 'mappedNoRepresentation': return 'mapped item without a mapped representation';
  }
}

function productWords(x: ProductProblem): string {
  switch (x.kind) {
    case 'noProduct': return 'product definition without a product';
    case 'usageDefinitionsMissing': return 'assembly usage whose product definitions are missing';
    case 'shapeForDefinition': return `${x.attr} is a product definition shape, not a product definition; using its `
      + 'definition';
    case 'placements': return 'more than one placement for an occurrence; using the first';
    case 'cdsrNoRelationship': return 'context dependent shape representation without a relationship';
    case 'relationshipNotOccurrence': return 'placement relationship whose representations are not the component\'s '
      + 'and the assembly\'s';
    case 'relationshipSwapped': return 'placement relationship with rep_1 and rep_2 swapped (rep_1 is the assembly)';
    case 'placementFailed': return 'occurrence placement could not be computed';
    case 'noTransformationOrMappedItem': return 'occurrence placed by a relationship without a transformation or a '
      + 'matching mapped item';
    case 'cycle': return 'cycle in the assembly structure';
  }
}

function unitWords(x: UnitProblem): string {
  switch (x.kind) {
    case 'unknownSiName': return `unknown SI unit name .${x.name}.`;
    case 'unknownSiPrefix': return `unknown SI prefix .${x.prefix}.`;
    case 'namedAs': return `${x.declared} unit named .${x.name}.${x.read ? `; read as ${x.declared === 'area'
      ? 'square' : 'cubic'} metres` : ''}`;
    case 'noConversionFactor': return `conversion based unit '${x.name}' without a usable conversion factor`;
    case 'convertsFrom': return x.read ? `${x.declared} unit '${x.name}' converts from a length unit; read as its `
      + `${x.declared === 'area' ? 'square' : 'cube'}`
      : `${x.declared} unit '${x.name}' converts from a ${x.from} unit`;
    case 'derivedElement': return 'derived unit with an unusable element';
    case 'notUnit': return `expected a unit, got ${typesWords(x.types, 'nothing')}`;
    case 'twoUnits': return `context has more than one ${x.unit} unit`;
  }
}

function styleWords(x: StyleProblem): string {
  switch (x.kind) {
    case 'styledNoItem': return 'styled item without an item';
    case 'unsupportedStyle': return `unsupported presentation style ${x.types.join('+')}`;
    case 'colourComponent': return 'colour with a missing or negative component';
    case 'colourAbove1': return 'colour component above 1; scaled by the largest component';
    case 'unknownColour': return `unknown pre-defined colour '${x.name}'`;
    case 'unsupportedColour': return `unsupported colour ${x.types.join('+')}`;
  }
}

function validationWords(x: ValidationProblem): string {
  switch (x.kind) {
    case 'pointCoordinates': return 'validation point without three coordinates';
    case 'measureUnusable': return 'validation measure without a usable value and unit';
    case 'countNoValue': return 'validation count without a value';
    case 'noDefinition': return 'validation property without a definition';
  }
}

/** Each code's message from its data, the one wording every producer gives. */
export const STEP_DIAGNOSTIC_MESSAGES: { readonly [C in StepDiagnosticCode]: (data: StepDiagnosticData[C]) => string }
  = {
    'step.referenceBeyond': () => 'reference beyond the largest instance id (2^32 - 1) read as $',
    'step.noLengthUnit': ({ what }) => (what === 'context' ? '3D geometric context without a length unit'
      : 'validation point in a representation without a length unit'),
    'step.syntax': syntaxWords,
    'step.duplicateId': ({ id }) => `duplicate instance id #${id}`,
    'step.textEncoding': ({ encoding, guessed }) => `text not in ASCII (as Part 21 asks) read as ${ENCODING_NAMES[
      encoding]}${guessed ? ', guessed: another encoding can be chosen' : ''}`,
    'step.emptyParameter': () => 'empty parameter read as $',
    'step.headerEntity': ({ error }) => `header entity: ${error}`,
    'step.dataParameters': ({ error }) => `DATA section parameters: ${error}`,
    'step.dataSections': ({ count }) => `${count} DATA sections (edition 3)`,
    'step.malformedInstance': ({ error, leftOut }) => `malformed instance${leftOut ? ', left out' : ''}: ${error}`,
    'step.sectionIgnored': ({ section }) => `${section.toUpperCase()} section ignored`,
    'step.noDictionary': ({ schemas, fallback }) => `no dictionary for FILE_SCHEMA (${schemas.map((n) => `'${n}'`)
      .join(', ') || 'none'})${fallback ? `; binding with ${fallback}` : ''}`,
    'step.unbound': ({ types, unknown }) => unknown.length ? `unknown entity ${unknown.join(', ')}`
      : `entities ${types.join(', ')} are not all in one schema`,
    'step.boundWith': ({ types, schema, with: w }) => `${types.join(', ')} not in ${schema}; bound with ${w}`,
    'step.partialsOrder': () => 'partials not in alphabetical order',
    'step.itemNameMissing': () => 'REPRESENTATION_ITEM() without its name (read as \'\')',
    'step.attributeCount': ({ type, count, expected }) => `${type}: ${count} attributes, schema has ${expected}`,
    'step.attribute': ({ owner, name, problem }) => `${owner}.${name}: ${attributeWords(problem)}`,
    'step.placement': placementWords,
    'step.product': productWords,
    'step.unit': unitWords,
    'step.style': styleWords,
    'step.validation': validationWords,
  };
