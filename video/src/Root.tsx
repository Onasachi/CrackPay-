import React from "react";
import { Audio, Composition, interpolate, Sequence, Series, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { Buy, Close, Code, Custody, How, Live, Payout, Problem, Proof, Sell, Shipped, Title, WhyAnoma } from "./scenes";
import { c, Pace } from "./theme";

const FPS = 30;
/**
 * Each scene: its narration file, how long it holds in seconds (the narration plus a breath), and
 * the length its animation was first timed for.
 */
const SCENES: [React.FC, string, number, number][] = [
  [Title, "title", 5, 4.5],
  [Problem, "problem", 14, 8],
  [How, "how", 17.5, 9],
  [Live, "live", 14, 10],
  [Buy, "buy", 13, 10],
  [Sell, "sell", 10, 9],
  [Payout, "payout", 14.5, 10],
  [Code, "code", 10, 7],
  [Proof, "proof", 16, 11],
  [WhyAnoma, "why", 19, 11],
  [Shipped, "shipped", 17, 9],
  [Custody, "custody", 9.5, 8],
  [Close, "close", 6.5, 6],
];
const frames = (seconds: number) => Math.round(seconds * FPS);
const VOICE_STARTS = 12;

const Music: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const volume = interpolate(frame, [0, 30, durationInFrames - 75, durationInFrames], [0, 0.11, 0.11, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return <Audio src={staticFile("audio/music.mp3")} volume={volume} />;
};

const Demo: React.FC = () => (
  <div style={{ position: "absolute", inset: 0, background: c.paper }}>
    <Music />
    <Series>
      {SCENES.map(([Component, voice, seconds, timedFor], i) => (
        <Series.Sequence key={i} durationInFrames={frames(seconds)}>
          <Pace.Provider value={seconds / timedFor}>
            <Component />
          </Pace.Provider>
          <Sequence from={VOICE_STARTS}>
            <Audio src={staticFile(`audio/${voice}.mp3`)} />
          </Sequence>
        </Series.Sequence>
      ))}
    </Series>
  </div>
);

export const Root: React.FC = () => (
  <Composition id="Demo" component={Demo} width={1920} height={1080} fps={FPS} durationInFrames={SCENES.reduce((sum, [, , s]) => sum + frames(s), 0)} />
);
