import { describe, expect, it, vi } from 'vitest';
import { SHARE_SLUG_LENGTH } from '@reborn/types';
import { createWithUniqueShareSlug } from './shares';

const slugTaken = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

describe('createWithUniqueShareSlug', () => {
  it('hands the writer a base64url slug of the agreed length and returns its row', async () => {
    const create = vi.fn(async (slug: string) => ({ slug }));

    const row = await createWithUniqueShareSlug(create);

    expect(create).toHaveBeenCalledTimes(1);
    expect(row.slug).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(row.slug).toHaveLength(SHARE_SLUG_LENGTH);
  });

  it('tries again with another slug when the database reports the slug as taken', async () => {
    const seen: string[] = [];
    const create = vi.fn(async (slug: string) => {
      seen.push(slug);
      if (seen.length === 1) throw slugTaken();
      return { slug };
    });

    const row = await createWithUniqueShareSlug(create);

    expect(create).toHaveBeenCalledTimes(2);
    expect(seen[1]).not.toBe(seen[0]);
    expect(row.slug).toBe(seen[1]);
  });

  it('gives up after the allowed number of attempts and passes the last error on', async () => {
    const create = vi.fn(async () => {
      throw slugTaken();
    });

    await expect(createWithUniqueShareSlug(create)).rejects.toMatchObject({ code: 'P2002' });
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('does not retry an error that is not a taken slug', async () => {
    const failure = new Error('connection lost');
    const create = vi.fn(async () => {
      throw failure;
    });

    await expect(createWithUniqueShareSlug(create)).rejects.toBe(failure);
    expect(create).toHaveBeenCalledTimes(1);
  });
});
