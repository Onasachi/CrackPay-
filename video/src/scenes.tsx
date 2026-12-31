import React from "react";
import { Img, interpolate, staticFile } from "remotion";
import { body, c, Card, display, label, Mark, mono, Rise, sans, Scene, useEnter, useSceneFrame } from "./theme";

const TOTAL = 13;
const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

const Column: React.FC<{ style?: React.CSSProperties; children: React.ReactNode }> = ({ style, children }) => (
  <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", ...style }}>{children}</div>
);

const Step: React.FC<{ n: string; delay: number; title: string; text?: string }> = ({ n, delay, title, text }) => (
  <Rise delay={delay} style={{ display: "flex", gap: 26, alignItems: "baseline", padding: "22px 0", borderTop: `2px solid ${c.hair}` }}>
    <span style={{ ...label, color: c.ink, width: 44, flexShrink: 0 }}>{n}</span>
    <div>
      <div style={{ fontFamily: sans, fontSize: 38, fontWeight: 700, color: c.ink, lineHeight: 1.2 }}>{title}</div>
      {text && <div style={{ ...body, fontSize: 28, marginTop: 6 }}>{text}</div>}
    </div>
  </Rise>
);

/** 1. The mark closes along its crack, then the name. */
export const Title: React.FC = () => {
  const close = useEnter(6, 14);
  const flash = useEnter(20);
  return (
    <Scene index={1} total={TOTAL} name="" bare>
      <Column style={{ flex: 1, alignItems: "center", textAlign: "center" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 36 }}>
          <Mark size={150} gap={(1 - close) * 26} />
          <Rise delay={16} by={0}>
            <h1 style={{ ...display, fontSize: 176 }}>CrackPay</h1>
          </Rise>
        </div>
        <div style={{ height: 4, width: flash * 760, background: c.go, margin: "44px 0 40px" }} />
        <Rise delay={30}>
          <p style={{ ...body, fontSize: 50, color: c.ink, fontWeight: 600 }}>The private payment gateway for APIs.</p>
        </Rise>
        <Rise delay={44} style={{ marginTop: 34 }}>
          <span style={label}>Built on AnomaPay · BNB Smart Chain</span>
        </Rise>
      </Column>
    </Scene>
  );
};

/** 2. Why this is needed. */
export const Problem: React.FC = () => (
  <Scene index={2} total={TOTAL} name="The problem">
    <Column style={{ flex: 1.05, paddingRight: 80 }}>
      <Rise>
        <span style={label}>The problem</span>
      </Rise>
      <Rise delay={6}>
        <h2 style={{ ...display, fontSize: 108, marginTop: 26 }}>
          Agents need to pay for APIs. Nothing fits.
        </h2>
      </Rise>
    </Column>
    <Column style={{ flex: 0.95 }}>
      <Step n="01" delay={30} title="Cards and accounts are made for people" text="An agent can't fill in a checkout or pass a sign-up." />
      <Step n="02" delay={58} title="Public chains show everything" text="What an agent buys, from whom, and how often: its strategy, in the open." />
      <Step n="03" delay={86} title="Sellers have to build the billing" text="Keys, plans, invoices, before the first call is sold." />
    </Column>
  </Scene>
);

/** 3. The mechanism, in one row. */
const Node: React.FC<{ delay: number; tag: string; title: string; text: string; go?: boolean }> = ({ delay, tag, title, text, go }) => {
  const t = useEnter(delay);
  return (
    <div style={{ flex: 1, opacity: t, transform: `translateY(${(1 - t) * 30}px)` }}>
      <Card style={{ height: 300, background: go ? c.go : c.card, display: "flex", flexDirection: "column" }}>
        <span style={{ ...label, color: go ? c.goInk : c.muted }}>{tag}</span>
        <div style={{ ...display, fontSize: 46, color: go ? c.goInk : c.ink, marginTop: 20, lineHeight: 1.05 }}>{title}</div>
        <div style={{ ...body, fontSize: 26, color: go ? c.goInk : c.muted, marginTop: "auto" }}>{text}</div>
      </Card>
    </div>
  );
};

export const How: React.FC = () => {
  const frame = useSceneFrame();
  const line = interpolate(frame, [30, 130], [0, 1], clamp);
  return (
    <Scene index={3} total={TOTAL} name="How it works">
      <Column style={{ flex: 1 }}>
        <Rise>
          <span style={label}>How it works</span>
        </Rise>
        <Rise delay={6}>
          <h2 style={{ ...display, fontSize: 92, marginTop: 24, maxWidth: 1500 }}>One private payment buys a pack of calls.</h2>
        </Rise>
        <div style={{ position: "relative", marginTop: 64 }}>
          <div style={{ position: "absolute", left: 0, top: 150, height: 4, width: `${line * 100}%`, background: c.ink }} />
          <div style={{ position: "relative", display: "flex", gap: 44 }}>
            <Node delay={28} tag="Step 1" title="Agent calls the API" text="An ordinary HTTP request." />
            <Node delay={56} tag="Step 2" title="402: here is the price" text="The API answers with an offer." />
            <Node delay={84} tag="Step 3" title="Shielded payment" text="USDT through AnomaPay's shielded pool." go />
            <Node delay={112} tag="Step 4" title="A pack of calls" text="Every call after takes 0.3 s." />
          </div>
        </div>
        <Rise delay={150} style={{ marginTop: 50 }}>
          <span style={{ ...label, color: c.ink }}>Shown on-chain: no buyer, no seller, no amount</span>
        </Rise>
      </Column>
    </Scene>
  );
};

/** 4. Selling: the live listings page. */
const Browser: React.FC<{ url: string; children: React.ReactNode; height: number }> = ({ url, children, height }) => (
  <div style={{ border: `2px solid ${c.ink}`, borderRadius: 12, boxShadow: `8px 8px 0 ${c.ink}`, overflow: "hidden", background: c.paper }}>
    <div style={{ height: 54, background: c.surface, borderBottom: `2px solid ${c.ink}`, display: "flex", alignItems: "center", padding: "0 20px", gap: 10 }}>
      {[0, 1, 2].map(i => (
        <div key={i} style={{ width: 13, height: 13, borderRadius: 7, background: c.hair }} />
      ))}
      <div style={{ fontFamily: mono, fontSize: 19, color: c.muted, marginLeft: 18 }}>{url}</div>
    </div>
    <div style={{ height, overflow: "hidden", position: "relative" }}>{children}</div>
  </div>
);

export const Sell: React.FC = () => {
  const frame = useSceneFrame();
  const scroll = interpolate(frame, [70, 180], [0, 420], { ...clamp, easing: t => t * t * (3 - 2 * t) });
  return (
    <Scene index={6} total={TOTAL} name="Sell">
      <Column style={{ flex: 1, paddingRight: 70 }}>
        <Rise>
          <span style={label}>For API owners</span>
        </Rise>
        <Rise delay={6}>
          <h2 style={{ ...display, fontSize: 96, margin: "24px 0 36px" }}>List your API. Change nothing.</h2>
        </Rise>
        <Step n="01" delay={36} title="Its address, a price, your wallet" />
        <Step n="02" delay={64} title="Prove the domain with one text file" />
        <Step n="03" delay={92} title="On sale. Paid a minute after each sale" />
      </Column>
      <Column style={{ width: 800 }}>
        <Rise delay={20} by={40}>
          <Browser url="crackpay.xyz/apis.html" height={620}>
            <Img src={staticFile("shots/apis.png")} style={{ width: "100%", display: "block", transformOrigin: "50% 0", transform: `translateY(${-scroll}px) scale(1.12)` }} />
          </Browser>
          <div style={{ ...label, fontSize: 18, marginTop: 26 }}>Screen capture of the live site · 31 Dec 2026</div>
        </Rise>
      </Column>
    </Scene>
  );
};

/** 5. Buying: the real chat on a phone. */
export const Buy: React.FC = () => (
  <Scene index={5} total={TOTAL} name="Buy">
    <Column style={{ width: 520, alignItems: "center" }}>
      <Rise delay={10} by={40}>
        <div style={{ width: 372, border: `3px solid ${c.ink}`, borderRadius: 44, overflow: "hidden", boxShadow: `8px 8px 0 ${c.ink}`, background: "#000" }}>
          <Img src={staticFile("shots/phone-chat.jpg")} style={{ width: "100%", display: "block" }} />
        </div>
      </Rise>
    </Column>
    <Column style={{ flex: 1, paddingLeft: 90 }}>
      <Rise>
        <span style={label}>For buyers</span>
      </Rise>
      <Rise delay={6}>
        <h2 style={{ ...display, fontSize: 96, margin: "24px 0 36px" }}>Pay from inside your assistant.</h2>
      </Rise>
      <Step n="01" delay={40} title="Add one connector" text="https://crackpay.xyz/mcp" />
      <Step n="02" delay={70} title="Ask for an API, get a pay link" />
      <Step n="03" delay={100} title="Pay with a passkey" text="No app to install. No seed phrase." />
      <Step n="04" delay={130} title="The call goes through" />
      <Rise delay={160} style={{ marginTop: 26 }}>
        <span style={{ ...label, fontSize: 18 }}>Left: a real session in Claude on a phone · 31 Dec 2026</span>
      </Rise>
    </Column>
  </Scene>
);

/** 6. The first real sale through a listing, to the last decimal. */
const PARTS = [
  { name: "To the API's owner", amount: 0.05, digits: 2, note: "Their price, whole", go: true, fill: c.go },
  { name: "To the gateway", amount: 0.085502, digits: 6, note: "The 0.1 fee, less the network fee", go: false, fill: c.ink },
  { name: "Network fee", amount: 0.014498, digits: 6, note: "Paid to AnomaPay's network", go: false, fill: c.hair },
];
const swatch = (part: (typeof PARTS)[number]) => part.fill;

export const Payout: React.FC = () => {
  const frame = useSceneFrame();
  const split = interpolate(frame, [70, 120], [0, 1], { ...clamp, easing: t => 1 - (1 - t) ** 3 });
  const count = interpolate(frame, [80, 150], [0, 1], { ...clamp, easing: t => 1 - (1 - t) ** 3 });
  return (
    <Scene index={7} total={TOTAL} name="Payout">
      <Column style={{ flex: 1 }}>
        <Rise>
          <span style={label}>Run on mainnet · 31 Dec 2026 · real funds</span>
        </Rise>
        <Rise delay={6}>
          <h2 style={{ ...display, fontSize: 92, marginTop: 24 }}>The owner is paid. Nobody presses a button.</h2>
        </Rise>
        <Rise delay={36} style={{ marginTop: 54 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 22 }}>
            <span style={{ ...display, fontSize: 120, fontStretch: "112%", fontVariationSettings: '"wdth" 112' }}>0.15</span>
            <span style={{ ...body, color: c.ink }}>USDT paid by the buyer for 5 calls</span>
          </div>
        </Rise>
        <div style={{ display: "flex", marginTop: 30, height: 64, gap: split * 14 }}>
          {PARTS.map(part => (
            <div key={part.name} style={{ flex: part.amount * 1000, background: swatch(part), border: `2px solid ${c.ink}`, borderRadius: split * 8 }} />
          ))}
        </div>
        <div style={{ display: "flex", marginTop: 34, gap: 40, opacity: split }}>
          {PARTS.map(part => (
            <div key={part.name} style={{ flex: 1 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <div style={{ width: 20, height: 20, background: swatch(part), border: `2px solid ${c.ink}`, borderRadius: 4 }} />
                <span style={{ ...label, fontSize: 19, color: part.go ? c.money : c.muted }}>{part.name}</span>
              </div>
              <div style={{ ...display, fontSize: 64, fontStretch: "112%", fontVariationSettings: '"wdth" 112', color: part.go ? c.money : c.ink, marginTop: 12, fontVariantNumeric: "tabular-nums" }}>
                {(part.amount * count).toFixed(part.digits)}
              </div>
              <div style={{ ...body, fontSize: 25, marginTop: 8 }}>{part.note}</div>
            </div>
          ))}
        </div>
        <Rise delay={170} style={{ marginTop: 40 }}>
          <span style={{ ...label, color: c.ink }}>One shielded transfer, two receivers, about two minutes after payment</span>
        </Rise>
      </Column>
    </Scene>
  );
};

/** 7. Who holds what. */
const Holder: React.FC<{ delay: number; who: string; title: string; text: string }> = ({ delay, who, title, text }) => (
  <Rise delay={delay} style={{ flex: 1 }}>
    <Card style={{ height: 330, display: "flex", flexDirection: "column" }}>
      <span style={label}>{who}</span>
      <div style={{ ...display, fontSize: 48, marginTop: 20, lineHeight: 1.05 }}>{title}</div>
      <div style={{ ...body, fontSize: 28, marginTop: "auto" }}>{text}</div>
    </Card>
  </Rise>
);

export const Custody: React.FC = () => (
  <Scene index={12} total={TOTAL} name="Custody">
    <Column style={{ flex: 1 }}>
      <Rise>
        <span style={label}>Custody</span>
      </Rise>
      <Rise delay={6}>
        <h2 style={{ ...display, fontSize: 100, marginTop: 24 }}>Keys stay with their owners.</h2>
      </Rise>
      <div style={{ display: "flex", gap: 44, marginTop: 60 }}>
        <Holder delay={34} who="The buyer" title="A passkey wallet" text="The key never leaves the buyer's device." />
        <Holder delay={62} who="The seller" title="A cold treasury" text="Takings are swept to a wallet whose key is not on the server." />
        <Holder delay={90} who="The connector" title="No keys at all" text="It quotes and relays. It cannot spend." />
      </div>
      <Rise delay={130} style={{ marginTop: 44 }}>
        <p style={{ ...body, fontSize: 28, maxWidth: 1500 }}>
          The one exception: for an API listed by its owner, the gateway holds each payment for about a minute before forwarding the owner's part.
        </p>
      </Rise>
    </Column>
  </Scene>
);

/** 8. Where to find it. */
export const Close: React.FC = () => {
  const bar = useEnter(20);
  return (
    <Scene index={13} total={TOTAL} name="" bare>
      <Column style={{ flex: 1, alignItems: "center", textAlign: "center" }}>
        <Rise>
          <Mark size={110} />
        </Rise>
        <Rise delay={8}>
          <h2 style={{ ...display, fontSize: 150, marginTop: 30 }}>crackpay.xyz</h2>
        </Rise>
        <div style={{ height: 4, width: bar * 620, background: c.go, margin: "40px 0" }} />
        <Rise delay={30}>
          <p style={{ ...body, fontSize: 44, color: c.ink, fontWeight: 600 }}>Live on BNB Smart Chain mainnet.</p>
        </Rise>
        <Rise delay={46} style={{ marginTop: 30 }}>
          <span style={{ fontFamily: mono, fontSize: 30, color: c.ink, border: `2px solid ${c.ink}`, borderRadius: 8, padding: "14px 24px", background: c.card }}>
            connector: https://crackpay.xyz/mcp
          </span>
        </Rise>
        <Rise delay={64} style={{ marginTop: 56 }}>
          <span style={label}>Cracked Studios · BNB Privacy Hackathon · AnomaPay track</span>
        </Rise>
      </Column>
    </Scene>
  );
};

/** The live gateway's own answer, typed out. */
const COMMAND = "curl -i https://crackpay.xyz/v1/apis/remesso/agent-card";
const ANSWER: [string, string?][] = [
  ["HTTP/2 402", "status"],
  ['www-authenticate: CrackPay realm="crackpay-demo-api"'],
  [""],
  ["{"],
  ['  "error": "payment_required",'],
  ['  "offer": {'],
  ['    "scheme": "anoma-shielded-prepaid",', "hot"],
  ['    "seller": "remesso (via CrackPay)",'],
  ['    "network": "bsc",'],
  ['    "token": { "symbol": "USDT" },'],
  ['    "payTo": "4daCzqAbGr…fsctw5",', "hot"],
  ['    "packs": [{ "calls": 5, "price": "0.15" }]', "hot"],
  ["  }"],
  ["}"],
];

export const Live: React.FC = () => {
  const frame = useSceneFrame();
  const typed = Math.floor(interpolate(frame, [18, 62], [0, COMMAND.length], clamp));
  const lines = Math.floor(interpolate(frame, [74, 130], [0, ANSWER.length], clamp));
  return (
    <Scene index={4} total={TOTAL} name="Live">
      <Column style={{ width: 1000 }}>
        <div style={{ border: `2px solid ${c.ink}`, borderRadius: 12, boxShadow: `8px 8px 0 ${c.ink}`, background: c.card, overflow: "hidden" }}>
          <div style={{ height: 50, background: c.surface, borderBottom: `2px solid ${c.ink}`, display: "flex", alignItems: "center", padding: "0 20px", gap: 10 }}>
            {[0, 1, 2].map(i => (
              <div key={i} style={{ width: 13, height: 13, borderRadius: 7, background: c.hair }} />
            ))}
            <span style={{ ...label, fontSize: 16, marginLeft: 14 }}>Terminal</span>
          </div>
          <div style={{ padding: "26px 30px", fontFamily: mono, fontSize: 25, lineHeight: 1.55, color: c.ink, height: 660 }}>
            <div>
              <span style={{ color: c.money }}>$ </span>
              {COMMAND.slice(0, typed)}
              {typed < COMMAND.length && <span style={{ background: c.ink, color: c.ink }}>_</span>}
            </div>
            {ANSWER.slice(0, lines).map(([text, kind], i) => (
              <div key={i} style={{ whiteSpace: "pre", color: kind === "status" ? c.go : kind === "hot" ? c.ink : c.muted, fontWeight: kind ? 700 : 400, marginTop: i === 0 ? 14 : 0 }}>
                {text || " "}
              </div>
            ))}
          </div>
        </div>
        <div style={{ ...label, fontSize: 18, marginTop: 26 }}>The live gateway's answer · 31 Dec 2026 · shortened</div>
      </Column>
      <Column style={{ flex: 1, paddingLeft: 80 }}>
        <Rise>
          <span style={label}>Live demo</span>
        </Rise>
        <Rise delay={6}>
          <h2 style={{ ...display, fontSize: 84, margin: "24px 0 30px" }}>Ask without paying. Get a price.</h2>
        </Rise>
        <Step n="01" delay={110} title="Plain HTTP 402" text="Any client or agent can read it." />
        <Step n="02" delay={140} title="A fresh shielded address" text="One per purchase, never reused." />
        <Step n="03" delay={170} title="Settled by AnomaPay" text="USDT on BNB Smart Chain." />
      </Column>
    </Scene>
  );
};

/** Paywalling your own server: the README's own sample. */
const CODE: [string, boolean?][] = [
  ["const verifier = createVerifier({ masterSeed });"],
  ["const paywall = createPaywall({"],
  ['  seller: "my-api",'],
  ["  verifier,"],
  ['  store: new SqliteSessionStore("sessions.sqlite"),'],
  ['  packs: [{ id: "starter", calls: 25, price: "0.25" }],'],
  ["});"],
  ['app.use("/v1/*", paywall.hono());', true],
];

export const Code: React.FC = () => {
  const frame = useSceneFrame();
  const shown = Math.floor(interpolate(frame, [24, 90], [0, CODE.length], clamp));
  return (
    <Scene index={8} total={TOTAL} name="Build">
      <Column style={{ flex: 0.8, paddingRight: 70 }}>
        <Rise>
          <span style={label}>For developers</span>
        </Rise>
        <Rise delay={6}>
          <h2 style={{ ...display, fontSize: 92, margin: "24px 0 30px" }}>Or paywall your own server.</h2>
        </Rise>
        <Rise delay={100}>
          <p style={body}>One middleware. Your keys stay on your server, and takings sweep to a cold wallet by themselves.</p>
        </Rise>
      </Column>
      <Column style={{ flex: 1.2 }}>
        <Rise delay={14} by={40}>
          <Card style={{ padding: "34px 38px" }}>
            <div style={{ ...label, fontSize: 18, marginBottom: 20 }}>server.ts</div>
            <div style={{ fontFamily: mono, fontSize: 26, lineHeight: 1.6, height: 340 }}>
              {CODE.slice(0, shown).map(([text, go], i) => (
                <div key={i} style={{ whiteSpace: "pre", color: go ? c.goInk : c.ink, background: go ? c.go : "transparent", fontWeight: go ? 700 : 400, padding: go ? "2px 10px" : 0, margin: go ? "10px -10px 0" : 0, borderRadius: 6 }}>
                  {text}
                </div>
              ))}
            </div>
          </Card>
        </Rise>
      </Column>
    </Scene>
  );
};

/** What has actually been run, with dates. */
const Run: React.FC<{ delay: number; date: string; title: string; rows: [string, string, boolean?][] }> = ({ delay, date, title, rows }) => (
  <Rise delay={delay} style={{ flex: 1 }}>
    <Card style={{ height: 470, display: "flex", flexDirection: "column" }}>
      <span style={label}>{date}</span>
      <div style={{ ...display, fontSize: 42, marginTop: 18, lineHeight: 1.08, minHeight: 92 }}>{title}</div>
      <div style={{ marginTop: "auto" }}>
        {rows.map(([name, value, go]) => (
          <div key={name} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16, borderTop: `2px solid ${c.hair}`, padding: "14px 0" }}>
            <span style={{ ...body, fontSize: 25 }}>{name}</span>
            <span style={{ fontFamily: sans, fontSize: 27, fontWeight: 700, color: go ? c.money : c.ink, whiteSpace: "nowrap" }}>{value}</span>
          </div>
        ))}
      </div>
    </Card>
  </Rise>
);

export const Proof: React.FC = () => (
  <Scene index={9} total={TOTAL} name="Proof">
    <Column style={{ flex: 1 }}>
      <Rise>
        <span style={label}>Proof</span>
      </Rise>
      <Rise delay={6}>
        <h2 style={{ ...display, fontSize: 100, marginTop: 24 }}>Three runs. Mainnet. Real money.</h2>
      </Rise>
      <div style={{ display: "flex", gap: 40, marginTop: 50 }}>
        <Run delay={34} date="28 Dec 2026" title="An agent buys a pack" rows={[["Paid once, for 25 calls", "0.25 USDT"], ["First call, paying", "41 s"], ["Every call after", "0.3 s"], ["Swept to the cold treasury", "0.2368", true]]} />
        <Run delay={70} date="30 Dec 2026" title="A person pays from a phone" rows={[["Wallet", "Passkey"], ["Bought through", "Claude"], ["Seed phrase", "None"], ["Call answered", "Yes", true]]} />
        <Run delay={106} date="31 Dec 2026" title="An owner lists, sells, is paid" rows={[["Domain proved", "remesso.xyz"], ["Paid by the buyer", "0.15 USDT"], ["Owner's code changed", "None"], ["Reached the owner", "0.05", true]]} />
      </div>
      <Rise delay={170} style={{ marginTop: 40 }}>
        <span style={{ ...label, color: c.ink }}>Nothing in this video is mocked or simulated</span>
      </Rise>
    </Column>
  </Scene>
);

/** Why this matters to AnomaPay itself. */
const Reason: React.FC<{ delay: number; n: string; title: string; text: string }> = ({ delay, n, title, text }) => (
  <Rise delay={delay} style={{ width: "calc(50% - 22px)" }}>
    <Card style={{ height: 232, display: "flex", gap: 26 }}>
      <span style={{ ...display, fontSize: 60, color: c.go, fontStretch: "112%", fontVariationSettings: '"wdth" 112' }}>{n}</span>
      <div>
        <div style={{ ...display, fontSize: 38, lineHeight: 1.1 }}>{title}</div>
        <div style={{ ...body, fontSize: 27, marginTop: 14 }}>{text}</div>
      </div>
    </Card>
  </Rise>
);

export const WhyAnoma: React.FC = () => (
  <Scene index={10} total={TOTAL} name="For AnomaPay">
    <Column style={{ flex: 1 }}>
      <Rise>
        <span style={label}>What this gives AnomaPay</span>
      </Rise>
      <Rise delay={6}>
        <h2 style={{ ...display, fontSize: 88, marginTop: 24 }}>A reason to use the shielded pool every day.</h2>
      </Rise>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 44, marginTop: 46 }}>
        <Reason delay={36} n="1" title="Privacy that is needed" text="An agent's payment history is its strategy. Here it is never drawn." />
        <Reason delay={70} n="2" title="Repeat volume" text="Every pack sold is a shielded transfer. Every payout is another." />
        <Reason delay={104} n="3" title="New receivers, no code" text="One form and one text file turn any API owner into an AnomaPay receiver." />
        <Reason delay={138} n="4" title="New payers, no seed phrase" text="A passkey wallet in the browser. Nothing to install, nothing to write down." />
      </div>
      <Rise delay={190} style={{ marginTop: 36 }}>
        <span style={{ ...label, color: c.ink }}>Built on the Anoma App SDK: headless keyrings · passkey wallets · two-receiver transfers</span>
      </Rise>
    </Column>
  </Scene>
);

/** What exists today. */
const SHIPPED = [
  ["Paywall", "Middleware for Hono and Express"],
  ["Client", "Pays offers within spending caps"],
  ["MCP server", "An agent wallet on your own machine"],
  ["Connector", "crackpay.xyz/mcp, holds no keys"],
  ["API gateway", "Owners list an API with no code"],
  ["Passkey wallet", "In the browser, nothing to install"],
  ["Cold treasury", "Takings swept off the server"],
  ["Docs", "crackpay.xyz/docs"],
];

export const Shipped: React.FC = () => (
  <Scene index={11} total={TOTAL} name="Shipped">
    <Column style={{ flex: 1 }}>
      <Rise>
        <span style={label}>What exists today</span>
      </Rise>
      <Rise delay={6}>
        <h2 style={{ ...display, fontSize: 100, marginTop: 24 }}>Shipped, not sketched.</h2>
      </Rise>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 28, marginTop: 50 }}>
        {SHIPPED.map(([title, text], i) => (
          <Rise key={title} delay={30 + i * 12} style={{ width: "calc(25% - 21px)" }}>
            <div style={{ border: `2px solid ${c.ink}`, borderRadius: 10, background: c.card, padding: "24px 26px", height: 170 }}>
              <div style={{ ...display, fontSize: 34 }}>{title}</div>
              <div style={{ ...body, fontSize: 25, marginTop: 14 }}>{text}</div>
            </div>
          </Rise>
        ))}
      </div>
      <Rise delay={150} style={{ marginTop: 44, display: "flex", gap: 60 }}>
        {[["96", "automated tests"], ["3", "runs on mainnet"], ["Public", "code on GitHub"]].map(([figure, what]) => (
          <div key={what} style={{ display: "flex", alignItems: "baseline", gap: 16 }}>
            <span style={{ ...display, fontSize: 72, color: c.go, fontStretch: "112%", fontVariationSettings: '"wdth" 112' }}>{figure}</span>
            <span style={{ ...body, color: c.ink }}>{what}</span>
          </div>
        ))}
      </Rise>
    </Column>
  </Scene>
);
