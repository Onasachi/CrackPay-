/**
 * The pay page: shows one offer and lets the user pay it, either from a passkey wallet in this
 * browser or by copying the details into another AnomaPay wallet. Everything here runs in the
 * browser; the offer arrives in the URL fragment, which is never sent to a server.
 */
import { isValidPayAddress, type UserKeyring } from "@anomaorg/anoma-app-sdk";
import { formatUnits, parseUnits } from "viem";
import { anomaWallet, TransferRejectedError, WalletShortError, type Wallet } from "../../../packages/client/src/wallet.ts";
import { createWallet, PasskeyError, passkeysAvailable, unlockWallet } from "./passkey.ts";

const NETWORK = "bsc";
const SYMBOL = "USDT";
/** Roughly what the network charges for one transfer, for telling the user how much to add. */
const FEE_ESTIMATE = "0.015";
/**
 * Remembers only that a wallet was made in this browser, so the page can offer to open it and not
 * to make another. It is not a key and says nothing about the wallet.
 */
const HAS_WALLET = "crackpay:has-wallet";
const hasWallet = () => {
  try {
    return localStorage.getItem(HAS_WALLET) === "1";
  } catch {
    return false;
  }
};
const rememberWallet = () => {
  try {
    localStorage.setItem(HAS_WALLET, "1");
  } catch {
    // Private browsing: the page simply offers both choices next time.
  }
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (id: string, visible = true) => ($(id).hidden = !visible);
const setText = (id: string, value: string) => ($(id).textContent = value);

type Offer = { payTo: string; amount: string; calls: string; seller: string; expires: number | null };

/** Reads the offer from the fragment. Anything malformed is treated as no offer at all. */
const readOffer = (): Offer | null => {
  const params = new URLSearchParams(location.hash.slice(1));
  const payTo = params.get("to") ?? "";
  const amount = params.get("amount") ?? "";
  if (!payTo && !amount) return null;
  const expires = Date.parse(params.get("expires") ?? "");
  const valid =
    /^\d{1,6}(\.\d{1,18})?$/.test(amount) &&
    Number(amount) > 0 &&
    (params.get("token") ?? SYMBOL) === SYMBOL &&
    (params.get("network") ?? NETWORK) === NETWORK;
  if (!valid) throw new Error("This payment link is not valid. Ask for a new quote.");
  return {
    payTo,
    amount,
    calls: /^\d{1,9}$/.test(params.get("calls") ?? "") ? params.get("calls")! : "",
    seller: (params.get("seller") ?? "").slice(0, 80),
    expires: Number.isNaN(expires) ? null : expires,
  };
};

let offer: Offer | null = null;
let wallet: Wallet | undefined;
let balance = 0n;
let decimals = 18;
let busy = false;
/** A payment has just gone out and the balance on screen is not final yet. */
let settling = false;
let paid = false;
/** The wallet is short of funds: its balance is checked every few seconds until money arrives. */
let watching = false;

const status = (message: string, kind: "" | "error" | "ok" = "") => {
  const el = $("status");
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = !message;
};

const explain = (error: unknown) => {
  if (error instanceof PasskeyError) return error.message;
  if (error instanceof WalletShortError) {
    return balance === 0n
      ? `This wallet holds no ${SYMBOL} yet. Add funds to its Pay Address first.`
      : `This wallet does not hold enough ${SYMBOL} to cover the amount and the network fee.`;
  }
  if (error instanceof TransferRejectedError) return `The network refused the payment, and nothing left your wallet: ${error.message}`;
  console.error(error);
  return "Something went wrong reaching the payment network. Nothing was sent unless a payment was already in progress; check your balance before trying again.";
};

const expired = () => offer?.expires != null && Date.now() >= offer.expires;

const render = () => {
  const open = wallet !== undefined;
  show("locked", !open);
  show("open", open);
  for (const id of ["primary", "secondary", "pay", "send"]) ($(id) as HTMLButtonElement).disabled = busy;
  if (!open) {
    // One clear action: open the wallet if this browser has made one, create one if it has not.
    const known = hasWallet();
    setText("locked-text", known
      ? "Opens with your fingerprint, face or PIN. The key never leaves your device."
      : "Make a wallet that opens with your fingerprint, face or PIN. The key never leaves your device.");
    setText("primary", known ? "Open my wallet" : "Create a wallet");
    setText("secondary", known ? "Create a new wallet instead" : "I already have a wallet");
    return;
  }
  setText("balance", settling ? "…" : formatUnits(balance, decimals));
  setText("balance-unit", settling ? "Updating your balance after the payment" : SYMBOL);
  const price = offer ? parseUnits(offer.amount, decimals) : 0n;
  const payable = offer !== null && !expired() && balance > price;
  show("pay", offer !== null);
  ($("pay") as HTMLButtonElement).disabled = busy || !payable;
  const short = !settling && !paid && (offer !== null ? balance <= price : balance === 0n);
  show("fund", short);
  if (short) {
    const need = offer ? price + parseUnits(FEE_ESTIMATE, decimals) - balance : 0n;
    setText("fund-need", offer ? `Add ${Number(formatUnits(need, decimals)).toFixed(3)} ${SYMBOL} to pay.` : "This wallet is empty.");
    $<HTMLDetailsElement>("address-box").open = true;
  }
  watching = short;
};

const run = async (task: () => Promise<void>) => {
  if (busy) return;
  busy = true;
  render();
  try {
    await task();
  } catch (error) {
    status(explain(error), "error");
  } finally {
    busy = false;
    render();
  }
};

const loadBalance = async () => {
  const asset = await wallet!.asset(NETWORK, SYMBOL);
  decimals = asset.decimals;
  const held = (await wallet!.balances()).find(b => b.symbol === SYMBOL && b.network === NETWORK);
  balance = BigInt(held?.amount ?? "0");
};

const openWallet = async (keyring: UserKeyring) => {
  status("Opening your wallet…");
  wallet = anomaWallet(keyring);
  setText("address", await wallet.payAddress());
  await loadBalance();
  rememberWallet();
  status("");
};

/** Sends `amount` to `payTo` after showing the fee and getting a yes. */
const transfer = async (payTo: string, amount: string, done: string) => {
  if (!isValidPayAddress(payTo)) throw new PasskeyError("That is not a valid Pay Address.");
  status("Pricing the payment…");
  const prepared = await wallet!.prepare({ payTo, amount: parseUnits(amount, decimals), network: NETWORK, symbol: SYMBOL });
  const fee = formatUnits(prepared.fee, decimals);
  if (!window.confirm(`Send ${amount} ${SYMBOL} plus a network fee of ${fee} ${SYMBOL}?\n\nThis cannot be undone.`)) {
    status("Nothing was sent.");
    return false;
  }
  status(`Proving and sending. This takes about ${prepared.etaSeconds ? Math.ceil(prepared.etaSeconds) : 20} seconds; keep this page open.`);
  const expected = balance - parseUnits(amount, decimals) - prepared.fee;
  await prepared.send();
  status(done, "ok");
  // The change comes back as a new note, which the indexer takes a few seconds to show. Until
  // then the wallet reads as empty, so the figure is marked as settling and not shown as zero.
  settling = true;
  void (async () => {
    for (let attempt = 0; attempt < 12 && settling; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 4000));
      await loadBalance().catch(() => undefined);
      if (balance === expected) break;
    }
    settling = false;
    render();
  })();
  return true;
};

const copy = (button: HTMLElement) => {
  const source = $(button.dataset.copy!);
  void navigator.clipboard.writeText(source.textContent ?? "").then(() => {
    const label = button.textContent;
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = label), 1500);
  });
};

const start = () => {
  try {
    offer = readOffer();
    if (offer && !isValidPayAddress(offer.payTo)) throw new Error("This payment link is not valid. Ask for a new quote.");
  } catch (error) {
    offer = null;
    status(error instanceof Error ? error.message : "This payment link is not valid.", "error");
  }
  show("offer", offer !== null);
  show("manual", offer !== null);
  show("no-offer", offer === null);
  if (offer) {
    setText("offer-amount", offer.amount);
    setText("offer-unit", `${SYMBOL}${offer.calls ? ` for ${offer.calls} calls` : ""}${offer.seller ? ` · ${offer.seller}` : ""}`);
    setText("manual-amount", offer.amount);
    setText("manual-address", offer.payTo);
    setText("pay", `Pay ${offer.amount} ${SYMBOL}`);
    const tick = () => {
      if (paid || offer?.expires == null) return;
      const left = Math.max(0, Math.floor((offer.expires - Date.now()) / 1000));
      setText("offer-expiry", left > 0 ? `Offer open for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "This offer has closed. Ask for a new quote before paying.");
      if (left === 0) render();
    };
    tick();
    setInterval(tick, 1000);
  }

  if (!passkeysAvailable()) {
    show("locked", false);
    show("unsupported");
  }
  const open = () => run(async () => openWallet(await unlockWallet()));
  const create = () => run(async () => openWallet(await createWallet()));
  $("primary").addEventListener("click", () => (hasWallet() ? open() : create()));
  $("secondary").addEventListener("click", () => (hasWallet() ? create() : open()));
  // While the wallet is short, look for incoming funds so the user never has to refresh.
  setInterval(() => {
    if (!watching || busy || !wallet || document.hidden) return;
    void loadBalance().then(render, () => undefined);
  }, 8000);
  $("pay").addEventListener("click", () => run(async () => {
    if (expired()) throw new PasskeyError("This offer has closed. Ask for a new quote before paying.");
    if (await transfer(offer!.payTo, offer!.amount, "Paid. Go back to your chat and say you have paid.")) {
      paid = true;
      offer = null;
      setText("offer-expiry", "Paid");
    }
  }));
  $<HTMLFormElement>("send-form").addEventListener("submit", event => {
    event.preventDefault();
    const to = $<HTMLTextAreaElement>("send-to").value.trim();
    const amount = $<HTMLInputElement>("send-amount").value.trim();
    void run(async () => {
      if (!/^\d{1,6}(\.\d{1,18})?$/.test(amount) || Number(amount) <= 0) throw new PasskeyError("Enter an amount, such as 0.5.");
      await transfer(to, amount, "Sent.");
    });
  });
  for (const button of document.querySelectorAll<HTMLElement>("[data-copy]")) button.addEventListener("click", () => copy(button));
  render();
};

start();
