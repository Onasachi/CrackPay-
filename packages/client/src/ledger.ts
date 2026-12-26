import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type PurchaseStatus =
  /** Recorded before the transfer was submitted; outcome not yet known. */
  | "submitting"
  | "completed"
  /** The transfer failed and nothing was spent. */
  | "failed";

export type Purchase = {
  id: string;
  at: number;
  origin: string;
  seller: string;
  resource: string;
  sessionId: string;
  packId: string;
  calls: number;
  network: string;
  token: string;
  decimals: number;
  /** Pack price and fee, in the token's smallest unit. */
  amount: string;
  fee: string;
  status: PurchaseStatus;
  requestId?: string;
  transactionHash?: string;
  error?: string;
};

export type Credential = {
  origin: string;
  seller: string;
  sessionId: string;
  token?: string;
  callsRemaining?: number;
};

type Data = { purchases: Purchase[]; credentials: Record<string, Credential> };

/**
 * The agent's private record: what it bought, and the sessions and tokens that
 * still hold calls. Kept on the operator's machine only. With no path it lives
 * in memory.
 */
export class Ledger {
  private data: Data = { purchases: [], credentials: {} };

  constructor(private readonly path?: string) {
    if (path && existsSync(path)) {
      this.data = JSON.parse(readFileSync(path, "utf8")) as Data;
    }
  }

  private save() {
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    // Holds bearer tokens and session IDs: owner-only.
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  purchases(): Purchase[] {
    return structuredClone(this.data.purchases);
  }

  addPurchase(purchase: Purchase) {
    this.data.purchases.push(purchase);
    this.save();
  }

  updatePurchase(id: string, patch: Partial<Purchase>) {
    const purchase = this.data.purchases.find(p => p.id === id);
    if (purchase) Object.assign(purchase, patch);
    this.save();
  }

  purchaseForSession(sessionId: string): Purchase | undefined {
    return this.data.purchases.find(p => p.sessionId === sessionId);
  }

  /**
   * Total committed since `since`, price plus fee. A purchase whose outcome is
   * unknown counts: the limit must hold even when a result was lost.
   */
  spentSince(since: number, network: string, token: string): bigint {
    return this.data.purchases
      .filter(
        p =>
          p.at >= since &&
          p.status !== "failed" &&
          p.network === network &&
          p.token === token
      )
      .reduce((sum, p) => sum + BigInt(p.amount) + BigInt(p.fee), 0n);
  }

  credential(key: string): Credential | undefined {
    return this.data.credentials[key];
  }

  /** The credential used most recently for an origin, whichever seller it names. */
  credentialForOrigin(origin: string): Credential | undefined {
    return Object.values(this.data.credentials).findLast(c => c.origin === origin);
  }

  setCredential(key: string, credential: Credential) {
    // Re-insert so the newest credential for an origin is last.
    delete this.data.credentials[key];
    this.data.credentials[key] = credential;
    this.save();
  }

  deleteCredential(key: string) {
    delete this.data.credentials[key];
    this.save();
  }
}
