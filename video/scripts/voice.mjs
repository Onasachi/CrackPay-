// Makes the voiceover with ElevenLabs: one mp3 per scene in public/audio. The key is read from
// ELEVENLABS_API_KEY, or from the .env file at the repository root. Run: node scripts/voice.mjs [scene…]
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const env = new URL("../../.env", here);
const key = process.env.ELEVENLABS_API_KEY ?? (existsSync(env) ? readFileSync(env, "utf8").match(/^ELEVENLABS_API_KEY=(.+)$/m)?.[1]?.trim() : undefined);
if (!key) throw new Error("Set ELEVENLABS_API_KEY.");

const VOICE = process.env.ELEVENLABS_VOICE ?? "JBFqnCBsd6RMkjVDRZzb"; // "George", a stock narrator voice
const lines = JSON.parse(readFileSync(new URL("narration.json", here), "utf8"));
const wanted = process.argv.slice(2);

for (const [scene, text] of Object.entries(lines)) {
  if (wanted.length && !wanted.includes(scene)) continue;
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_128`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ text, model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15, speed: 1.02 } }),
  });
  if (!response.ok) throw new Error(`${scene}: ${response.status} ${(await response.text()).slice(0, 300)}`);
  writeFileSync(new URL(`../public/audio/${scene}.mp3`, here), Buffer.from(await response.arrayBuffer()));
  console.log(`${scene} done`);
}
