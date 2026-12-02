import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type StorageConfig = { putUrl?: string; publicUrl?: string; contentType?: string };
const MAX_INPUT_BYTES = 180 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 200 * 1024 * 1024;

function safeHttps(value: unknown, allowRunway = false): URL | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null;
    if (!(url.hostname === 'storage.googleapis.com' || url.hostname.endsWith('.cloudfront.net') ||
      url.hostname.endsWith('.googleusercontent.com') || (allowRunway && (url.hostname === 'runwayml.com' || url.hostname.endsWith('.runwayml.com'))))) return null;
    return url;
  } catch { return null; }
}
async function runFfmpeg(args: string[], signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args, { stdio: ['ignore','ignore','pipe'] });
    let stderr = '';
    child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
    const abort = () => child.kill('SIGKILL');
    signal.addEventListener('abort', abort, { once: true });
    child.once('error', () => { signal.removeEventListener('abort', abort); reject(new Error('setup_required: FFmpeg is unavailable; configure the server FFmpeg binary.')); });
    child.once('close', code => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) return reject(new Error('Media assembly was cancelled.'));
      if (code !== 0) return reject(new Error('FFmpeg media assembly failed: ' + stderr.slice(-500)));
      resolve();
    });
  });
}
async function readBounded(response: Response, max: number): Promise<Buffer> {
  if (response.status === 401 || response.status === 403) throw new Error('setup_required: Media asset or storage credentials/permissions were rejected.');
  if (!response.ok || !response.body) throw new Error('Media asset could not be fetched.');
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > max) throw new Error('Media asset exceeds the configured size limit.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > max) { await reader.cancel(); throw new Error('Media asset exceeds the configured size limit.'); }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks.map(part => Buffer.from(part)));
}

export async function synthesizeAndAssembleVoiceover(input: {
  videoUrl: string; text: string; voiceId?: string; elevenLabsKey?: string;
  storageSecret?: string; signal: AbortSignal;
}): Promise<{ status: 'completed'; durable: true; outputUrl: string; bytes: number }> {
  if (!input.elevenLabsKey) throw new Error('setup_required: Add the ElevenLabs API credential in Owner Secret Manager.');
  let storage: StorageConfig;
  try { storage = JSON.parse(input.storageSecret || '{}') as StorageConfig; }
  catch { throw new Error('setup_required: media_storage secret must contain a presigned PUT URL and public HTTPS URL.'); }
  const putUrl = safeHttps(storage.putUrl);
  const publicUrl = safeHttps(storage.publicUrl);
  if (!putUrl || !publicUrl) throw new Error('setup_required: Configure media_storage with a valid HTTPS presigned PUT URL and public URL.');
  const videoUrl = safeHttps(input.videoUrl, true);
  if (!videoUrl) throw new Error('Media source URL is outside the approved HTTPS media-host allowlist.');
  const text = input.text.trim();
  if (!text || text.length > 5000) throw new Error('Voiceover text must contain 1–5000 characters.');
  const voiceId = (input.voiceId || 'EXAVITQu4vr4xnSDxMaL').trim();
  if (!/^[A-Za-z0-9_-]{5,64}$/.test(voiceId)) throw new Error('Invalid ElevenLabs voice ID.');
  const temp = await mkdtemp(join(tmpdir(), 'master-project-media-'));
  try {
    const [videoResponse, audioResponse] = await Promise.all([
      fetch(videoUrl, { redirect: 'manual', signal: AbortSignal.any([input.signal, AbortSignal.timeout(60000)]) }),
      fetch('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voiceId), {
        method: 'POST', signal: AbortSignal.any([input.signal, AbortSignal.timeout(60000)]),
        headers: { 'xi-api-key': input.elevenLabsKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5', voice_settings: { stability: 0.5, similarity_boost: 0.75 } })
      })
    ]);
    const [video, audio] = await Promise.all([readBounded(videoResponse, MAX_INPUT_BYTES), readBounded(audioResponse, 20 * 1024 * 1024)]);
    if (!videoResponse.headers.get('content-type')?.startsWith('video/')) throw new Error('Source asset is not a video.');
    if (!audioResponse.headers.get('content-type')?.startsWith('audio/')) throw new Error('ElevenLabs did not return audio content.');
    const source = join(temp, 'source.mp4'), voice = join(temp, 'voice.mp3'), output = join(temp, 'assembled.mp4');
    await Promise.all([writeFile(source, video), writeFile(voice, audio)]);
    await runFfmpeg(['-nostdin','-y','-i',source,'-i',voice,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-shortest','-movflags','+faststart',output], input.signal);
    const assembled = await readFile(output);
    if (!assembled.length || assembled.length > MAX_OUTPUT_BYTES) throw new Error('Assembled video is empty or exceeds 200 MB.');
    if (input.signal.aborted) throw new Error('Media assembly was cancelled.');
    const upload = await fetch(putUrl, {
      method: 'PUT', redirect: 'manual', signal: AbortSignal.any([input.signal, AbortSignal.timeout(120000)]),
      headers: { 'Content-Type': storage.contentType || 'video/mp4' }, body: assembled
    });
    if (!upload.ok) throw new Error('Durable media storage rejected the assembled video (HTTP ' + upload.status + ').');
    return { status: 'completed', durable: true, outputUrl: publicUrl.toString(), bytes: assembled.length };
  } finally { await rm(temp, { recursive: true, force: true }).catch(() => undefined); }
}
