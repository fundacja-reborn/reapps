import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────

const mockPrisma = {
  savedSearch: {
    findUnique: vi.fn(),
    count: vi.fn(),
    upsert: vi.fn()
  },
  folder: {
    findFirst: vi.fn()
  }
};

/** The route's only way to the database: the client of the signed-in account. */
const mockForUser = vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma);
/**
 * What the database answers when a row security policy does not allow a write;
 * `isRowSecurityDenied` of the real package recognises it by its SQLSTATE.
 */
const ROW_SECURITY_REFUSAL = new Error('new row violates row-level security policy');
vi.mock('@reborn/database', () => ({
  forUser: mockForUser,
  isRowSecurityDenied: (error: unknown) => error === ROW_SECURITY_REFUSAL
}));

const mockGetUserFromToken = vi.fn();
vi.mock('$lib/server/auth', () => ({
  getUserFromToken: (...args: unknown[]) => mockGetUserFromToken(...args)
}));

vi.mock('@reborn/utils', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const mockValidateBody = vi.fn();
vi.mock('@reborn/types', () => ({
  validateBody: (...args: unknown[]) => mockValidateBody(...args),
  schemas: { CreateSavedSearchRequestSchema: {} }
}));

// ── Helpers ──────────────────────────────────────────────────────

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const SEARCH_ID = 'd4c3b2a1-6f5e-4b8a-9d0c-6e5f4a3b2c1d';
const FOLDER_ID = 'a1b2c3d4-e5f6-4a8b-9c0d-1e2f3a4b5c6d';
const SEARCH_BODY = { id: SEARCH_ID, name_encrypted: 'iv:name', query_encrypted: 'iv:query' };

async function callPost() {
  const { POST } = await import('./+server');
  const event = {
    request: new Request('http://localhost/api/saved-searches', {
      method: 'POST',
      headers: { authorization: 'Bearer mock-token', 'content-type': 'application/json' },
      body: JSON.stringify(SEARCH_BODY)
    })
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await (POST as any)(event);
  return { status: response.status, body: await response.json() };
}

// ── Setup ────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  mockGetUserFromToken.mockResolvedValue(USER_ID);
  mockValidateBody.mockReturnValue({ success: true, data: SEARCH_BODY });
  mockPrisma.savedSearch.findUnique.mockResolvedValue(null);
  mockPrisma.savedSearch.count.mockResolvedValue(3);
  mockPrisma.savedSearch.upsert.mockResolvedValue({
    id: SEARCH_ID,
    created_at: new Date('2026-01-01T00:00:00.000Z'),
    updated_at: new Date('2026-01-01T00:00:00.000Z'),
    sync_version: 1
  });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/saved-searches - ownership of the id', () => {
  it('stores the saved search when the id is free', async () => {
    const { status, body } = await callPost();

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ id: SEARCH_ID, sync_version: 1 });
    expect(mockForUser).toHaveBeenCalledWith(USER_ID);
    expect(mockPrisma.savedSearch.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: SEARCH_ID },
        create: expect.objectContaining({ user_id: USER_ID, folder_id: null })
      })
    );
  });

  it('answers 403 without writing when the lookup shows a saved search of another account', async () => {
    mockPrisma.savedSearch.findUnique.mockResolvedValue({ user_id: 'someone-else' });

    const { status, body } = await callPost();

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, error: 'Forbidden' });
    expect(mockPrisma.savedSearch.count).not.toHaveBeenCalled();
    expect(mockPrisma.savedSearch.upsert).not.toHaveBeenCalled();
  });

  it('answers the same 403 when row security hides that row and the database refuses the upsert', async () => {
    mockPrisma.savedSearch.upsert.mockRejectedValue(ROW_SECURITY_REFUSAL);

    const { status, body } = await callPost();

    expect(status).toBe(403);
    expect(body).toEqual({ success: false, error: 'Forbidden' });
  });

  it('answers 404 before writing when the folder is not one of the account', async () => {
    mockValidateBody.mockReturnValue({
      success: true,
      data: { ...SEARCH_BODY, folder_id: FOLDER_ID }
    });
    mockPrisma.folder.findFirst.mockResolvedValue(null);

    const { status, body } = await callPost();

    expect(status).toBe(404);
    expect(body.error).toBe('Folder not found');
    expect(mockPrisma.savedSearch.upsert).not.toHaveBeenCalled();
  });

  it('answers 403 for a saved search in a folder that is still there', async () => {
    mockValidateBody.mockReturnValue({
      success: true,
      data: { ...SEARCH_BODY, folder_id: FOLDER_ID }
    });
    mockPrisma.folder.findFirst.mockResolvedValue({ id: FOLDER_ID });
    mockPrisma.savedSearch.upsert.mockRejectedValue(ROW_SECURITY_REFUSAL);

    const { status } = await callPost();

    expect(status).toBe(403);
    expect(mockPrisma.folder.findFirst).toHaveBeenCalledTimes(2);
  });

  it('stays a 500 when the folder was deleted after the check: the refusal was about the folder', async () => {
    mockValidateBody.mockReturnValue({
      success: true,
      data: { ...SEARCH_BODY, folder_id: FOLDER_ID }
    });
    mockPrisma.folder.findFirst.mockResolvedValueOnce({ id: FOLDER_ID }).mockResolvedValueOnce(null);
    mockPrisma.savedSearch.upsert.mockRejectedValue(ROW_SECURITY_REFUSAL);

    const { status, body } = await callPost();

    expect(status).toBe(500);
    expect(body.success).toBe(false);
  });

  it('keeps any other database error a 500', async () => {
    mockPrisma.savedSearch.upsert.mockRejectedValue(new Error('connection lost'));

    const { status } = await callPost();

    expect(status).toBe(500);
  });
});
