import { Prisma } from '@app/prisma';

type Row = Record<string, any>;

type Relations = Record<string, (row: Row) => Row | null | undefined>;

/**
 * Applies a Prisma-style `select` (or leaves the row whole). A row that exists stays non-null for callers.
 * `relations` says how to follow a nested `{ select }`, such as `source: { select: { id: true } }`.
 */
function project(
    row: Row,
    select?: Record<string, any>,
    relations?: Relations,
): Row;
function project(
    row: Row | null,
    select?: Record<string, any>,
    relations?: Relations,
): Row | null;
function project(
    row: Row | null,
    select?: Record<string, any>,
    relations: Relations = {},
): Row | null {
    if (!row) return null;
    if (!select) return { ...row };
    const out: Row = {};
    for (const [key, on] of Object.entries(select)) {
        if (!on) continue;
        if (typeof on === 'object' && 'select' in on) {
            const related = relations[key]?.(row);
            out[key] = related
                ? project(related, on.select)
                : (related ?? null);
        } else {
            out[key] = row[key];
        }
    }
    return out;
}

function matches(row: Row, where: Row = {}): boolean {
    return Object.entries(where).every(([key, cond]) => {
        if (key === 'OR')
            return (cond as Row[]).some((sub) => matches(row, sub));
        if (cond === null) return row[key] === null;
        if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
            if ('gt' in cond) return row[key] > cond.gt;
            if ('not' in cond)
                return cond.not === null
                    ? row[key] !== null
                    : row[key] !== cond.not;
            if ('in' in cond) return (cond.in as unknown[]).includes(row[key]);
            // MySQL's default collation ignores case, so the stand-in does too.
            if ('contains' in cond)
                return String(row[key])
                    .toLowerCase()
                    .includes(String(cond.contains).toLowerCase());
            return false;
        }
        return row[key] === cond;
    });
}

/**
 * A small in-memory stand-in for DatabaseService covering exactly the calls the auth, users,
 * health, lead and import modules make. Lets the real guards, pipes and cookies run without MySQL.
 */
export function createFakeDatabase() {
    const users: Row[] = [];
    const sessions: Row[] = [];
    let userSeq = 0;
    let sessionSeq = 0;

    const user = {
        async findUnique({ where, select }: Row) {
            const row = users.find((u) =>
                where.id !== undefined
                    ? u.id === where.id
                    : u.email === where.email,
            );
            return project(row ?? null, select);
        },
        async create({ data, select }: Row) {
            if (users.some((u) => u.email === data.email)) {
                throw new Prisma.PrismaClientKnownRequestError(
                    'Unique constraint failed',
                    {
                        code: 'P2002',
                        clientVersion: 'test',
                    },
                );
            }
            const now = new Date();
            const row = {
                id: ++userSeq,
                lastLoginAt: null,
                createdAt: now,
                updatedAt: now,
                ...data,
            };
            users.push(row);
            return project(row, select);
        },
        async update({ where, data, select }: Row) {
            const row = users.find((u) => u.id === where.id)!;
            Object.assign(row, data, { updatedAt: new Date() });
            return project(row, select);
        },
        async findMany({ where, select, skip = 0, take }: Row) {
            const rows = users
                .filter((u) => matches(u, where))
                .sort((a, b) => b.id - a.id);
            return rows
                .slice(skip, take === undefined ? undefined : skip + take)
                .map((r) => project(r, select));
        },
        async count({ where }: Row) {
            return users.filter((u) => matches(u, where)).length;
        },
    };

    const session = {
        async create({ data }: Row) {
            const row = { id: ++sessionSeq, revokedAt: null, ...data };
            sessions.push(row);
            return { ...row };
        },
        async findUnique({ where, include, select }: Row) {
            const row = sessions.find((s) => s.tokenHash === where.tokenHash);
            if (!row) return null;
            const nestedUser = select?.user ?? include?.user;
            const { user: _skip, ...ownSelect } = select ?? {};
            const out: Row = select ? project(row, ownSelect)! : { ...row };
            if (nestedUser) {
                out.user = project(
                    users.find((u) => u.id === row.userId)!,
                    nestedUser === true ? undefined : nestedUser.select,
                );
            }
            return out;
        },
        async update({ where, data }: Row) {
            const row = sessions.find((s) => s.id === where.id)!;
            Object.assign(row, data);
            return { ...row };
        },
        async updateMany({ where, data }: Row) {
            const rows = sessions.filter((s) => matches(s, where));
            rows.forEach((r) => Object.assign(r, data));
            return { count: rows.length };
        },
        async findMany({ where, select }: Row) {
            return sessions
                .filter((s) => matches(s, where))
                .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
                .map((r) => project(r, select));
        },
    };

    // --- Leads and imports ---
    const leadSources: Row[] = [];
    const leads: Row[] = [];
    const enrollments: Row[] = [];
    const suppressions: Row[] = [];
    const importBatches: Row[] = [];
    const importRows: Row[] = [];
    const auditLogs: Row[] = [];
    let ids = { source: 0, lead: 0, batch: 0, row: 0, audit: 0 };

    const duplicate = () =>
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: 'test',
        });
    const sorted = (rows: Row[], orderBy: Row | Row[] | undefined) => {
        const keys = ([] as Row[])
            .concat(orderBy ?? [])
            .flatMap((o) => Object.entries(o));
        return [...rows].sort((a, b) => {
            for (const [key, dir] of keys) {
                if (a[key] === b[key]) continue;
                return (a[key] > b[key] ? 1 : -1) * (dir === 'desc' ? -1 : 1);
            }
            return 0;
        });
    };
    const page = (rows: Row[], skip = 0, take?: number) =>
        rows.slice(skip, take === undefined ? undefined : skip + take);

    const leadRelations: Relations = {
        source: (l) => leadSources.find((s) => s.id === l.sourceId),
    };

    const leadSource = {
        async findMany({ select, orderBy }: Row) {
            return sorted(leadSources, orderBy).map((r) => project(r, select));
        },
        async findFirst({ where, select }: Row) {
            return project(
                leadSources.find((r) => matches(r, where)) ?? null,
                select,
            );
        },
        async create({ data, select }: Row) {
            if (leadSources.some((s) => s.name === data.name))
                throw duplicate();
            const row = {
                id: ++ids.source,
                active: true,
                createdAt: new Date(),
                updatedAt: new Date(),
                ...data,
            };
            leadSources.push(row);
            return project(row, select);
        },
        async update({ where, data, select }: Row) {
            const row = leadSources.find((s) => s.id === where.id);
            if (!row)
                throw new Prisma.PrismaClientKnownRequestError('Not found', {
                    code: 'P2025',
                    clientVersion: 'test',
                });
            if (
                data.name !== undefined &&
                leadSources.some((s) => s.id !== row.id && s.name === data.name)
            )
                throw duplicate();
            Object.assign(row, data, { updatedAt: new Date() });
            return project(row, select);
        },
    };

    const lead = {
        async findUnique({ where, select }: Row) {
            const row = leads.find((l) =>
                where.id !== undefined
                    ? l.id === where.id
                    : l.email === where.email,
            );
            return project(row ?? null, select, leadRelations);
        },
        async create({ data, select }: Row) {
            if (leads.some((l) => l.email === data.email)) throw duplicate();
            const now = new Date();
            const row = {
                id: ++ids.lead,
                company: null,
                ctc: null,
                graduationYear: null,
                domain: null,
                phone: null,
                extra: null,
                createdAt: now,
                updatedAt: now,
                ...data,
            };
            leads.push(row);
            return project(row, select, leadRelations);
        },
        async update({ where, data, select }: Row) {
            const row = leads.find((l) => l.id === where.id)!;
            if (
                data.email !== undefined &&
                leads.some((l) => l.id !== row.id && l.email === data.email)
            )
                throw duplicate();
            Object.assign(row, data, { updatedAt: new Date() });
            return project(row, select, leadRelations);
        },
        async findMany({ where, select, orderBy, skip = 0, take }: Row) {
            const rows = sorted(
                leads.filter((l) => matches(l, where)),
                orderBy,
            );
            return page(rows, skip, take).map((r) =>
                project(r, select, leadRelations),
            );
        },
        async count({ where }: Row) {
            return leads.filter((l) => matches(l, where)).length;
        },
    };

    const enrollment = {
        async findMany({ where, select }: Row) {
            return enrollments
                .filter((e) => matches(e, where))
                .map((r) => project(r, select));
        },
    };
    const suppression = {
        async findMany({ where, select }: Row) {
            return suppressions
                .filter((s) => matches(s, where))
                .map((r) => project(r, select));
        },
    };

    const batchRelations: Relations = {
        source: (b) => leadSources.find((s) => s.id === b.sourceId),
        uploadedBy: (b) => users.find((u) => u.id === b.uploadedById),
        _count: (b) => ({
            rows: importRows.filter((r) => r.batchId === b.id).length,
        }),
    };
    const importBatch = {
        async create({ data, select }: Row) {
            const row = {
                id: ++ids.batch,
                status: 'UPLOADED',
                summary: null,
                error: null,
                createdAt: new Date(),
                confirmedAt: null,
                ...data,
            };
            importBatches.push(row);
            return project(row, select, batchRelations);
        },
        async findUnique({ where, select }: Row) {
            return project(
                importBatches.find((b) => b.id === where.id) ?? null,
                select,
                batchRelations,
            );
        },
        async findMany({ select, orderBy, skip = 0, take }: Row) {
            return page(sorted(importBatches, orderBy), skip, take).map((r) =>
                project(r, select, batchRelations),
            );
        },
        async count() {
            return importBatches.length;
        },
        async update({ where, data }: Row) {
            const row = importBatches.find((b) => b.id === where.id)!;
            Object.assign(row, data);
            return { ...row };
        },
        async updateMany({ where, data }: Row) {
            const rows = importBatches.filter((b) => matches(b, where));
            rows.forEach((r) => Object.assign(r, data));
            return { count: rows.length };
        },
    };
    const importRow = {
        async createMany({ data }: Row) {
            for (const item of data as Row[])
                importRows.push({
                    id: ++ids.row,
                    outcome: 'PENDING',
                    note: null,
                    leadId: null,
                    ...item,
                });
            return { count: (data as Row[]).length };
        },
        async findMany({ where, select, orderBy, skip = 0, take }: Row) {
            return page(
                sorted(
                    importRows.filter((r) => matches(r, where)),
                    orderBy,
                ),
                skip,
                take,
            ).map((r) => project(r, select));
        },
        async count({ where }: Row) {
            return importRows.filter((r) => matches(r, where)).length;
        },
    };
    const auditLog = {
        async create({ data }: Row) {
            const row = { id: ++ids.audit, createdAt: new Date(), ...data };
            auditLogs.push(row);
            return { ...row };
        },
    };

    const database = {
        user,
        session,
        leadSource,
        lead,
        enrollment,
        suppression,
        importBatch,
        importRow,
        auditLog,
        $queryRaw: async () => [{ 1: 1 }],
        $transaction: async (
            work: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>),
        ) => (typeof work === 'function' ? work(database) : Promise.all(work)),
        // Test helpers
        _users: users,
        _sessions: sessions,
        _leadSources: leadSources,
        _leads: leads,
        _enrollments: enrollments,
        _suppressions: suppressions,
        _importBatches: importBatches,
        _importRows: importRows,
        _auditLogs: auditLogs,
    };
    return database;
}

export type FakeDatabase = ReturnType<typeof createFakeDatabase>;
