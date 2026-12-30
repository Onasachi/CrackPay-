/**
 * Listings: APIs put on sale here by their own owners.
 *
 * An owner gives the API's address, a price, and the Pay Address of a wallet of their own, then
 * proves the API's domain is theirs by serving a code we give them from it. Buyers then pay this
 * seller the owner's price plus this seller's fee; the server calls the API for them, and each
 * payment is forwarded: the owner's price, whole, to the owner's wallet, the rest to the treasury.
 *
 * Between a buyer's payment and that forwarding (about a minute) the owner's money is under this
 * server's seed. That is what "takes payments on the owner's behalf" means here, and it is the
 * part of CrackPay that is not self-custody for the owner.
 *
 * The owner's API key, if there is one, is kept encrypted with a key derived from the seller's
 * seed. The owner manages the listing with a token shown once, of which only a hash is kept.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { formatUnits, parseUnits } from "viem";

export type ListingStatus = "pending" | "live" | "paused" | "removed";
/** A pack as the owner prices it: the fee is added on top when it is offered. */
export type ListingPack = { id: string; calls: number; price: string };
export type Listing = {
  name: string;
  base: URL;
  header?: [name: string, value: string];
  payoutAddress: string;
  packs: ListingPack[];
  about: string;
  status: ListingStatus;
  proofCode: string;
  createdAt: number;
  verifiedAt: number | null;
  updatedAt: number;
};

export type ListingsOptions = {
  /** A SQLite file, or ":memory:". */
  dbPath: string;
  /** Encrypts owners' API keys at rest. */
  secret: Uint8Array;
  /** Added to every pack's price and kept by this seller, in whole tokens. */
  fee: string;
  isValidPayAddress: (address: string) => boolean;
  /** Fetches the proof from the owner's domain. Must refuse private addresses. */
  proofFetch: typeof fetch;
  prefix?: string;
  /** Unproven listings kept at once, and for how long. */
  maxPending?: number;
  pendingTtlMs?: number;
  /** New listings accepted an hour, from everyone together. */
  maxPerHour?: number;
  now?: () => number;
};

export type Result = { status: number; body: Record<string, unknown> };

/** Prices are added and compared at this many decimals, whatever the token's own. */
const PRICE_DECIMALS = 6;
const MIN_PRICE = "0.01";
const MAX_PRICE = "10000";
const VERIFY_GAP_MS = 5_000;
const FORBIDDEN_HEADERS = new Set([
  "host", "connection", "content-length", "transfer-encoding", "upgrade", "te", "trailer", "keep-alive",
  "accept", "user-agent", "cookie", "proxy-authorization", "proxy-connection", "expect",
]);

const fail = (status: number, error: string, message: string): Result => ({ status, body: { error, message } });
const sha = (value: string) => createHash("sha256").update(value).digest();

class Invalid extends Error {}

/** A public https address on the usual port, with nothing in it but a host and a path. */
const readBase = (value: unknown) => {
  if (typeof value !== "string" || value.length > 300) throw new Invalid("baseUrl must be the API's address.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Invalid("baseUrl is not a URL.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:") throw new Invalid("baseUrl must use https.");
  if (url.username || url.password || url.search || url.hash) {
    throw new Invalid("baseUrl must be a plain address: no key, query or fragment in it. A key goes in `header`.");
  }
  if (url.port || isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") || /\.(local|localhost|internal|lan|home|arpa)$/.test(host)) {
    throw new Invalid("baseUrl must be a public domain name on the usual https port.");
  }
  return url;
};

const readHeader = (value: unknown): [string, string] | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.length > 1100) throw new Invalid("header must look like `Header-Name: value`.");
  const colon = value.indexOf(":");
  const name = value.slice(0, colon).trim();
  const content = value.slice(colon + 1).trim();
  if (colon < 1 || !/^[A-Za-z0-9-]{1,64}$/.test(name) || !/^[\x20-\x7e]{1,1000}$/.test(content)) {
    throw new Invalid("header must look like `Header-Name: value`, in plain characters.");
  }
  if (FORBIDDEN_HEADERS.has(name.toLowerCase())) throw new Invalid(`The gateway sets ${name} itself; pick the header your API reads its key from.`);
  return [name, content];
};

const readPacks = (value: unknown): ListingPack[] => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) throw new Invalid("packs must list one to three packs, each `{ calls, price }`.");
  const packs = value.map(pack => {
    const calls = pack?.calls;
    const price = typeof pack?.price === "number" ? String(pack.price) : pack?.price;
    if (!Number.isInteger(calls) || calls < 1 || calls > 1_000_000) throw new Invalid("A pack's calls must be a whole number from 1 to 1,000,000.");
    if (typeof price !== "string" || !/^\d{1,5}(\.\d{1,6})?$/.test(price)) throw new Invalid("A pack's price must be a number like 0.5, with at most 6 decimals.");
    const units = parseUnits(price, PRICE_DECIMALS);
    if (units < parseUnits(MIN_PRICE, PRICE_DECIMALS) || units > parseUnits(MAX_PRICE, PRICE_DECIMALS)) {
      throw new Invalid(`A pack's price must be from ${MIN_PRICE} to ${MAX_PRICE}.`);
    }
    return { id: `${calls}-calls`, calls, price: formatUnits(units, PRICE_DECIMALS) };
  });
  if (new Set(packs.map(pack => pack.calls)).size !== packs.length) throw new Invalid("Each pack must have a different number of calls.");
  return packs.sort((a, b) => a.calls - b.calls);
};

const readAbout = (value: unknown) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > 200) throw new Invalid("about must be at most 200 characters.");
  return value.replace(/[\x00-\x1f\x7f]/g, " ").trim();
};

type Row = {
  name: string; base_url: string; header: string | null; payout_address: string; packs: string; about: string;
  status: ListingStatus; proof_code: string; token_hash: string; created_at: number; verified_at: number | null; updated_at: number;
};

export const createListings = (options: ListingsOptions) => {
  const {
    fee,
    isValidPayAddress,
    proofFetch,
    maxPending = 200,
    pendingTtlMs = 48 * 60 * 60_000,
    maxPerHour = 30,
    now = Date.now,
  } = options;
  const prefix = (options.prefix ?? "/v1/apis").replace(/\/$/, "");
  const feeUnits = parseUnits(fee, PRICE_DECIMALS);
  if (feeUnits < 0n) throw new Error("The listing fee cannot be negative");
  const key = createHash("sha256").update(options.secret).digest();

  const db = new DatabaseSync(options.dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS listings (
      name TEXT PRIMARY KEY,
      base_url TEXT NOT NULL,
      header TEXT,
      payout_address TEXT NOT NULL,
      packs TEXT NOT NULL,
      about TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('pending', 'live', 'paused', 'removed')),
      proof_code TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      verified_at INTEGER,
      updated_at INTEGER NOT NULL
    )
  `);

  const seal = (header: [string, string]) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const sealed = Buffer.concat([cipher.update(JSON.stringify(header), "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), sealed].map(part => part.toString("base64url")).join(".");
  };
  const unseal = (stored: string): [string, string] => {
    const [iv, tag, sealed] = stored.split(".").map(part => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key, iv!);
    decipher.setAuthTag(tag!);
    return JSON.parse(Buffer.concat([decipher.update(sealed!), decipher.final()]).toString("utf8"));
  };

  const fromRow = (row: Row): Listing => ({
    name: row.name,
    base: new URL(row.base_url),
    ...(row.header ? { header: unseal(row.header) } : {}),
    payoutAddress: row.payout_address,
    packs: JSON.parse(row.packs),
    about: row.about,
    status: row.status,
    proofCode: row.proof_code,
    createdAt: row.created_at,
    verifiedAt: row.verified_at,
    updatedAt: row.updated_at,
  });
  const rowOf = (name: string) => db.prepare("SELECT * FROM listings WHERE name = ?").get(name) as Row | undefined;
  const get = (name: string) => {
    const row = rowOf(name);
    return row && fromRow(row);
  };

  /** The row, if the token is the one given out when it was made. */
  const authorised = (name: string, token: string | undefined) => {
    const row = rowOf(name);
    const given = sha(token ?? "");
    const expected = Buffer.from(row?.token_hash ?? "", "hex");
    // Compared even when there is no such listing, so a wrong name and a wrong token look alike.
    const matches = expected.length === given.length && timingSafeEqual(given, expected);
    return row && matches ? row : undefined;
  };
  const unauthorised = fail(401, "unauthorized", "No listing with that name and manage token.");

  const proofOf = (listing: Pick<Listing, "base" | "proofCode">) => ({
    url: `https://${listing.base.host}/.well-known/crackpay.txt`,
    content: `crackpay-verify=${listing.proofCode}`,
  });

  /** What a buyer is charged for each pack: the owner's price and the fee on top. */
  const offerPacks = (listing: Pick<Listing, "packs">) =>
    listing.packs.map(pack => ({
      id: pack.id,
      calls: pack.calls,
      price: formatUnits(parseUnits(pack.price, PRICE_DECIMALS) + feeUnits, PRICE_DECIMALS),
    }));

  const describe = (listing: Listing) => ({
    name: listing.name,
    status: listing.status,
    url: `${prefix}/${listing.name}/`,
    upstream: listing.base.origin + listing.base.pathname.replace(/\/$/, ""),
    hasHeader: listing.header !== undefined,
    payoutAddress: listing.payoutAddress,
    about: listing.about,
    packs: listing.packs.map((pack, index) => ({ calls: pack.calls, yourPrice: pack.price, fee, buyerPays: offerPacks(listing)[index]!.price })),
    ...(listing.status === "pending" ? { proof: proofOf(listing) } : {}),
  });

  const recent: number[] = [];
  const lastVerify = new Map<string, number>();

  return {
    prefix,
    fee,
    get,
    offerPacks,

    /** The listing a path belongs to, and what follows its name. */
    match(pathname: string) {
      if (!pathname.startsWith(prefix + "/")) return undefined;
      const rest = pathname.slice(prefix.length + 1);
      const slash = rest.indexOf("/");
      if (slash < 1) return undefined;
      const listing = get(rest.slice(0, slash));
      return listing && { listing, path: rest.slice(slash + 1) };
    },

    /** The owner's part of a pack's price, in the token's smallest unit: all of it but the fee. */
    ownerAmount(packAmount: bigint, tokenDecimals: number) {
      const amount = packAmount - parseUnits(fee, tokenDecimals);
      return amount > 0n ? amount : undefined;
    },

    /** Live listings, for the public catalog. */
    catalog: () =>
      (db.prepare("SELECT * FROM listings WHERE status = 'live' ORDER BY verified_at").all() as Row[]).map(row => {
        const listing = fromRow(row);
        return {
          name: listing.name,
          about: listing.about,
          path: `${prefix}/${listing.name}/`,
          callsPerRequest: 1,
          upstream: listing.base.origin + listing.base.pathname.replace(/\/$/, ""),
          listedBy: "owner",
          packs: offerPacks(listing).map(pack => ({ calls: pack.calls, price: pack.price })),
        };
      }),

    register(input: unknown): Result {
      const at = now();
      db.prepare("DELETE FROM listings WHERE status = 'pending' AND created_at < ?").run(at - pendingTtlMs);
      const body = (input ?? {}) as Record<string, unknown>;
      try {
        const name = body.name;
        if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]{2,31}$/.test(name)) {
          throw new Invalid("name must be 3 to 32 lower-case letters, digits and dashes.");
        }
        const base = readBase(body.baseUrl);
        const header = readHeader(body.header);
        const packs = readPacks(body.packs);
        const about = readAbout(body.about);
        if (typeof body.payoutAddress !== "string" || !isValidPayAddress(body.payoutAddress.trim())) {
          throw new Invalid("payoutAddress must be the Pay Address of your AnomaPay wallet.");
        }
        if (rowOf(name)) return fail(409, "name_taken", "That name is taken. Pick another.");

        while (recent.length && recent[0]! <= at - 60 * 60_000) recent.shift();
        const pending = (db.prepare("SELECT COUNT(*) AS n FROM listings WHERE status = 'pending'").get() as { n: number }).n;
        if (recent.length >= maxPerHour || pending >= maxPending) {
          return fail(503, "too_many_listings", "Too many new listings just now. Try again later.");
        }
        recent.push(at);

        const token = `cpl_${randomBytes(24).toString("base64url")}`;
        const proofCode = randomBytes(16).toString("hex");
        db.prepare(
          `INSERT INTO listings (name, base_url, header, payout_address, packs, about, status, proof_code, token_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
        ).run(name, base.href, header ? seal(header) : null, body.payoutAddress.trim(), JSON.stringify(packs), about, proofCode, sha(token).toString("hex"), at, at);
        return {
          status: 201,
          body: {
            ...describe(get(name)!),
            manageToken: token,
            next: "Serve the proof's content, as plain text, at the proof's url. Then POST to /v1/listings/<name>/verify with `Authorization: Bearer <manageToken>`. Keep the manage token: it is shown once and it is the only way to change or remove the listing.",
          },
        };
      } catch (error) {
        if (error instanceof Invalid) return fail(400, "invalid_listing", error.message);
        throw error;
      }
    },

    /** Looks for the proof on the owner's domain and, finding it, puts the listing on sale. */
    async verify(name: string, token: string | undefined): Promise<Result> {
      const row = authorised(name, token);
      if (!row) return unauthorised;
      const listing = fromRow(row);
      if (listing.status !== "pending") return { status: 200, body: describe(listing) };
      const at = now();
      if (at - (lastVerify.get(name) ?? 0) < VERIFY_GAP_MS) return fail(429, "too_soon", "Wait a few seconds between tries.");
      lastVerify.set(name, at);

      const proof = proofOf(listing);
      let found = false;
      let seen = "no answer";
      try {
        const response = await proofFetch(proof.url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
        seen = `HTTP ${response.status}`;
        if (response.status === 200) {
          found = (await response.text()).split(/\s+/).includes(proof.content);
          if (!found) seen = "a page without the code";
        }
      } catch {
        // Unreachable, private, or too slow: all the same to the owner.
      }
      if (!found) {
        return { status: 409, body: { error: "proof_not_found", message: `Looked at ${proof.url} and got ${seen}. It must answer 200, without a redirect, with the proof's content in it.`, proof } };
      }
      db.prepare("UPDATE listings SET status = 'live', verified_at = ?, updated_at = ? WHERE name = ? AND status = 'pending'").run(at, at, name);
      lastVerify.delete(name);
      return { status: 200, body: describe(get(name)!) };
    },

    view(name: string, token: string | undefined): Result {
      const row = authorised(name, token);
      return row ? { status: 200, body: describe(fromRow(row)) } : unauthorised;
    },

    /** Changes prices, the description, the key, the payout address, or pauses and resumes. Not the address: that was what was proven. */
    update(name: string, token: string | undefined, input: unknown): Result {
      const row = authorised(name, token);
      if (!row) return unauthorised;
      if (row.status === "removed") return fail(410, "removed", "This listing was removed.");
      const body = (input ?? {}) as Record<string, unknown>;
      try {
        if ("baseUrl" in body || "name" in body) throw new Invalid("A listing's name and address cannot change. Remove it and list again.");
        const packs = "packs" in body ? JSON.stringify(readPacks(body.packs)) : row.packs;
        const about = "about" in body ? readAbout(body.about) : row.about;
        const header = "header" in body ? ((h => (h ? seal(h) : null))(readHeader(body.header))) : row.header;
        let payout = row.payout_address;
        if ("payoutAddress" in body) {
          if (typeof body.payoutAddress !== "string" || !isValidPayAddress(body.payoutAddress.trim())) {
            throw new Invalid("payoutAddress must be the Pay Address of your AnomaPay wallet.");
          }
          payout = body.payoutAddress.trim();
        }
        let status = row.status;
        if ("paused" in body) {
          if (typeof body.paused !== "boolean") throw new Invalid("paused must be true or false.");
          if (row.status === "pending") throw new Invalid("Prove the domain first.");
          status = body.paused ? "paused" : "live";
        }
        db.prepare("UPDATE listings SET packs = ?, about = ?, header = ?, payout_address = ?, status = ?, updated_at = ? WHERE name = ?")
          .run(packs, about, header, payout, status, now(), name);
        return { status: 200, body: describe(get(name)!) };
      } catch (error) {
        if (error instanceof Invalid) return fail(400, "invalid_listing", error.message);
        throw error;
      }
    },

    /**
     * Takes a listing off sale for good. One that was never proven is deleted. One that was on
     * sale is kept, hidden: packs already bought are still served and still paid out, and the
     * name is not given to anyone else. Its key is dropped only when nothing was ever sold.
     */
    remove(name: string, token: string | undefined, sold: boolean): Result {
      const row = authorised(name, token);
      if (!row) return unauthorised;
      if (row.status === "pending" || !sold) db.prepare("DELETE FROM listings WHERE name = ?").run(name);
      else db.prepare("UPDATE listings SET status = 'removed', updated_at = ? WHERE name = ?").run(now(), name);
      return { status: 200, body: { name, status: "removed" } };
    },

    close: () => db.close(),
  };
};

export type Listings = ReturnType<typeof createListings>;
