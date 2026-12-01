/**
 * `syncOutlineToPages` rebuilds a finished course's stored outline snapshot
 * from its pages, so the page tools cannot leave the snapshot describing a
 * plan the course outgrew. Every rule the rebuild follows is pinned here as
 * input → output, including the id rule that keeps the app's own pairing
 * (id before order) pointing each page at its entry.
 */
import { describe, expect, it } from 'vitest';

import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import { matchOutlineEntries } from '@/lib/server/agent-runtime/course-outline-union';
import {
  outlineDrift,
  outlineFollowsPages,
  syncOutlineToPages,
} from '@/lib/server/agent-runtime/course-outline-sync';
import type { SceneOutline } from '@/lib/types/generation';
import type { Scene } from '@/lib/types/stage';

function page(id: string, order: number, title = id, extra: Partial<Scene> = {}): Scene {
  return {
    id,
    stageId: 'stage-test',
    order,
    title,
    type: 'slide',
    actions: [],
    ...extra,
  } as unknown as Scene;
}

function entry(
  id: string,
  order: number,
  title = id,
  extra: Partial<SceneOutline> = {},
): SceneOutline {
  return {
    id,
    order,
    title,
    type: 'slide',
    description: `brief-of-${title}`,
    keyPoints: [],
    ...extra,
  };
}

function snapshot(
  outlines: SceneOutline[],
  extra: Partial<AppDocumentOutline> = {},
): AppDocumentOutline {
  return {
    outlines,
    producer: 'server-job',
    generationComplete: true,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

const rows = (sync: { outline: AppDocumentOutline }) =>
  sync.outline.outlines.map(({ id, order, title, type, description }) => ({
    id,
    order,
    title,
    type,
    description,
  }));

const entryOf = (pages: Scene[], sync: { outline: AppDocumentOutline }, pageId: string) =>
  sync.outline.outlines[matchOutlineEntries(pages, sync.outline.outlines).get(pageId)!];

describe('syncOutlineToPages', () => {
  it('leaves a course without a snapshot, or one still being generated, alone', () => {
    expect(outlineFollowsPages(undefined)).toBe(false);
    expect(syncOutlineToPages([page('a', 1)], undefined)).toBeUndefined();

    const generating = snapshot([entry('p1', 1, 'A'), entry('p2', 2, 'B')], {
      generationComplete: false,
    });
    expect(outlineFollowsPages(generating)).toBe(false);
    expect(syncOutlineToPages([page('a', 1, 'A')], generating)).toBeUndefined();
    // The entry without a page is the page still to come.
    expect(generating.outlines.map((item) => item.id)).toEqual(['p1', 'p2']);
  });

  it('treats a finished course that never tracked progress as finished', () => {
    const legacy = snapshot([entry('p1', 1)]);
    delete legacy.generationComplete;
    expect(outlineFollowsPages(legacy)).toBe(true);
    expect(syncOutlineToPages([page('a', 1)], legacy)?.changed).toBe(true);
  });

  it('lists every page of a finished course: adds what is missing, drops what no page describes', () => {
    const pages = [page('a', 1, 'A', { outlineId: 'p1' }), page('c', 3, 'C', { outlineId: 'p3' })];
    const stored = snapshot([entry('p1', 1, 'A'), entry('ghost', 2, 'Replaced in place')]);
    const before = structuredClone(stored);

    const sync = syncOutlineToPages(pages, stored)!;

    expect(sync.changed).toBe(true);
    expect([sync.added, sync.updated, sync.dropped]).toEqual([1, 0, 1]);
    expect(rows(sync)).toEqual([
      { id: 'p1', order: 1, title: 'A', type: 'slide', description: 'brief-of-A' },
      { id: 'p3', order: 3, title: 'C', type: 'slide', description: 'C' },
    ]);
    expect(sync.outline.updatedAt).toBeGreaterThan(1);
    expect(sync.outline).toMatchObject({
      producer: 'server-job',
      generationComplete: true,
      createdAt: 1,
    });
    // The stored snapshot is never mutated: the caller saves the result.
    expect(stored).toEqual(before);
  });

  it('lets a page keep the entry written for it, with order and title following the page', () => {
    const pages = [page('a', 2, 'New title', { type: 'interactive', outlineId: 'p1' })];
    const stored = snapshot([
      entry('p1', 1, 'Old title', { type: 'interactive', widgetType: 'simulation' }),
    ]);

    const sync = syncOutlineToPages(pages, stored)!;

    expect([sync.added, sync.updated, sync.dropped]).toEqual([0, 1, 0]);
    expect(sync.outline.outlines[0]).toMatchObject({
      id: 'p1',
      order: 2,
      title: 'New title',
      type: 'interactive',
      description: 'brief-of-Old title',
      widgetType: 'simulation',
    });
  });

  it('drops config written for the entry type when the page is of another type', () => {
    const stored = snapshot([
      entry('p1', 1, 'Check', {
        type: 'quiz',
        quizConfig: { questionCount: 3, difficulty: 'easy', questionTypes: ['single'] },
      }),
    ]);

    const sync = syncOutlineToPages([page('a', 1, 'Check', { outlineId: 'p1' })], stored)!;

    expect(sync.outline.outlines[0]).toMatchObject({
      type: 'slide',
      description: 'brief-of-Check',
    });
    expect(sync.outline.outlines[0]).not.toHaveProperty('quizConfig');
  });

  it("takes the writer's newest brief in place of a stale one, keeping the entry id", () => {
    const pages = [page('s7', 7, 'Sequences', { outlineId: 'p7' })];
    const stored = snapshot([entry('p7', 7, 'Statistics basics')]);
    const brief = entry('p7', 7, 'Sequences', {
      description: 'Sigma notation and arithmetic sequences',
      keyPoints: ['sigma'],
    });

    const sync = syncOutlineToPages(pages, stored, new Map([['s7', brief]]))!;

    expect(sync.outline.outlines[0]).toEqual(brief);
    expect([sync.added, sync.updated, sync.dropped]).toEqual([0, 1, 0]);
  });

  it('adds an entry from the brief when the page has none', () => {
    const pages = [page('s2', 2, 'Interactive', { type: 'interactive', outlineId: 'p2' })];
    const brief = entry('p2', 2, 'Interactive', {
      type: 'interactive',
      widgetType: 'simulation',
      widgetOutline: { concept: 'parabola' },
    });

    const sync = syncOutlineToPages(pages, snapshot([]), new Map([['s2', brief]]))!;

    expect(sync.outline.outlines).toEqual([brief]);
    expect(sync.added).toBe(1);
  });

  it('returns the same snapshot untouched when it already lists every page', () => {
    const stored = snapshot([entry('p1', 1, 'A'), entry('p2', 2, 'B')]);
    const pages = [page('a', 1, 'A', { outlineId: 'p1' }), page('b', 2, 'B', { outlineId: 'p2' })];

    const sync = syncOutlineToPages(pages, stored)!;

    expect(sync.changed).toBe(false);
    expect(sync.outline).toBe(stored);
    expect([sync.added, sync.updated, sync.dropped]).toEqual([0, 0, 0]);
    expect(outlineDrift(pages, stored)).toBe('none');
  });

  it('keeps entry ids unique and every page paired with its own entry when pages share an outlineId', () => {
    const pages = [
      page('a', 3, 'Third', { outlineId: 'p63' }),
      page('b', 8, 'Eighth', { outlineId: 'p63' }),
    ];

    const sync = syncOutlineToPages(pages, snapshot([]))!;

    expect(new Set(sync.outline.outlines.map((item) => item.id)).size).toBe(2);
    expect(entryOf(pages, sync, 'a').order).toBe(3);
    expect(entryOf(pages, sync, 'b').order).toBe(8);
  });

  it('hands an entry to the page it still describes when the pairing rule gave it to another', () => {
    // Page 23 replaced a planned interactive page in place; the entry for that
    // page (scene_16) is what page 23's outlineId still names, while page 24
    // is now the interactive page and has no entry of its own.
    const pages = [
      page('s23', 23, 'Two directions', { outlineId: 'scene_16' }),
      page('s24', 24, '抛体分解实验', { type: 'interactive', outlineId: 'scene_17' }),
    ];
    const stored = snapshot([
      entry('scene_16', 24, '抛体分解实验', {
        type: 'interactive',
        description: 'Predict, then adjust the launch',
        widgetType: 'simulation',
      }),
    ]);

    const sync = syncOutlineToPages(pages, stored)!;

    expect(entryOf(pages, sync, 's24')).toMatchObject({
      title: '抛体分解实验',
      type: 'interactive',
      description: 'Predict, then adjust the launch',
      widgetType: 'simulation',
      order: 24,
    });
    expect(entryOf(pages, sync, 's23')).toMatchObject({
      title: 'Two directions',
      type: 'slide',
      description: 'Two directions',
      order: 23,
    });
    expect(new Set(sync.outline.outlines.map((item) => item.id)).size).toBe(2);
    expect([sync.added, sync.updated, sync.dropped]).toEqual([1, 1, 0]);
    expect(outlineDrift(pages, sync.outline)).toBe('none');
  });

  it('renames an entry whose id an earlier page carries, so that page pairs with its own entry', () => {
    // Both pages carry the same outlineId, and the snapshot holds one entry
    // under that id for the LATER page. The pairing rule gives it to the
    // earlier page by id, so once the earlier page has its own entry the later
    // page's entry has to take an id neither page carries.
    const pages = [
      page('a', 3, 'Third', { outlineId: 'shared' }),
      page('b', 8, 'Eighth', { outlineId: 'shared' }),
    ];
    const stored = snapshot([entry('shared', 8, 'Eighth')]);

    const sync = syncOutlineToPages(pages, stored)!;

    const ids = sync.outline.outlines.map((item) => item.id);
    expect(new Set(ids).size).toBe(2);
    expect(entryOf(pages, sync, 'a').title).toBe('Third');
    expect(entryOf(pages, sync, 'b')).toMatchObject({
      title: 'Eighth',
      description: 'brief-of-Eighth',
    });
  });

  it('falls back to slide for a page of an unknown type', () => {
    const sync = syncOutlineToPages(
      [page('a', 1, 'A', { type: 'hologram' as unknown as Scene['type'] })],
      snapshot([]),
    )!;
    expect(sync.outline.outlines[0]?.type).toBe('slide');
  });
});

describe('outlineDrift', () => {
  it('is planned while the course is being generated, or has no snapshot', () => {
    expect(outlineDrift([page('a', 1)], undefined)).toBe('planned');
    const generating = snapshot([entry('p1', 1)], { generationComplete: false });
    expect(outlineDrift([], generating)).toBe('planned');
  });

  it('is stale when the entry count, a page or a title no longer matches', () => {
    const two = snapshot([entry('p1', 1), entry('p2', 2)]);
    expect(outlineDrift([page('a', 1, 'A', { outlineId: 'p1' })], two)).toBe('stale');
    expect(outlineDrift([page('b', 2, 'B', { outlineId: 'p2' })], snapshot([entry('p1', 1)]))).toBe(
      'stale',
    );
    expect(
      outlineDrift([page('a', 1, 'Renamed', { outlineId: 'p1' })], snapshot([entry('p1', 1, 'A')])),
    ).toBe('stale');
  });
});
