/**
 * Keep a course's stored outline snapshot in step with its persisted pages.
 *
 * The snapshot is the plan a course was generated from. The page tools that
 * grow or replace pages (`generate_scene`, `edit_deck` insert,
 * `duplicate_scene`) write the page; the snapshot used to stay the plan; so on
 * a course the agent had extended it still described the original pages and
 * `read_stage` reported a handful of outline entries against a much larger
 * deck. This module rebuilds the snapshot from the pages of a FINISHED course
 * with the pairing rule the readout uses (`course-outline-union.ts`), so:
 *
 *  - a page keeps the entry that was written for it (its brief and config),
 *    with order, title and type taken from the page;
 *  - a page whose writer holds a newer brief (`generate_scene`) takes that
 *    brief in place of the stale one;
 *  - an entry paired with a page it no longer describes, but that still
 *    describes another page exactly, goes to that page;
 *  - a page with no entry gets a minimal one named after it;
 *  - an entry no page describes any more (a planned page replaced in place)
 *    is dropped.
 *
 * A course still being generated keeps its plan untouched: the entries without
 * a page are the pages still to come.
 */
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { SceneOutline } from '@/lib/types/generation';
import type { Scene } from '@/lib/types/stage';

import { matchOutlineEntries } from './course-outline-union';

/** The newest brief a page's writer holds, by scene id. */
export type OutlineBriefs = ReadonlyMap<string, SceneOutline>;

export interface OutlineSync {
  /** The synced snapshot; the input object itself when nothing would change. */
  outline: AppDocumentOutline;
  /** False when the snapshot already described every page. */
  changed: boolean;
  /** Pages that had no entry and got one. */
  added: number;
  /** Entries whose order, title or type now follow their page. */
  updated: number;
  /** Entries no page describes any more. */
  dropped: number;
}

/** How the snapshot stands against the pages of a course. */
export type OutlineDrift =
  /** Every page has the entry written for it. */
  | 'none'
  /** A finished course whose snapshot no longer describes its pages. */
  | 'stale'
  /** The course is still being generated: the snapshot is its plan. */
  | 'planned';

const OUTLINE_TYPES = new Set<string>(['slide', 'quiz', 'interactive', 'pbl']);

function pageType(type: string): SceneOutline['type'] {
  return OUTLINE_TYPES.has(type) ? (type as SceneOutline['type']) : 'slide';
}

function plannedOf(outline: AppDocumentOutline): SceneOutline[] {
  return Array.isArray(outline.outlines) ? outline.outlines : [];
}

function describes(entry: SceneOutline | undefined, page: Scene): boolean {
  return entry !== undefined && entry.title === page.title && entry.type === pageType(page.type);
}

/**
 * Whether a course's pages drive its snapshot. A finished course (or one that
 * never tracked progress) is described by its pages; one still being generated
 * (`generationComplete: false`) is described by its plan.
 */
export function outlineFollowsPages(outline: AppDocumentOutline | undefined): boolean {
  return outline !== undefined && outline.generationComplete !== false;
}

function sameEntry(a: SceneOutline, b: SceneOutline): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * An entry's id claims every page that carries it as `outlineId` (the pairing
 * rule tries the id before the order). An entry therefore keeps its id only
 * while no EARLIER page would claim it: a later page finds the id taken and
 * falls back to its order, an earlier page would pair with the wrong entry.
 * Otherwise the entry takes an id no page claims.
 */
function freeId(
  candidate: string,
  page: Scene,
  pages: readonly Scene[],
  used: Set<string>,
): string {
  const claimedEarlier = pages.some(
    (other) => other.order < page.order && other.outlineId === candidate,
  );
  if (!claimedEarlier && !used.has(candidate)) return candidate;
  const claimed = new Set(
    pages.map((other) => other.outlineId).filter((id): id is string => typeof id === 'string'),
  );
  const free = [page.id, `${page.id}-outline`, `${page.id}-outline-2`, `${page.id}-outline-3`].find(
    (id) => !used.has(id) && !claimed.has(id),
  );
  if (!free) throw new Error(`no free outline id for page ${page.id}`);
  return free;
}

/**
 * Rebuild the snapshot so it lists exactly the pages of a finished course (see
 * the module doc). Returns `undefined` for a course without a snapshot or one
 * still being generated, which this never rewrites.
 */
export function syncOutlineToPages(
  scenes: readonly Scene[],
  outline: AppDocumentOutline | undefined,
  briefs?: OutlineBriefs,
): OutlineSync | undefined {
  if (!outline || outline.generationComplete === false) return undefined;
  const pages = [...scenes].sort((a, b) => a.order - b.order);
  const planned = plannedOf(outline);
  const matches = matchOutlineEntries(pages, planned);

  // An entry paired with a page it no longer describes may still describe
  // another page exactly (a page split or shifted keeps its title): hand it
  // to that page instead of writing the page a nameless entry.
  const handed = new Map<string, SceneOutline>();
  const taken = new Set<number>();
  for (const page of pages) {
    const index = matches.get(page.id);
    if (index === undefined || describes(planned[index], page)) continue;
    const home = pages.find(
      (other) =>
        !matches.has(other.id) && !handed.has(other.id) && describes(planned[index], other),
    );
    if (home) {
      handed.set(home.id, planned[index]);
      taken.add(index);
    }
  }

  const used = new Set<string>();
  let added = 0;
  let updated = 0;
  const outlines = pages.map((page) => {
    const index = matches.get(page.id);
    const entry = index === undefined || taken.has(index) ? handed.get(page.id) : planned[index];
    const brief = briefs?.get(page.id);
    const type = pageType(page.type);
    let next: SceneOutline;
    if (brief) {
      next = { ...brief, id: entry?.id ?? brief.id, order: page.order, title: page.title, type };
    } else if (entry) {
      next = { ...entry, order: page.order, title: page.title, type };
      // Config written for the entry's old type does not describe the page.
      if (entry.type !== type) {
        delete next.quizConfig;
        delete next.interactiveConfig;
        delete next.pblConfig;
        delete next.widgetType;
        delete next.widgetOutline;
      }
    } else {
      next = {
        id: page.outlineId ?? page.id,
        order: page.order,
        title: page.title,
        type,
        description: page.title,
        keyPoints: [],
      };
    }
    // A page the snapshot had no entry for is an addition whatever named it.
    if (!entry) added += 1;
    next.id = freeId(next.id, page, pages, used);
    used.add(next.id);
    if (entry && !sameEntry(entry, next)) updated += 1;
    return next;
  });
  const dropped = planned.length - matches.size + taken.size - handed.size;
  const changed = added + updated + dropped > 0;
  return {
    outline: changed ? { ...outline, outlines, updatedAt: Date.now() } : outline,
    changed,
    added,
    updated,
    dropped,
  };
}

/**
 * Whether the snapshot lists every page of the course as it stands: the same
 * count, every page paired with an entry, and no paired entry still carrying
 * another title or type.
 */
export function outlineDrift(
  scenes: readonly Scene[],
  outline: AppDocumentOutline | undefined,
): OutlineDrift {
  if (!outline || outline.generationComplete === false) return 'planned';
  const pages = [...scenes].sort((a, b) => a.order - b.order);
  const planned = plannedOf(outline);
  if (planned.length !== pages.length) return 'stale';
  const matches = matchOutlineEntries(pages, planned);
  if (matches.size !== pages.length) return 'stale';
  const inStep = pages.every((page) => describes(planned[matches.get(page.id)!], page));
  return inStep ? 'none' : 'stale';
}
