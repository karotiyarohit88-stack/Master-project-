import { GoogleGenAI } from '@google/genai';
import { resolveActiveSecretsForOwner } from '../secrets.ts';
import { assertOwnerEmergencyHaltClear } from './emergencyHalt.ts';
import { writeOwnerAuditLog } from './ownerAudit.ts';
import { registerAgentTaskHandler, type AgentTaskHandler } from '../agentTaskWorkerRuntime.ts';
import { assertMediaPipelineReady, synthesizeAndAssembleVoiceover } from './mediaPipeline.ts';
import { checkpointRunwayTask } from '../agentTaskWorker.ts';

type JsonObject = Record<string, any>;
const RUNWAY_VERSION = '2024-11-06';
const MAX_YOUTUBE_BYTES = 64 * 1024 * 1024;

function parseSecret(value: string | undefined): JsonObject {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { accessToken: value };
  } catch { return { accessToken: value }; }
}
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Task cancelled.'));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('Task cancelled.')); }, { once: true });
  });
}
async function audit(task: any, action: string, status: 'success'|'error'|'warning'|'info', details: string) {
  await writeOwnerAuditLog(task.tenant_owner_id, task.tenant_id, {
    category: task.payload?.module === 'marketing_video' ? 'video' : task.payload?.module === 'post_automation' ? 'publishing' : 'autopilot',
    action, status, details
  });
}
async function fetchJson(url: string, init: RequestInit, signal: AbortSignal) {
  const response = await fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  const data = await response.json().catch(() => ({})) as JsonObject;
  if (!response.ok) {
    const providerCode = Number(data?.error?.code);
    if ([401,403].includes(response.status) || [10,200].includes(providerCode)) throw new Error('setup_required: Provider credentials or account publishing permissions were rejected.');
    throw new Error('Provider request failed with HTTP ' + response.status);
  }
  return data;
}

const customerAutoPilotHandler: AgentTaskHandler = async (task, { signal }) => {
  const payload = task.payload || {};
  const isPlan = payload.module === 'customer_autopilot' && payload.action === 'create_customer_plan';
  const isGuide = payload.module === 'customer_autopilot_guide' && payload.action === 'generate_helper_guide';
  if (task.task_type !== 'automation' || payload.source !== 'phase4_active_services' ||
      (!isPlan && !isGuide) || payload.provider !== 'gemini') {
    throw new Error('Unsupported customer Auto-Pilot task.');
  }
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const secrets = await resolveActiveSecretsForOwner(task.tenant_owner_id, task.tenant_id);
  if (!secrets.gemini) throw new Error('Owner-scoped encrypted Gemini secret is required.');
  const ai = new GoogleGenAI({ apiKey: secrets.gemini });
  const response = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
    contents: [{
      role: 'user',
      parts: [{ text: [
        isGuide ? "Create a concise Helper Auto-Pilot Guide for the user request. Return JSON with title, explanation, numbered steps, requiredConnections, safetyChecks, and when to ask the Owner." : "Create a safe, actionable customer-support work plan.",
        'Return valid JSON. For a plan, include summary and steps. Each step must include action, requiredApproval, and externalImpact.',
        'Do not claim that messages were sent, accounts changed, or external work completed.',
        'Any external-impact step must require a separate explicit Tenant Owner approval.',
        'Customer request:', String(task.original_prompt).slice(0, 8000)
      ].join('\n') }]
    }],
    config: { responseMimeType: 'application/json', temperature: 0.2 }
  });
  if (signal.aborted) throw new Error('Task cancelled.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const text = response.text || '';
  let plan: JsonObject;
  try { plan = JSON.parse(text); } catch { throw new Error('Gemini did not return a valid structured action plan.'); }
  if (isPlan && (!Array.isArray(plan.steps) || plan.steps.length > 20)) throw new Error('Gemini action plan failed schema validation.');
  if (isGuide && (!Array.isArray(plan.steps) || plan.steps.length > 30)) throw new Error('Gemini helper guide failed schema validation.');
  await audit(task, isGuide ? 'Helper Auto-Pilot Guide generated' : 'Customer Auto-Pilot plan generated', 'success', 'Gemini returned a validated guide/plan; no external action was executed.');
  return { provider: 'gemini', action: isGuide ? 'helper_guide' : 'customer_plan', result: plan, externalActionsExecuted: false, completedAt: new Date().toISOString() };
};

const marketingVideoHandler: AgentTaskHandler = async (task, { signal, workerId }) => {
  const payload = task.payload || {};
  if (task.task_type !== 'media_generation' || payload.source !== 'phase4_active_services' ||
      payload.module !== 'marketing_video' || payload.action !== 'text_to_video' || payload.provider !== 'runway') {
    throw new Error('Unsupported marketing video task.');
  }
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const secrets = await resolveActiveSecretsForOwner(task.tenant_owner_id, task.tenant_id);
  if (!secrets.video) throw new Error('setup_required: Owner-scoped encrypted Runway API secret is required.');
  await assertMediaPipelineReady({ elevenLabsKey: secrets.elevenlabs, storageSecret: secrets.media_storage, signal });
  let taskId = typeof task.execution_state?.runwayTaskId === 'string' ? task.execution_state.runwayTaskId : '';
  if (!taskId) {
    if (task.execution_state?.runwaySubmissionState === 'submitting') {
      throw new Error('PROVIDER_SUBMISSION_UNCERTAIN: Runway may have accepted the request; automatic resubmission is blocked.');
    }
    const checkpointed = await checkpointRunwayTask({
      taskId: task.id, tenantId: task.tenant_id, workerId, state: 'submitting'
    });
    if (!checkpointed) throw new Error('Could not persist the Runway submission safety checkpoint.');
    await audit(task, 'Runway video generation dispatch started', 'info', 'Owner-approved Runway request is being sent after a durable no-duplicate checkpoint.');
    const started = await fetchJson('https://api.dev.runwayml.com/v1/text_to_video', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + secrets.video,
        'Content-Type': 'application/json',
        'X-Runway-Version': RUNWAY_VERSION
      },
      body: JSON.stringify({
        model: 'seedance2_5',
        promptText: String(task.original_prompt).slice(0, 5000),
        ratio: payload.aspectRatio === '9:16' ? '720:1280' : payload.aspectRatio === '1:1' ? '1024:1024' : '1280:720',
        duration: Math.min(Math.max(Number(payload.duration) || 5, 5), 10)
      })
    }, signal);
    taskId = typeof started.id === 'string' ? started.id : '';
    if (!taskId) throw new Error('Runway did not return a task ID; automatic resubmission is blocked.');
    const saved = await checkpointRunwayTask({
      taskId: task.id, tenantId: task.tenant_id, workerId, state: 'submitted', providerTaskId: taskId
    });
    if (!saved) throw new Error('Runway accepted the request but its task ID could not be checkpointed; automatic resubmission is blocked.');
  } else {
    await audit(task, 'Runway generation resumed', 'info', 'Resuming the existing Owner-approved provider task; no new Runway generation request will be submitted.');
  }
  let auditPersisted = true;
  try { await audit(task, 'Runway video generation submitted', 'success', 'Provider accepted a generation task; output verification is pending.'); }
  catch { auditPersisted = false; }
  for (let attempt = 0; attempt < 120; attempt++) {
    if (signal.aborted) throw new Error('Task cancelled.');
    await wait(5000, signal);
    try { await assertOwnerEmergencyHaltClear(task.tenant_owner_id); }
    catch (haltError) {
      // Cancellation is a safety-reducing action and remains allowed while halted.
      try { await fetch('https://api.dev.runwayml.com/v1/tasks/' + encodeURIComponent(taskId), {
        method: 'DELETE', headers: { Authorization: 'Bearer ' + secrets.video, 'X-Runway-Version': RUNWAY_VERSION },
        signal: AbortSignal.timeout(10_000)
      }); } catch { /* provider cancellation failure remains visible through the failed task */ }
      throw haltError;
    }
    const state = await fetchJson('https://api.dev.runwayml.com/v1/tasks/' + encodeURIComponent(taskId), {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + secrets.video, 'X-Runway-Version': RUNWAY_VERSION }
    }, signal);
    if (state.status === 'FAILED' || state.status === 'CANCELLED') throw new Error('Runway generation failed.');
    if (state.status === 'SUCCEEDED') {
      const output = Array.isArray(state.output) ? state.output[0] : undefined;
      if (typeof output !== 'string' || !output.startsWith('https://')) throw new Error('Runway completed without a valid HTTPS output.');
      await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
      const media = await synthesizeAndAssembleVoiceover({
        videoUrl: output,
        text: String(payload.voiceoverText || task.original_prompt).slice(0, 5000),
        voiceId: typeof payload.voiceId === 'string' ? payload.voiceId : undefined,
        elevenLabsKey: secrets.elevenlabs,
        storageSecret: secrets.media_storage,
        signal
      });
      try { await audit(task, 'Marketing video voiceover assembled and stored', 'success', 'ElevenLabs synthesis, FFmpeg assembly and durable media upload were confirmed.'); }
      catch { auditPersisted = false; }
      return { provider: 'runway', voiceProvider: 'elevenlabs', providerTaskId: taskId, status: 'completed', outputUrl: media.outputUrl, durableStorage: media.durable, videoAssetVerified: media.videoAssetVerified, sha256: media.sha256, bytes: media.bytes, auditPersisted };
    }
  }
  throw new Error('Runway generation exceeded the worker polling window; provider task may still be running.');
};

function approvedMetaAsset(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('A public media asset URL is required.');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !(url.hostname === 'storage.googleapis.com' || url.hostname.endsWith('.cloudfront.net') || url.hostname.endsWith('.googleusercontent.com'))) {
    throw new Error('Media asset host is not on the approved HTTPS media host allowlist.');
  }
  return url.toString();
}
async function publishFacebookPage(task: any, signal: AbortSignal, secrets: Record<string,string>) {
  const config = parseSecret(secrets.meta_graph);
  const pageId = String(task.payload?.pageId || config.pageId || '');
  const pageToken = String(config.pageAccessToken || config.accessToken || '');
  if (!/^\d{5,32}$/.test(pageId) || !pageToken) throw new Error('setup_required: Encrypted Meta Page ID and Page access token are required.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const caption = String(task.payload?.caption || task.original_prompt).slice(0, 5000);
  const imageUrl = task.payload?.imageUrl ? approvedMetaAsset(task.payload.imageUrl) : '';
  const videoUrl = task.payload?.videoUrl ? approvedMetaAsset(task.payload.videoUrl) : '';
  if (!imageUrl && !videoUrl) {
    const textPost = await fetchJson('https://graph.facebook.com/v27.0/' + pageId + '/feed', { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({ message:caption, access_token:pageToken }) }, signal);
    if (typeof textPost.id !== 'string' || !textPost.id) throw new Error('Meta did not confirm a Page post ID.');
    return { provider:'meta_graph', externalPostId:textPost.id, status:'published', mediaType:'text' };
  }
  const endpoint = imageUrl ? 'photos' : 'videos';
  const body = new URLSearchParams({
    [imageUrl ? 'url' : 'file_url']: imageUrl || videoUrl,
    [imageUrl ? 'caption' : 'description']: caption,
    access_token: pageToken
  });
  const result = await fetchJson('https://graph.facebook.com/v27.0/' + pageId + '/' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body
  }, signal);
  if (typeof result.id !== 'string' || !result.id) throw new Error('Meta did not confirm a Page media post ID.');
  return { provider: 'meta_graph', externalPostId: result.id, status: 'published', mediaType: imageUrl ? 'image' : 'video' };
}
async function publishInstagramMedia(task: any, signal: AbortSignal, secrets: Record<string,string>) {
  const config = parseSecret(secrets.meta_graph);
  const instagramUserId = String(config.instagramUserId || '');
  const accessToken = String(config.pageAccessToken || config.accessToken || '');
  if (!/^\d{5,32}$/.test(instagramUserId) || !accessToken) throw new Error('setup_required: Configure Instagram Business account ID and linked Page access token in Owner Secret Manager.');
  const imageUrl = task.payload?.imageUrl ? approvedMetaAsset(task.payload.imageUrl) : '';
  const videoUrl = task.payload?.videoUrl ? approvedMetaAsset(task.payload.videoUrl) : '';
  if (!imageUrl && !videoUrl) throw new Error('setup_required: Instagram publishing requires a public approved imageUrl or videoUrl asset.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const isVideo = Boolean(videoUrl);
  const caption = String(task.payload?.caption || task.original_prompt).slice(0, 2200);
  const params = new URLSearchParams({
    access_token: accessToken, caption,
    ...(isVideo ? { media_type: 'REELS', video_url: videoUrl } : { image_url: imageUrl })
  });
  const container = await fetchJson('https://graph.facebook.com/v27.0/' + instagramUserId + '/media', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: params
  }, signal);
  if (typeof container.id !== 'string' || !container.id) throw new Error('Meta did not confirm an Instagram media container ID.');
  let ready = false;
  for (let attempt=0; attempt<24; attempt++) {
    await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
    const status = await fetchJson('https://graph.facebook.com/v27.0/' + encodeURIComponent(container.id) + '?fields=status_code&access_token=' + encodeURIComponent(accessToken), { method:'GET' }, signal);
    if (status.status_code === 'FINISHED') { ready = true; break; }
    if (status.status_code === 'ERROR' || status.status_code === 'EXPIRED') throw new Error('Instagram media container failed before publication.');
    await wait(5000, signal);
  }
  if (!ready) throw new Error('Instagram media container did not become publishable within the polling window.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const published = await fetchJson('https://graph.facebook.com/v27.0/' + instagramUserId + '/media_publish', {
    method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({ creation_id:container.id, access_token:accessToken })
  }, signal);
  if (typeof published.id !== 'string' || !published.id) throw new Error('Meta did not confirm Instagram publication ID.');
  return { provider:'meta_graph', externalPostId:published.id, status:'published', mediaType:isVideo?'reel':'image' };
}

async function publishYouTube(task: any, signal: AbortSignal, secrets: Record<string,string>) {
  const config = parseSecret(secrets.youtube_data || secrets.youtube);
  let accessToken = String(config.accessToken || '');
  if (!accessToken && config.refreshToken && process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET) {
    const refresh = await fetchJson('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_OAUTH_CLIENT_ID,
        client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
        refresh_token: String(config.refreshToken),
        grant_type: 'refresh_token'
      })
    }, signal);
    accessToken = String(refresh.access_token || '');
  }
  if (!accessToken) throw new Error('Encrypted YouTube OAuth access token or refresh token is required.');
  const videoUrl = String(task.payload?.videoUrl || '');
  let parsed: URL;
  try { parsed = new URL(videoUrl); } catch { throw new Error('A valid video asset URL is required.'); }
  const allowedHost = parsed.protocol === 'https:' &&
    (parsed.hostname === 'storage.googleapis.com' || parsed.hostname.endsWith('.cloudfront.net') || parsed.hostname.endsWith('.googleusercontent.com'));
  if (!allowedHost || parsed.username || parsed.password) throw new Error('Video asset host is not on the approved media host allowlist.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const media = await fetch(videoUrl, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
  if (!media.ok || !media.body) throw new Error('Approved video asset could not be fetched.');
  const length = Number(media.headers.get('content-length') || 0);
  const type = media.headers.get('content-type') || '';
  if (!length || length > MAX_YOUTUBE_BYTES || !type.startsWith('video/')) throw new Error('YouTube upload asset must be a known-size video no larger than 64 MB.');
  const reader = media.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    if (signal.aborted) throw new Error('Task cancelled.');
    const chunk = await reader.read();
    if (chunk.done) break;
    received += chunk.value.byteLength;
    if (received > MAX_YOUTUBE_BYTES) { await reader.cancel(); throw new Error('Video asset exceeds the 64 MB upload limit.'); }
    chunks.push(chunk.value);
  }
  const bytes = Buffer.concat(chunks.map(chunk => Buffer.from(chunk)));
  if (bytes.byteLength !== length || bytes.byteLength > MAX_YOUTUBE_BYTES) throw new Error('Video asset size verification failed.');
  const metadata = {
    snippet: { title: String(task.payload?.title || task.original_prompt).slice(0, 100), description: String(task.payload?.description || task.original_prompt).slice(0, 5000), categoryId: '22' },
    status: { privacyStatus: ['private','unlisted','public'].includes(task.payload?.privacyStatus) ? task.payload.privacyStatus : 'private' }
  };
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const session = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', signal,
    headers: {
      Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json',
      'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(bytes.byteLength)
    },
    body: JSON.stringify(metadata)
  });
  const uploadUrl = session.headers.get('location');
  if (!session.ok || !uploadUrl) throw new Error('YouTube did not create a resumable upload session.');
  const parsedUpload = new URL(uploadUrl);
  if (parsedUpload.protocol !== 'https:' || parsedUpload.hostname !== 'www.googleapis.com') throw new Error('YouTube returned an unsafe upload session URL.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const uploaded = await fetch(uploadUrl, {
    method: 'PUT', signal,
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': type, 'Content-Length': String(bytes.byteLength) },
    body: bytes
  });
  const result = await uploaded.json().catch(() => ({})) as Record<string, any>;
  if (uploaded.status !== 201 || typeof result.id !== 'string') throw new Error('YouTube did not confirm the video upload.');
  return { provider: 'youtube_data', externalPostId: result.id, watchUrl: 'https://www.youtube.com/watch?v=' + result.id, status: 'published', privacyStatus: metadata.status.privacyStatus };
}

const postAutomationHandler: AgentTaskHandler = async (task, { signal }) => {
  const payload = task.payload || {};
  if (task.task_type !== 'integration' || payload.source !== 'phase4_active_services' ||
      payload.module !== 'post_automation' || payload.action !== 'publish_post') throw new Error('Unsupported post automation task.');
  await assertOwnerEmergencyHaltClear(task.tenant_owner_id);
  const secrets = await resolveActiveSecretsForOwner(task.tenant_owner_id, task.tenant_id);
  await audit(task, 'Social publishing dispatch started', 'info', 'Owner-approved social publishing request is being sent to the selected provider.');
  let result: JsonObject;
  if (payload.platform === 'facebook_page' && payload.provider === 'meta_graph') {
    result = await publishFacebookPage(task, signal, secrets);
  } else if (payload.platform === 'instagram' && payload.provider === 'meta_graph') {
    result = await publishInstagramMedia(task, signal, secrets);
  } else if (payload.platform === 'youtube' && payload.provider === 'youtube_data') {
    // YouTube uses its dedicated encrypted youtube_data secret; no provider fallback is allowed.
    result = await publishYouTube(task, signal, secrets);
  } else {
    throw new Error('Unknown social platform/provider pair is blocked.');
  }
  let auditPersisted = true;
  try { await audit(task, 'Social post published', 'success', 'External provider confirmed publication ID: ' + result.externalPostId); }
  catch { auditPersisted = false; }
  return { ...result, auditPersisted };
};

registerAgentTaskHandler('automation', customerAutoPilotHandler);
registerAgentTaskHandler('media_generation', marketingVideoHandler);
registerAgentTaskHandler('integration', postAutomationHandler);
