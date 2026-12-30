/**
 * A GET to a host somebody else named, for the connector when it is open to any seller.
 *
 * The connector runs beside other services on a private network, so a caller must not be able to
 * point it at one of them. The address is checked at the moment of connecting, on the very lookup
 * the socket uses, so a name that answers with a public address once and a private one the next
 * time gets nowhere. Redirects are not followed, and an answer past the size limit is dropped.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const MAX_BYTES = 1_000_000;

const blocked = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(network, bits, "ipv4");
}
for (const [network, bits] of [
  ["::", 127], // unspecified and loopback
  ["64:ff9b::", 96], // NAT64: an IPv4 address in disguise
  ["2001::", 32], // Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: an IPv4 address in disguise
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(network, bits, "ipv6");
}

/** True for an address on the public internet. IPv4-mapped IPv6 is judged by its IPv4 address. */
export const isPublicAddress = (address: string) => {
  const family = isIP(address);
  if (family === 0) return false;
  return !blocked.check(address, family === 6 ? "ipv6" : "ipv4");
};

export class PrivateAddressError extends Error {
  constructor(hostname: string) {
    super(`${hostname} does not resolve to a public address`);
    this.name = "PrivateAddressError";
  }
}

/** A DNS lookup that fails unless every address the name has is public. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, found) => {
    const addresses = found as LookupAddress[] | undefined;
    if (error) return callback(error, "", 0);
    if (!addresses?.length || addresses.some(entry => !isPublicAddress(entry.address))) {
      return callback(new PrivateAddressError(hostname), "", 0);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** Shaped like `fetch`, for the two things the connector uses: headers and an abort signal. */
export const publicFetch = ((input: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const outgoing = request(
      String(input),
      {
        method: "GET",
        headers: Object.fromEntries(new Headers(init?.headers)),
        lookup: publicLookup,
        agent: false,
        signal: init?.signal ?? undefined,
      },
      incoming => {
        const chunks: Buffer[] = [];
        let size = 0;
        incoming.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) return void outgoing.destroy(new Error("The answer is too large."));
          chunks.push(chunk);
        });
        incoming.on("error", reject);
        incoming.on("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) {
            try {
              for (const item of Array.isArray(value) ? value : [value ?? ""]) headers.append(name, item);
            } catch {
              // A header the Headers class will not hold is one the connector does not read.
            }
          }
          const status = incoming.statusCode ?? 502;
          const bodiless = status < 200 || status === 204 || status === 205 || status === 304;
          try {
            resolve(new Response(bodiless ? null : Buffer.concat(chunks), { status: bodiless && status < 200 ? 502 : status, headers }));
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    outgoing.on("error", reject);
    outgoing.end();
  })) as typeof fetch;
