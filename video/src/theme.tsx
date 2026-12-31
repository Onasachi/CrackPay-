import React from "react";
import { continueRender, delayRender, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";

/** The brand's dark ground: the same tokens as apps/web/public/styles.css. */
export const c = {
  paper: "#0f0e0c",
  card: "#191714",
  surface: "#25221d",
  ink: "#f1eee7",
  muted: "#cfc8be",
  hair: "#57514a",
  go: "#45e08a",
  goInk: "#06140b",
  money: "#5ee59a",
};

export const sans = '"Archivo", system-ui, sans-serif';
export const mono = '"JetBrains Mono", ui-monospace, monospace';

const fonts = delayRender("fonts");
Promise.all([
  new FontFace("Archivo", `url(${staticFile("fonts/Archivo-Variable.woff2")}) format("woff2")`, { weight: "100 900", stretch: "62% 125%" }).load(),
  new FontFace("JetBrains Mono", `url(${staticFile("fonts/JetBrainsMono-Variable.woff2")}) format("woff2")`, { weight: "100 800" }).load(),
])
  .then(loaded => {
    for (const font of loaded) (document.fonts as unknown as Set<FontFace>).add(font);
    continueRender(fonts);
  })
  .catch(error => {
    throw error;
  });

export const display: React.CSSProperties = {
  fontFamily: sans,
  fontStretch: "125%",
  fontVariationSettings: '"wdth" 125',
  fontWeight: 800,
  letterSpacing: "-0.045em",
  lineHeight: 0.98,
  color: c.ink,
  margin: 0,
};

export const label: React.CSSProperties = {
  fontFamily: mono,
  fontSize: 22,
  fontWeight: 600,
  letterSpacing: "0.1em",
  textTransform: "uppercase",
  color: c.muted,
};

export const body: React.CSSProperties = { fontFamily: sans, fontSize: 36, lineHeight: 1.4, color: c.muted, margin: 0 };

/**
 * How much longer a scene runs than it was first timed for. The narration sets each scene's
 * length, so every delay inside a scene is stretched by this to stay in step with the voice.
 */
export const Pace = React.createContext(1);

/** The frame as the scene was first timed, before the narration stretched it. */
export const useSceneFrame = () => useCurrentFrame() / React.useContext(Pace);

/** 0 to 1, starting `delay` frames into the scene. */
export const useEnter = (delay = 0, damping = 200) => {
  const frame = useCurrentFrame();
  const pace = React.useContext(Pace);
  const { fps } = useVideoConfig();
  return spring({ frame: frame - delay * pace, fps, config: { damping } });
};

export const Rise: React.FC<{ delay?: number; by?: number; style?: React.CSSProperties; children: React.ReactNode }> = ({ delay = 0, by = 28, style, children }) => {
  const t = useEnter(delay);
  return <div style={{ opacity: t, transform: `translateY(${(1 - t) * by}px)`, ...style }}>{children}</div>;
};

export const Mark: React.FC<{ size: number; color?: string; gap?: number }> = ({ size, color = c.ink, gap = 0 }) => (
  <svg viewBox="-8 -2 49 38" style={{ height: size, width: (size * 49) / 38, overflow: "visible" }}>
    <path fill={color} transform={`translate(${-gap} 0)`} d="M7 0H18L12 15L19 17.5L13 32H7A7 7 0 0 1 0 25V7A7 7 0 0 1 7 0Z" />
    <path fill={color} transform={`translate(${0.9 + gap} 1.4)`} d="M21.5 0H25A7 7 0 0 1 32 7V25A7 7 0 0 1 25 32H16.5L22.5 17.5L15.5 15Z" />
  </svg>
);

/** One scene: the ground, a running footer, and a short fade at each end. */
export const Scene: React.FC<{ index: number; total: number; name: string; children: React.ReactNode; bare?: boolean }> = ({ index, total, name, children, bare }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const opacity = interpolate(frame, [0, 10, durationInFrames - 10, durationInFrames], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", inset: 0, background: c.paper, opacity }}>
      <div style={{ position: "absolute", inset: bare ? "96px 120px" : "96px 120px 132px", display: "flex" }}>{children}</div>
      {!bare && (
        <div style={{ position: "absolute", left: 120, right: 120, bottom: 52, display: "flex", alignItems: "center", gap: 14, borderTop: `2px solid ${c.hair}`, paddingTop: 22 }}>
          <Mark size={26} />
          <span style={{ ...display, fontSize: 24 }}>CrackPay</span>
          <span style={{ ...label, fontSize: 18, marginLeft: "auto" }}>{name}</span>
          <span style={{ ...label, fontSize: 18, color: c.ink, marginLeft: 28 }}>
            {String(index).padStart(2, "0")} / {String(total).padStart(2, "0")}
          </span>
        </div>
      )}
    </div>
  );
};

export const Card: React.FC<{ style?: React.CSSProperties; children: React.ReactNode }> = ({ style, children }) => (
  <div style={{ background: c.card, border: `2px solid ${c.ink}`, borderRadius: 10, boxShadow: `6px 6px 0 ${c.ink}`, padding: "30px 34px", ...style }}>{children}</div>
);
