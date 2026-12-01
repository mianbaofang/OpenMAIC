/**
 * The page tools keep a course's stored outline in step with its pages, so a
 * course the agent grows or rewrites never keeps a snapshot that describes only
 * its original plan (which `read_stage` then reports against a larger deck).
 */
import { describe, expect, it, vi } from 'vitest';
import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { CourseDocument, CourseStore } from '@/lib/server/agent-runtime/course-tools';
import { buildDslCourseToolset } from '@/lib/server/agent-runtime/course-tools';
import { buildGenerationTools } from '@/lib/server/agent-runtime/generation-tools';
import type { SceneOutline } from '@/lib/types/generation';
import type { Scene } from '@/lib/types/stage';

function slide(id: string, order: number, title = id): Scene {
  return {
    id,
    stageId: 'stage-test',
    order,
    title,
    type: 'slide',
    content: {
      type: 'slide',
      canvas: {
        id: `canvas-${id}`,
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme: {
          backgroundColor: '#fff',
          themeColors: ['#2463eb'],
          fontColor: '#111',
          fontName: 'Inter',
        },
        elements: [],
      },
    },
    actions: [],
  } as Scene;
}

function entry(id: string, order: number, title = id): SceneOutline {
  return { id, order, title, type: 'slide', description: `${title} brief`, keyPoints: [] };
}

/** A course whose snapshot already lists every page. */
function document(scenes: Scene[], extra: Partial<AppDocumentOutline> = {}): CourseDocument {
  return {
    stage: { id: 'stage-test', name: 'Test', createdAt: 1, updatedAt: 1 },
    scenes,
    outline: {
      outlines: scenes.map((scene) => entry(scene.outlineId ?? scene.id, scene.order, scene.title)),
      generationComplete: true,
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    },
  } as CourseDocument;
}

/** A course the agent minted with create_stage: no pages, an empty snapshot. */
function minted(): CourseDocument {
  return document([], { outlines: [] });
}

function state(initial: CourseDocument) {
  let doc = structuredClone(initial);
  const store = {
    loadDocument: vi.fn(async () => structuredClone(doc)),
    putScene: vi.fn(async (_stageId: string, scene: Scene) => {
      const index = doc.scenes.findIndex((item) => item.id === scene.id);
      doc.scenes =
        index < 0
          ? [...doc.scenes, scene]
          : doc.scenes.map((item) => (item.id === scene.id ? scene : item));
    }),
    saveDocument: vi.fn(async (next: CourseDocument) => {
      doc = structuredClone(next);
    }),
  } as unknown as CourseStore;
  return { store, get: () => doc };
}

function find(tools: AgentTool<never, never>[], name: string) {
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new Error(`missing ${name}`);
  return tool;
}

function deps(store: CourseStore, extra: Record<string, unknown> = {}) {
  return {
    store,
    stageAccess: async () => ({ kind: 'owned' as const }),
    sessionId: 'session-a',
    onCheckpoint: vi.fn(),
    synthesizeTts: vi.fn(async () => ({
      available: true,
      changed: false,
      generated: 0,
      skipped: 0,
      failed: [],
    })),
    generateActions: vi.fn(async () => []),
    aiCall: vi.fn(async () =>
      JSON.stringify([{ id: 'q1', type: 'short_answer', question: 'Try it?' }]),
    ),
    ...extra,
  };
}

const outlinesOf = (doc: CourseDocument | null) =>
  (doc?.outline as AppDocumentOutline | undefined)?.outlines ?? [];

const rows = (doc: CourseDocument | null) =>
  outlinesOf(doc).map(({ id, order, title }) => [id, order, title]);

const textOf = (response: { content: Array<{ type: string; text?: string }> }) =>
  response.content[0]?.type === 'text' ? (response.content[0].text ?? '') : '';

const generatePage = (current: ReturnType<typeof state>, params: Record<string, unknown>) =>
  find(buildGenerationTools(deps(current.store)), 'generate_scene').execute('call', {
    stageId: 'stage-test',
    type: 'quiz',
    ...params,
  } as never);

const editDeck = (current: ReturnType<typeof state>, params: Record<string, unknown>) =>
  find(buildDslCourseToolset(deps(current.store)), 'edit_deck').execute('call', {
    stageId: 'stage-test',
    ...params,
  } as never);

describe('page tools keep the outline in step with the pages', () => {
  it('generate_scene lists a new page in the outline of a course the agent is building', async () => {
    const current = state(minted());

    const response = await generatePage(current, {
      order: 1,
      title: 'First',
      brief: 'First brief',
    });

    expect(response).not.toHaveProperty('isError');
    expect(outlinesOf(current.get())).toEqual([
      {
        id: 'p1',
        order: 1,
        title: 'First',
        type: 'quiz',
        description: 'First brief',
        keyPoints: [],
      },
    ]);
    expect(response.details).toMatchObject({ outline: { entries: 1 } });
  });

  it('generate_scene moves the entry of a page it replaces in place onto the new page', async () => {
    const existing = slide('existing', 2, 'Statistics basics');
    existing.outlineId = 'p2';
    const current = state(document([existing]));

    await generatePage(current, { order: 2, title: 'Sequences', brief: 'Sigma notation' });

    expect(outlinesOf(current.get())).toEqual([
      {
        id: 'p2',
        order: 2,
        title: 'Sequences',
        type: 'quiz',
        description: 'Sigma notation',
        keyPoints: [],
      },
    ]);
  });

  it('leaves the plan of a course that is still being generated untouched', async () => {
    const planned = entry('p1', 1, 'Planned first');
    const current = state(document([], { outlines: [planned], generationComplete: false }));

    const response = await generatePage(current, {
      order: 1,
      title: 'First',
      brief: 'First brief',
    });

    expect(response).not.toHaveProperty('isError');
    expect(current.get()?.scenes.map((scene) => scene.title)).toEqual(['First']);
    expect(outlinesOf(current.get())).toEqual([planned]);
    expect(response.details).not.toHaveProperty('outline');
  });

  it('duplicate_scene gives the copy an entry that carries the template page brief', async () => {
    const template = slide('a', 1, 'A');
    template.outlineId = 'oa';
    const current = state(document([template]));
    const duplicate = find(buildGenerationTools(deps(current.store)), 'duplicate_scene');

    const response = await duplicate.execute('dup', {
      stageId: 'stage-test',
      templateOrder: 1,
      targetOrder: 2,
      title: 'A copy',
    } as never);

    expect(outlinesOf(current.get())).toEqual([
      { id: 'oa', order: 1, title: 'A', type: 'slide', description: 'A brief', keyPoints: [] },
      {
        id: (response.details as { sceneId: string }).sceneId,
        order: 2,
        title: 'A copy',
        type: 'slide',
        description: 'A brief',
        keyPoints: [],
      },
    ]);
  });

  it('edit_deck insert lists the new page at its position', async () => {
    const a = slide('a', 1, 'A');
    a.outlineId = 'oa';
    const b = slide('b', 2, 'B');
    b.outlineId = 'ob';
    const current = state(document([a, b]));

    const response = await editDeck(current, { op: 'insert', atOrder: 2, title: 'Inserted' });

    expect(rows(current.get())).toEqual([
      ['oa', 1, 'A'],
      [(response.details as { sceneId: string }).sceneId, 2, 'Inserted'],
      ['ob', 3, 'B'],
    ]);
  });

  it('edit_deck sync_outline repairs an outline the pages outgrew, then has nothing to do', async () => {
    const current = state(
      document([slide('a', 1, 'A'), slide('b', 2, 'B')], { outlines: [entry('a', 1, 'A')] }),
    );

    const repaired = await editDeck(current, { op: 'sync_outline' });

    expect(repaired).not.toHaveProperty('isError');
    expect(textOf(repaired)).toContain('now lists all 2 page(s): 1 added');
    expect(rows(current.get())).toEqual([
      ['a', 1, 'A'],
      ['b', 2, 'B'],
    ]);
    const saves = current.store.saveDocument as unknown as { mock: { calls: unknown[] } };
    const savesAfterRepair = saves.mock.calls.length;

    const again = await editDeck(current, { op: 'sync_outline' });

    expect(textOf(again)).toContain('already lists all 2 page(s)');
    expect(saves.mock.calls).toHaveLength(savesAfterRepair);
  });

  it('edit_deck sync_outline refuses while the course is still being generated', async () => {
    const planned = entry('p1', 1, 'Planned first');
    const current = state(document([], { outlines: [planned], generationComplete: false }));

    const response = await editDeck(current, { op: 'sync_outline' });

    expect(response).toHaveProperty('isError', true);
    expect(outlinesOf(current.get())).toEqual([planned]);
  });

  it('reports an outline that could not be written without failing the page', async () => {
    const current = state(minted());
    (current.store as unknown as { saveDocument: unknown }).saveDocument = vi.fn(async () => {
      throw new Error('disk full');
    });

    const response = await generatePage(current, {
      order: 1,
      title: 'First',
      brief: 'First brief',
    });

    expect(response).not.toHaveProperty('isError');
    expect(current.get()?.scenes.map((scene) => scene.title)).toEqual(['First']);
    expect(textOf(response)).toContain('The outline snapshot could not be updated (disk full)');
    expect(textOf(response)).toContain('edit_deck op sync_outline');
  });

  it('read_stage says when the outline no longer describes the pages', async () => {
    const stale = state(
      document([slide('a', 1, 'A'), slide('b', 2, 'B')], { outlines: [entry('a', 1, 'A')] }),
    );
    const read = find(buildDslCourseToolset(deps(stale.store)), 'read_stage');

    const staleTree = JSON.parse(
      textOf(await read.execute('tree', { stageId: 'stage-test', detail: 'tree' } as never)),
    );
    expect(staleTree.outline).toMatchObject({
      present: true,
      entries: 1,
      pages: 2,
      drift: 'stale',
    });
    expect(staleTree.outline.note).toContain('edit_deck op sync_outline');

    const inStep = state(document([slide('a', 1, 'A'), slide('b', 2, 'B')]));
    const readInStep = find(buildDslCourseToolset(deps(inStep.store)), 'read_stage');
    const tree = JSON.parse(
      textOf(await readInStep.execute('tree', { stageId: 'stage-test', detail: 'tree' } as never)),
    );
    expect(tree.outline).toEqual({ present: true, entries: 2, pages: 2, drift: 'none' });
  });
});
