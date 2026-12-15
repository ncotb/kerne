// The JSON schema dictionary format produced by the generator (gen/) and read by the parser's schema binding.
// Entity and type names are uppercase, as in Part 21 files. Attribute names are lowercase, as in the EXPRESS source.

/** EXPRESS simple types. Any other string in a TypeRef names a defined type, select, enumeration or entity. */
export const SIMPLE_TYPES = ['INTEGER', 'REAL', 'NUMBER', 'LOGICAL', 'BOOLEAN', 'STRING', 'BINARY'] as const;
/** One of `SIMPLE_TYPES`. */
export type SimpleType = (typeof SIMPLE_TYPES)[number];

/** An aggregate bound: a literal integer, null for `?`, or the EXPRESS expression text when it isn't a literal. */
export type Bound = number | string | null;

/** An EXPRESS aggregate type: ARRAY, LIST, SET or BAG of an element type. */
export interface AggregateType {
  /** The aggregate kind. */
  agg: 'ARRAY' | 'LIST' | 'SET' | 'BAG';
  /** The lower bound; 0 when the source gives no bounds. */
  lo: Bound;
  /** The upper bound; null when the source gives no bounds or `?`. */
  hi: Bound;
  /** The element type. */
  of: TypeRef;
  /** Declared UNIQUE: no two elements may be the same instance. */
  unique?: true;
  /** ARRAY OF OPTIONAL: elements may be `$`. */
  optional?: true;
}

/** A type reference: a `SimpleType`, the uppercase name of a named type or entity, or an aggregate. */
export type TypeRef = string | AggregateType;

/** An entity's own explicit attribute. */
export interface Attribute {
  /** The attribute's name, lowercase. */
  name: string;
  /** Its declared type. */
  type: TypeRef;
  /** Declared OPTIONAL: an instance may hold `$`. */
  optional?: true;
}

/** An inherited explicit attribute redeclared in a subtype, either with a narrower type or as derived. */
export interface Redeclaration {
  /** The entity that declares the attribute. */
  from: string;
  /** The redeclared attribute's name in `from`, lowercase. */
  name: string;
  /** The narrower type it's redeclared with. */
  type: TypeRef;
  /** The name the subtype gives it with RENAMED; absent when it keeps its name. */
  renamed?: string;
  /** Explicit redeclarations only: whether the attribute stays OPTIONAL. A redeclaration can make it mandatory. */
  optional?: true;
}

/** An INVERSE attribute: the instances of `entity` whose `attr` refers to this one. Not written in Part 21. */
export interface InverseAttribute {
  /** The inverse attribute's name, lowercase (its RENAMED name for a redeclared one). */
  name: string;
  /** Absent for a single-valued inverse. */
  agg?: 'SET' | 'BAG';
  /** The aggregate's lower bound; absent without an aggregate or without bounds. */
  lo?: Bound;
  /** The aggregate's upper bound; absent without an aggregate or without bounds. */
  hi?: Bound;
  /** The referring entity, uppercase. */
  entity: string;
  /** The attribute of `entity` that refers to this entity, lowercase. */
  attr: string;
}

/** A SUPERTYPE OF constraint expression. */
export type SupertypeExpr = string | { op: 'ONEOF' | 'AND' | 'ANDOR'; args: SupertypeExpr[] };

/** One entity of a schema dictionary, keyed by its uppercase name in `SchemaDictionary.entities`. */
export interface EntityDef {
  /** Declared ABSTRACT: it is instantiated only through its subtypes. */
  abstract?: true;
  /** SUBTYPE OF, in declaration order. Determines the order of inherited attributes. */
  supertypes: string[];
  /** The SUPERTYPE OF constraint on its subtypes; absent when it declares none. */
  supertypeOf?: SupertypeExpr;
  /** Own explicit attributes, in declaration order. Excludes redeclarations of inherited attributes. */
  attrs: Attribute[];
  /** Inherited explicit attributes redeclared with a narrower type. They stay explicit in Part 21. */
  redeclared?: Redeclaration[];
  /** Inherited explicit attributes redeclared as DERIVE. Part 21 writes them as `*` in instances of this entity. */
  derivedRedeclared?: Redeclaration[];
  /** Names of the entity's own derived attributes. */
  derived?: string[];
  /** Its own INVERSE attributes, in declaration order. */
  inverse?: InverseAttribute[];
}

/**
 * A named type: a defined type over another type, a SELECT of named types and entities, or an enumeration. A select or
 * enumeration may be EXTENSIBLE, and may extend another (`basedOn`, the uppercase name of the one it's BASED_ON).
 */
export type TypeDef =
  | { kind: 'defined'; type: TypeRef }
  | { kind: 'select'; items: string[]; extensible?: true; genericEntity?: true; basedOn?: string }
  | { kind: 'enum'; values: string[]; extensible?: true; basedOn?: string };

/** One schema's dictionary: its entities and named types, as dict/'s JSON files hold them. */
export interface SchemaDictionary {
  /** Dictionary format version. */
  format: 1;
  /** The EXPRESS schema name, uppercase. */
  schema: string;
  /** The EXPRESS file it was generated from (`stepcode/data/...`), its SHA-256, and the edition's title. */
  source: { file: string; sha256: string; title?: string };
  /** The entities, by uppercase name. */
  entities: Record<string, EntityDef>;
  /** The defined types, selects and enumerations, by uppercase name. */
  types: Record<string, TypeDef>;
}
