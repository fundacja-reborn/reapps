/**
 * AST for the search query language used in reborn-task and reborn-notes search boxes.
 *
 * Supported operators (Tier 1 + 1.5 + 2):
 *   tag:work             - match by tag name
 *   folder:projects/active (notes only) / list:Inbox (task only)
 *   created:>2026-01-01  / created:<7d / created:2026-01-01..2026-02-01
 *   modified:<14d
 *   due:<7d              (task only; looks ahead: due today or in the next 7 days)
 *   has:link             (forces content-search path)
 *   is:starred | pinned | completed | overdue
 *   no:folder | tag      (notes only) - entity has no folder / no tags
 *   -OPERATOR            negation prefix on operators (-tag:archived, -is:completed)
 *   "quoted value"       allows whitespace and colons in operator values
 *
 * Boolean operators (Tier 2):
 *   foo bar              - implicit AND between consecutive primaries
 *   foo OR bar           - explicit OR (uppercase only - lowercase `or` is plain text)
 *   (foo bar) OR baz     - grouping; precedence is AND > OR
 *   -(tag:work OR is:starred) - negate a group
 *
 * Freetext (Tier 1.5):
 *   foo                  - substring match against title (and body when populated)
 *   "foo bar"            - phrase: single substring including the whitespace
 *   -mouse               - exclude: leaf-text with negated:true
 *   -"foo bar"           - exclude phrase
 *
 * Graceful degradation (Tier 2):
 *   Unmatched parens or dangling `OR` fall back to a flat parse where the
 *   offending characters become plain freetext - the user never sees a
 *   hard error mid-typing.
 */

export type DateField = 'created' | 'modified' | 'due';

export type DateRef =
  | { kind: 'date'; year: number; month: number; day: number }
  | { kind: 'days-ago'; n: number }
  | { kind: 'days-ahead'; n: number }
  | { kind: 'today' }
  | { kind: 'yesterday' };

/**
 * Normalized date predicate.
 *
 * Relative ranges count whole calendar days and are resolved at parse time, so
 * the evaluator only deals with these primitives and the asymmetry between
 * `<7d` (recent) and `<2026-01-01` (older) is gone by then - see
 * `date-parser.ts`:
 *
 *   created:<7d  -> since (7 days ago)          today and the 7 days before it
 *   created:>7d  -> before (7 days ago)         everything earlier
 *   due:<7d      -> between today, 7 days ahead today and the 7 days after it
 *   due:>7d      -> after (7 days ahead)        everything later
 *
 * `<Nd` and `>Nd` are complements on the side of "now" the field looks at, so
 * no day falls between them.
 */
export type DateExpression =
  | { op: 'before'; date: DateRef } // entity.date < start of that day
  | { op: 'after'; date: DateRef } // entity.date > end of that day
  | { op: 'since'; date: DateRef } // entity.date >= start of that day
  | { op: 'on'; date: DateRef } // entity.date falls on the same calendar day
  | { op: 'between'; from: DateRef; to: DateRef }; // entity.date >= from-start-of-day && entity.date <= to-end-of-day

export type IsFlag = 'starred' | 'pinned' | 'completed' | 'overdue';

export type HasFlag = 'link';

/**
 * Fields the `no:` operator can assert are empty (GitHub-style `no:label`).
 * `folder` → entity belongs to no folder; `tag` → entity has no tags. Both are
 * re/notes concepts; the operator parses everywhere but only matches where the
 * field exists (a task always has `folderId === null`, so `no:folder` there is
 * a no-op filter - same harmless cross-app leakage as `folder:`/`list:`).
 */
export type NoFlag = 'folder' | 'tag';

export type Filter =
  | { kind: 'tag'; value: string; negated: boolean }
  | { kind: 'folder'; value: string; negated: boolean }
  | { kind: 'list'; value: string; negated: boolean }
  | { kind: 'date'; field: DateField; expr: DateExpression; negated: boolean }
  | { kind: 'has'; value: HasFlag; negated: boolean }
  | { kind: 'is'; value: IsFlag; negated: boolean }
  | { kind: 'no'; value: NoFlag; negated: boolean };

/**
 * Tree-shaped AST node. AND / OR are n-ary so a flat sequence like
 * `cat dog mouse` becomes a single `And([…])` instead of nesting binary ANDs.
 *
 * Leaf-level `negated` is preserved on `Filter` (Tier 1.5 syntax `-tag:archived`)
 * and on `leaf-text` (`-mouse`). `Not(child)` is reserved for explicit group
 * negation (`-(group)`), which has no leaf-level equivalent.
 *
 * TRUE / FALSE sentinels used by the lite-AST builder are encoded as
 * `{ kind: 'and', children: [] }` (TRUE - `every` over empty is true) and
 * `{ kind: 'or', children: [] }` (FALSE - `some` over empty is false). This
 * keeps the type closed without adding sentinel kinds.
 */
export type Node =
  | { kind: 'and'; children: Node[] }
  | { kind: 'or'; children: Node[] }
  | { kind: 'not'; child: Node }
  | { kind: 'leaf-filter'; filter: Filter }
  | { kind: 'leaf-text'; value: string; negated: boolean };

export interface QueryAST {
  /** `null` represents an empty query (matches everything). */
  root: Node | null;
}

/**
 * Returns true if any leaf in the AST requires decrypting entity body -
 * currently only `has:link`. Used by the search wrapper to decide between
 * the title-instant path and the content-async path.
 */
export function requiresContent(ast: QueryAST): boolean {
  return ast.root !== null && nodeRequiresContent(ast.root);
}

function nodeRequiresContent(node: Node): boolean {
  switch (node.kind) {
    case 'and':
    case 'or':
      return node.children.some(nodeRequiresContent);
    case 'not':
      return nodeRequiresContent(node.child);
    case 'leaf-filter':
      return node.filter.kind === 'has';
    case 'leaf-text':
      return false;
  }
}

/** True when the AST has no root - i.e. the query is empty. */
export function isEmpty(ast: QueryAST): boolean {
  return ast.root === null;
}
