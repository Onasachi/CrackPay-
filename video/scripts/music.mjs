// Makes the music bed with ElevenLabs Music: public/audio/music.mp3. Run: node scripts/music.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const env = new URL("../../.env", here);
const key = process.env.ELEVENLABS_API_KEY ?? (existsSync(env) ? readFileSync(env, "utf8").match(/^ELEVENLABS_API_KEY=(.+)$/m)?.[1]?.trim() : undefined);
if (!key) throw new Error("Set ELEVENLABS_API_KEY.");

const response = await fetch("https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128", {
  method: "POST",
  headers: { "xi-api-key": key, "content-type": "application/json" },
  body: JSON.stringify({
    prompt:
      "Instrumental background music for a confident technology product film. Minimal and modern: a steady soft electronic pulse, warm analogue synth pads, light crisp percussion, a simple rising motif. Calm but driving, 105 bpm, no vocals, no big drops, stays out of the way of a narrator. Builds gently and resolves cleanly at the end.",
    music_length_ms: 170000,
    force_instrumental: true,
  }),
});
if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 400)}`);
writeFileSync(new URL("../public/audio/music.mp3", here), Buffer.from(await response.arrayBuffer()));
console.log("music done");
