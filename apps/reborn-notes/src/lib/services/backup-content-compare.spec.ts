import { describe, it, expect } from 'vitest';
import {
  countTitleCollisions,
  sameNoteContent,
  sameFolderContent,
  sameTagContent
} from './backup-content-compare';

describe('countTitleCollisions (foreign backup)', () => {
  const taken = new Map<string, Set<string>>([
    ['root', new Set(['inbox'])],
    ['work', new Set(['plan'])]
  ]);
  const isTitleTaken = (folderId: string | undefined, title: string) =>
    taken.get(folderId ?? 'root')?.has(title.toLowerCase()) === true;

  it('counts notes that land next to a note of the same title', () => {
    const notes = [
      { title: 'Plan' }, // into the existing folder "work": collides
      { title: 'INBOX' }, // at the root: collides (case-insensitive)
      { title: 'Plan' }, // into a folder this import creates: cannot collide
      { title: 'Fresh' } // at the root: free
    ];
    const targets: (string | undefined | null)[] = ['work', undefined, null, undefined];
    expect(countTitleCollisions(notes, (i) => targets[i], isTitleTaken)).toBe(2);
  });

  it('does not count notes that arrive in the trash', () => {
    expect(
      countTitleCollisions([{ title: 'Plan', is_archived: true }], () => 'work', isTitleTaken)
    ).toBe(0);
  });
});

describe('content comparators', () => {
  const note = {
    title: 'Title',
    content: 'body',
    is_pinned: false,
    is_starred: true,
    tags: ['a', 'b'],
    color: 'red',
    periodic: { kind: 'daily', anchor: '2026-12-29' }
  };

  it('a note equals itself whatever the order of tags and metadata keys', () => {
    expect(
      sameNoteContent(note, {
        ...note,
        tags: ['b', 'a'],
        periodic: { anchor: '2026-12-29', kind: 'daily' }
      })
    ).toBe(true);
  });

  it('missing flags and collections read as off / empty', () => {
    expect(
      sameNoteContent(
        { title: 'T', content: 'c' },
        { title: 'T', content: 'c', is_pinned: false, is_starred: false, tags: [] }
      )
    ).toBe(true);
  });

  it('an empty title is the same as its exported form', () => {
    expect(sameNoteContent({ title: '', content: 'c' }, { title: 'Untitled', content: 'c' })).toBe(
      true
    );
  });

  it.each([
    ['title', { title: 'Other' }],
    ['content', { content: 'body!' }],
    ['pin', { is_pinned: true }],
    ['star', { is_starred: false }],
    ['tags', { tags: ['a'] }],
    ['color', { color: 'blue' }],
    ['archive marker', { archived_at: '2026-12-01T00:00:00.000Z' }],
    ['periodic', { periodic: { kind: 'weekly', anchor: '2026-12-29' } }]
  ])('a different %s is a different note', (_label, change) => {
    expect(sameNoteContent(note, { ...note, ...change })).toBe(false);
  });

  it('folders compare name, place, order and appearance', () => {
    const folder = { name: 'Work', parent_id: 'p', order_index: 2, color: 'red', icon: 'star' };
    expect(sameFolderContent(folder, { ...folder })).toBe(true);
    expect(
      sameFolderContent({ name: '' }, { name: 'Untitled', parent_id: null, order_index: 0 })
    ).toBe(true);
    expect(sameFolderContent(folder, { ...folder, name: 'work' })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, parent_id: undefined })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, order_index: 3 })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, color: 'blue' })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, icon: undefined })).toBe(false);
    expect(sameFolderContent(folder, { ...folder, archived_at: '2026-12-01T00:00:00.000Z' })).toBe(
      false
    );
  });

  it('tags compare name and color', () => {
    expect(
      sameTagContent({ name: 'todo', color: '#ff0000' }, { name: 'todo', color: '#ff0000' })
    ).toBe(true);
    expect(sameTagContent({ name: '' }, { name: 'tag' })).toBe(true);
    expect(sameTagContent({ name: 'todo' }, { name: 'Todo' })).toBe(false);
    expect(sameTagContent({ name: 'todo', color: '#ff0000' }, { name: 'todo' })).toBe(false);
  });
});
