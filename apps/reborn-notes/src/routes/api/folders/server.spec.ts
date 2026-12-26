import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────

const mockPrisma = {
  folder: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    upsert: vi.fn()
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
  schemas: { CreateFolderRequestSchema: {} }
}));

// ── Helpers ──────────────────────────────────────────────────────

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const FOLDER_ID = 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d';
const FOLDER_BODY = { id: FOLDER_ID, name_encrypted: 'iv:ciphertext', order_index: 0 };

async function callPost() {
  const { POST } = await import('./+server');
  const event = {
    request: new Request('http://localhost/api/folders', {
      method: 'POST',
      headers: { authorization: 'Bearer mock-token', 'content-type': 'application/json' },
      body: JSON.stringify(FOLDER_BODY)
    })
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await (POST as any)(event);
  const data = await response.json();
  return { status: response.status, data };
}

// ── Setup ────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  mockGetUserFromToken.mockResolvedValue(USER_ID);
  mockValidateBody.mockReturnValue({ success: true, data: FOLDER_BODY });
  mockPrisma.folder.upsert.mockResolvedValue({
    id: FOLDER_ID,
    created_at: new Date(),
    updated_at: new Date(),
    sync_version: 1
  });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/folders (per-user row cap)', () => {
  it('creates a folder while under the cap', async () => {
    mockPrisma.folder.findUnique.mockResolvedValue(null);
    mockPrisma.folder.count.mockResolvedValue(499);

    const { status, data } = await callPost();

    expect(status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockForUser).toHaveBeenCalledWith(USER_ID);
    expect(mockPrisma.folder.count).toHaveBeenCalledWith({ where: { user_id: USER_ID } });
    expect(mockPrisma.folder.upsert).toHaveBeenCalled();
  });

  it('rejects a create at the cap with 422 FOLDER_LIMIT_EXCEEDED', async () => {
    mockPrisma.folder.findUnique.mockResolvedValue(null);
    mockPrisma.folder.count.mockResolvedValue(500);

    const { status, data } = await callPost();

    expect(status).toBe(422);
    expect(data).toEqual({ success: false, error: 'FOLDER_LIMIT_EXCEEDED', limit: 500 });
    expect(mockPrisma.folder.upsert).not.toHaveBeenCalled();
  });

  // The POST is an upsert: a re-push of an existing row must never be blocked
  // by the cap, or an over-cap account could not sync edits to what it has.
  it('lets an update of an existing own row through without counting', async () => {
    mockPrisma.folder.findUnique.mockResolvedValue({ user_id: USER_ID });

    const { status, data } = await callPost();

    expect(status).toBe(200);
    expect(data.success).toBe(true);
    expect(mockPrisma.folder.count).not.toHaveBeenCalled();
    expect(mockPrisma.folder.upsert).toHaveBeenCalled();
  });

  it('still returns 403 for a row owned by another user (cap not consulted)', async () => {
    mockPrisma.folder.findUnique.mockResolvedValue({ user_id: 'someone-else' });

    const { status, data } = await callPost();

    expect(status).toBe(403);
    expect(data.success).toBe(false);
    expect(mockPrisma.folder.count).not.toHaveBeenCalled();
    expect(mockPrisma.folder.upsert).not.toHaveBeenCalled();
  });
});

// ── Folder appearance (metadata_encrypted) ───────────────────────

const METADATA = 'iv2:metadata-ciphertext';

describe('POST /api/folders (metadata_encrypted)', () => {
  beforeEach(() => {
    mockPrisma.folder.findUnique.mockResolvedValue(null);
    mockPrisma.folder.count.mockResolvedValue(0);
  });

  it('stores the encrypted appearance bundle on create and update', async () => {
    mockValidateBody.mockReturnValue({
      success: true,
      data: { ...FOLDER_BODY, metadata_encrypted: METADATA }
    });

    await callPost();

    const args = mockPrisma.folder.upsert.mock.calls[0][0];
    expect(args.create.metadata_encrypted).toBe(METADATA);
    expect(args.update.metadata_encrypted).toBe(METADATA);
  });

  // A client build that predates folder appearance re-pushes folders without
  // the field - the upsert must keep the bundle another device stored.
  it('leaves the stored bundle untouched when the field is absent', async () => {
    await callPost();

    const args = mockPrisma.folder.upsert.mock.calls[0][0];
    expect(args.create.metadata_encrypted).toBeNull();
    expect('metadata_encrypted' in args.update).toBe(false);
  });
});

describe('GET /api/folders (metadata_encrypted)', () => {
  it('returns the bundle ciphertext as stored', async () => {
    const now = new Date();
    mockPrisma.folder.findMany.mockResolvedValue([
      {
        id: FOLDER_ID,
        parent_id: null,
        name_encrypted: 'iv:name',
        metadata_encrypted: METADATA,
        order_index: 0,
        created_at: now,
        updated_at: now,
        sync_version: 3
      }
    ]);
    const { GET } = await import('./+server');
    const event = {
      request: new Request('http://localhost/api/folders', {
        headers: { authorization: 'Bearer mock-token' }
      }),
      url: new URL('http://localhost/api/folders')
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await (GET as any)(event);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mockForUser).toHaveBeenCalledWith(USER_ID);
    expect(body.data[0].metadata_encrypted).toBe(METADATA);
  });
});

// ── Row Level Security: an id taken by another account ────────────

describe('POST /api/folders (id of another account under row security)', () => {
  const PARENT_ID = 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f';

  beforeEach(() => {
    // Row security hides the row of the other account from the lookup.
    mockPrisma.folder.findUnique.mockResolvedValue(null);
    mockPrisma.folder.count.mockResolvedValue(3);
    mockPrisma.folder.upsert.mockRejectedValue(ROW_SECURITY_REFUSAL);
  });

  it('answers 403 when the database refuses the upsert', async () => {
    const { status, data } = await callPost();

    expect(status).toBe(403);
    expect(data).toEqual({ success: false, error: 'Forbidden' });
  });

  it('answers 403 for a folder with a parent that is still there', async () => {
    mockValidateBody.mockReturnValue({
      success: true,
      data: { ...FOLDER_BODY, parent_id: PARENT_ID }
    });
    mockPrisma.folder.findFirst.mockResolvedValue({ id: PARENT_ID });

    const { status } = await callPost();

    expect(status).toBe(403);
    expect(mockPrisma.folder.findFirst).toHaveBeenLastCalledWith({
      where: { id: PARENT_ID, user_id: USER_ID },
      select: { id: true }
    });
  });

  it('stays a 500 when the parent was deleted after the check: the refusal was about the parent', async () => {
    mockValidateBody.mockReturnValue({
      success: true,
      data: { ...FOLDER_BODY, parent_id: PARENT_ID }
    });
    mockPrisma.folder.findFirst.mockResolvedValueOnce({ id: PARENT_ID }).mockResolvedValueOnce(null);

    const { status, data } = await callPost();

    expect(status).toBe(500);
    expect(data.success).toBe(false);
    expect(mockPrisma.folder.findFirst).toHaveBeenCalledTimes(2);
  });

  it('keeps any other database error a 500', async () => {
    mockPrisma.folder.upsert.mockRejectedValue(new Error('connection lost'));

    const { status } = await callPost();

    expect(status).toBe(500);
  });
});
