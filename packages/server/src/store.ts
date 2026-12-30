import { DatabaseSync } from "node:sqlite";
import type { Pack } from "@crackpay/core";

export type SessionStatus = "pending" | "paid" | "expired";

export type Session = {
  id: string;
  resource: string;
  payAddress: string;
  /** The packs and prices quoted in the offer; later price changes don't apply. */
  packs: Pack[];
  createdAt: number;
  /** Offer expiry, ms since the epoch. */
  expiresAt: number;
  status: SessionStatus;
  packId: string | null;
  callsTotal: number;
  callsRemaining: number;
  paidAmount: string | null;
  transactionHashes: string[];
  paidAt: number | null;
  /** When the payment was moved to the treasury, or found already gone. */
  sweptAt?: number | null;
  sweepTransactionHash?: string | null;
};

export type Credit = {
  packId: string;
  calls: number;
  paidAmount: string;
  transactionHashes: string[];
  paidAt: number;
};

/**
 * Where sessions live. Rows are never deleted: a session ID is the only way to
 * re-derive its receiving keyring, so losing one strands any late payment.
 */
export interface SessionStore {
  create(session: Session): Promise<void>;
  get(id: string): Promise<Session | undefined>;
  /** Credits a pending session. False if it was not pending: a session credits once. */
  credit(id: string, credit: Credit): Promise<boolean>;
  /** Takes calls (one unless told) from a paid session. Returns calls left, or undefined if it has too few. */
  consume(id: string, calls?: number): Promise<number | undefined>;
  /** Gives back what `consume` took, e.g. when the handler failed. */
  refund(id: string, calls?: number): Promise<void>;
  expire(id: string): Promise<void>;
  /** Pending sessions whose offers have not expired at `now`. */
  countOpen(now: number): Promise<number>;
  /** Every session, newest first. For revenue views and sweeps. */
  list(): Promise<Session[]>;
  /** Records that a session's payment has left its keyring for the treasury. */
  markSwept(id: string, at: number, transactionHash: string | null): Promise<void>;
}

export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, Session>();

  async create(session: Session) {
    if (this.sessions.has(session.id)) throw new Error("Session exists");
    this.sessions.set(session.id, structuredClone(session));
  }
  async get(id: string) {
    const session = this.sessions.get(id);
    return session && structuredClone(session);
  }
  async credit(id: string, credit: Credit) {
    const session = this.sessions.get(id);
    if (!session || session.status !== "pending") return false;
    Object.assign(session, {
      status: "paid",
      packId: credit.packId,
      callsTotal: credit.calls,
      callsRemaining: credit.calls,
      paidAmount: credit.paidAmount,
      transactionHashes: credit.transactionHashes,
      paidAt: credit.paidAt,
    });
    return true;
  }
  async consume(id: string, calls = 1) {
    const session = this.sessions.get(id);
    if (!session || session.status !== "paid" || session.callsRemaining < calls) {
      return undefined;
    }
    return (session.callsRemaining -= calls);
  }
  async refund(id: string, calls = 1) {
    const session = this.sessions.get(id);
    if (session?.status === "paid") {
      session.callsRemaining = Math.min(session.callsTotal, session.callsRemaining + calls);
    }
  }
  async expire(id: string) {
    const session = this.sessions.get(id);
    if (session?.status === "pending") session.status = "expired";
  }
  async markSwept(id: string, at: number, transactionHash: string | null) {
    const session = this.sessions.get(id);
    if (session) Object.assign(session, { sweptAt: at, sweepTransactionHash: transactionHash });
  }
  async list() {
    return [...this.sessions.values()]
      .map(s => structuredClone(s))
      .sort((a, b) => b.createdAt - a.createdAt);
  }
  async countOpen(now: number) {
    let open = 0;
    for (const s of this.sessions.values()) {
      if (s.status === "pending" && s.expiresAt > now) open++;
    }
    return open;
  }
}

type Row = {
  id: string;
  resource: string;
  pay_address: string;
  packs: string;
  created_at: number;
  expires_at: number;
  status: SessionStatus;
  pack_id: string | null;
  calls_total: number;
  calls_remaining: number;
  paid_amount: string | null;
  transaction_hashes: string;
  paid_at: number | null;
  swept_at: number | null;
  sweep_transaction_hash: string | null;
};

/** SQLite via Node's built-in driver. One file, no native dependency. */
export class SqliteSessionStore implements SessionStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        resource TEXT NOT NULL,
        pay_address TEXT NOT NULL,
        packs TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'expired')),
        pack_id TEXT,
        calls_total INTEGER NOT NULL DEFAULT 0,
        calls_remaining INTEGER NOT NULL DEFAULT 0 CHECK (calls_remaining >= 0),
        paid_amount TEXT,
        transaction_hashes TEXT NOT NULL DEFAULT '[]',
        paid_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS sessions_open ON sessions (status, expires_at);
    `);
    // Columns added after the first release: add them to an older file.
    const columns = new Set(
      (this.db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map(c => c.name)
    );
    if (!columns.has("swept_at")) this.db.exec("ALTER TABLE sessions ADD COLUMN swept_at INTEGER");
    if (!columns.has("sweep_transaction_hash")) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN sweep_transaction_hash TEXT");
    }
  }

  async create(s: Session) {
    this.db
      .prepare(
        `INSERT INTO sessions (id, resource, pay_address, packs, created_at, expires_at, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`
      )
      .run(s.id, s.resource, s.payAddress, JSON.stringify(s.packs), s.createdAt, s.expiresAt);
  }

  private static toSession(row: Row): Session {
    return {
      id: row.id,
      resource: row.resource,
      payAddress: row.pay_address,
      packs: JSON.parse(row.packs) as Pack[],
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      status: row.status,
      packId: row.pack_id,
      callsTotal: row.calls_total,
      callsRemaining: row.calls_remaining,
      paidAmount: row.paid_amount,
      transactionHashes: JSON.parse(row.transaction_hashes) as string[],
      paidAt: row.paid_at,
      sweptAt: row.swept_at,
      sweepTransactionHash: row.sweep_transaction_hash,
    };
  }

  async get(id: string) {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as
      | Row
      | undefined;
    return row && SqliteSessionStore.toSession(row);
  }

  async list() {
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY created_at DESC")
      .all() as Row[];
    return rows.map(SqliteSessionStore.toSession);
  }

  async credit(id: string, c: Credit) {
    const { changes } = this.db
      .prepare(
        `UPDATE sessions SET status = 'paid', pack_id = ?, calls_total = ?, calls_remaining = ?,
           paid_amount = ?, transaction_hashes = ?, paid_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .run(c.packId, c.calls, c.calls, c.paidAmount, JSON.stringify(c.transactionHashes), c.paidAt, id);
    return changes === 1;
  }

  async consume(id: string, calls = 1) {
    const row = this.db
      .prepare(
        `UPDATE sessions SET calls_remaining = calls_remaining - ?
         WHERE id = ? AND status = 'paid' AND calls_remaining >= ?
         RETURNING calls_remaining`
      )
      .get(calls, id, calls) as { calls_remaining: number } | undefined;
    return row?.calls_remaining;
  }

  async refund(id: string, calls = 1) {
    this.db
      .prepare(
        `UPDATE sessions SET calls_remaining = MIN(calls_total, calls_remaining + ?)
         WHERE id = ? AND status = 'paid'`
      )
      .run(calls, id);
  }

  async markSwept(id: string, at: number, transactionHash: string | null) {
    this.db
      .prepare("UPDATE sessions SET swept_at = ?, sweep_transaction_hash = ? WHERE id = ?")
      .run(at, transactionHash, id);
  }

  async expire(id: string) {
    this.db
      .prepare("UPDATE sessions SET status = 'expired' WHERE id = ? AND status = 'pending'")
      .run(id);
  }

  async countOpen(now: number) {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM sessions WHERE status = 'pending' AND expires_at > ?")
      .get(now) as { n: number };
    return row.n;
  }

  close() {
    this.db.close();
  }
}
