import React, { useState, useEffect } from 'react';
import { 
  Share2, 
  ShieldCheck, 
  CheckCircle2, 
  AlertTriangle, 
  Clock, 
  Send, 
  Sparkles, 
  RefreshCw, 
  ExternalLink,
  Lock,
  Layers,
  Check,
  Eye
} from 'lucide-react';
import { PublishingPost } from '../types';
import { getCsrfHeaders } from '../utils/csrf';
import { PageState } from './PageState';

export const PublishingCenter: React.FC = () => {
  const [queue, setQueue] = useState<PublishingPost[]>([]);
  const [selectedPostId, setSelectedPostId] = useState<string>('');
  const [isApproving, setIsApproving] = useState<boolean>(false);
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [newTopic, setNewTopic] = useState<string>('');
  const [newPlatform, setNewPlatform] = useState<'facebook_page' | 'instagram' | 'youtube'>('facebook_page');
  const [newVideoUrl, setNewVideoUrl] = useState<string>('');
  const [newImageUrl, setNewImageUrl] = useState<string>('');
  const [notification, setNotification] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [isReviewingGate, setIsReviewingGate] = useState<boolean>(false);

  const fetchQueue = async () => {
    try {
      const res = await fetch('/api/phase4/actions');
      if (res.ok) {
        const data = await res.json();
        const items = (data.actions || []).filter((item: any) => item.type === 'post_automation').map((item: any) => ({
          id: item.id,
          topic: item.prompt || 'Social post',
          platform: item.platform || 'facebook_page',
          caption: item.prompt || '',
          hashtags: [],
          status: item.status === 'completed' ? 'published' : item.status === 'queued' || item.status === 'running' ? 'approved' : item.status === 'failed' ? 'failed' : 'waiting_approval',
          createdAt: item.createdAt,
          publishedAt: item.completedAt,
          externalPostId: item.result?.externalPostId
        }));
        setQueue(items);
        if (!selectedPostId && items.length > 0) setSelectedPostId(items[0].id);
      }
    } catch (e) {
      console.warn('Failed to load publishing queue:', e);
    }
  };

  useEffect(() => {
    fetchQueue();
    const interval = setInterval(() => { fetchQueue(); }, 4000);
    return () => clearInterval(interval);
  }, []);

  const selectedPost = queue.find(p => p.id === selectedPostId) || queue[0] || null;

  // Create a durable social-publishing task. The DB trigger creates the unified Owner approval.
  const handlePreparePost = async () => {
    if (!newTopic.trim()) return;
    try {
      const res = await fetch('/api/phase4/post-automation/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders(), 'Idempotency-Key': 'social-' + crypto.randomUUID() },
        body: JSON.stringify({ prompt: newTopic.trim(), summary: newTopic.trim(), platform: newPlatform, ...(newVideoUrl.trim() ? { videoUrl: newVideoUrl.trim() } : {}), ...(newImageUrl.trim() ? { imageUrl: newImageUrl.trim() } : {}), privacyStatus: 'private' })
      });
      const data = await res.json();
      if (!res.ok) {
        setNotification({ type: 'error', text: data.error || 'Post request could not be queued.' });
        return;
      }
      setNewTopic(''); setNewVideoUrl(''); setNewImageUrl('');
      setNotification({ type: 'success', text: `Task ${data.task.id} saved. Tenant Owner approval is required before publishing.` });
      await fetchQueue();
      setSelectedPostId(data.task.id);
    } catch {
      setNotification({ type: 'error', text: 'Post request failed before it could be queued.' });
    }
  };

  // Owner decisions are recorded by the unified, single-use approval gateway.
  const handleApprove = async (taskId: string) => {
    setIsApproving(true);
    setNotification(null);
    try {
      const listResponse = await fetch('/api/approval-requests');
      const listData = listResponse.ok ? await listResponse.json() : null;
      const approval = (listData?.approvals || []).find((item: any) => item.task_id === taskId && item.status === 'pending');
      if (!approval) {
        setNotification({ type: 'error', text: 'Pending Owner approval was not found. Refresh the queue.' });
        return;
      }
      const res = await fetch('/api/approval-requests/' + approval.approval_id + '/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok) {
        setNotification({ type: 'error', text: data.error || 'Owner approval was rejected by the security gateway.' });
        return;
      }
      setNotification({ type: 'success', text: 'Owner approval recorded. The background worker will publish and report the verified provider result.' });
      await fetchQueue();
    } catch {
      setNotification({ type: 'error', text: 'Approval request failed.' });
    } finally { setIsApproving(false); }
  };

  // Publishing is dispatched by the worker immediately after the single-use Owner approval.
  const handlePublish = async (_taskId: string) => {
    setIsPublishing(true);
    try {
      await fetchQueue();
      setNotification({ type: 'warning', text: 'Status refreshed. Publishing runs only in the approved background worker; no second publish request is sent.' });
    } finally { setIsPublishing(false); }
  };

  return (
    <div className="flex-1 flex flex-col h-full max-w-5xl w-full mx-auto p-2.5 sm:p-4 overflow-y-auto min-w-0">
      {/* Top Banner */}
      <div className="bg-white border border-emerald-100 rounded-2xl p-4 sm:p-5 shadow-2xs mb-4 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center flex-shrink-0">
              <Share2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-slate-900 truncate">Publishing Workflow & Approval Gate</h2>
              <p className="text-xs text-slate-500 truncate">
                Multi-platform distribution with mandatory human operator authorization before publishing
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-1.5 font-bold">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-600" />
              <span>Human Approval Enforced</span>
            </span>
            <button
              type="button"
              onClick={fetchQueue}
              className="p-2 rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200 text-xs transition-colors cursor-pointer"
              title="Refresh queue"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3">
          <h4 className="text-xs font-bold text-slate-900">Per-Post Human Approval Required</h4>
          <p className="text-[11px] text-slate-700 mt-1">Automatic publishing is disabled. Every external post must be individually approved by the authenticated Tenant Owner and confirmed by the configured provider.</p>
        </div>

        {/* Notification feedback */}
        {notification && (
          <div className={`mt-3 p-2.5 rounded-xl text-xs flex items-center gap-2 ${
            notification.type === 'success' ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' :
            notification.type === 'warning' ? 'bg-amber-50 border border-amber-200 text-amber-900' :
            'bg-amber-50 border border-amber-200 text-amber-900'
          }`}>
            {notification.type === 'success' ? <CheckCircle2 className="w-4 h-4 flex-shrink-0" /> : <AlertTriangle className="w-4 h-4 flex-shrink-0" />}
            <span className="truncate">{notification.text}</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
        {/* Left Column: Post Drafts List (5 cols) */}
        <div className="lg:col-span-5 space-y-4 min-w-0">
          {/* Quick Draft Creator */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs space-y-2.5 min-w-0">
            <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
              Prepare New Social Post
            </h4>
            <div className="flex gap-2">
              <input
                type="text"
                value={newTopic}
                onChange={(e) => setNewTopic(e.target.value)}
                placeholder="Topic for post caption & hashtags..."
                className="flex-1 text-xs px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:border-emerald-500 focus:outline-none min-w-0"
              />
              <select
                value={newPlatform}
                onChange={(e: any) => setNewPlatform(e.target.value)}
                className="text-xs px-2 py-2 rounded-xl border border-slate-200 bg-slate-50 font-medium cursor-pointer"
              >
                <option value="facebook_page">Facebook Page</option>
                <option value="instagram">Instagram Business</option>
                <option value="youtube">YouTube</option>
              </select>
            </div>
            {newPlatform !== 'youtube' && (
              <>
                <input type="url" value={newImageUrl} onChange={(e: any) => setNewImageUrl(e.target.value)} placeholder="Optional approved public image URL" className="w-full text-xs px-3 py-2 rounded-xl border border-slate-200 bg-slate-50" />
                <input type="url" value={newVideoUrl} onChange={(e: any) => setNewVideoUrl(e.target.value)} placeholder="Optional approved public video URL" className="w-full text-xs px-3 py-2 rounded-xl border border-slate-200 bg-slate-50" />
              </>
            )}
            {newPlatform === 'youtube' && (
              <input
                type="url"
                value={newVideoUrl}
                onChange={(e: any) => setNewVideoUrl(e.target.value)}
                placeholder="Verified video URL (approved storage)"
                className="w-full text-xs px-3 py-2 rounded-xl border border-slate-200 bg-slate-50"
              />
            )}
            <button
              type="button"
              onClick={handlePreparePost}
              disabled={!newTopic.trim() || (newPlatform === 'youtube' && !newVideoUrl.trim()) || (newPlatform === 'instagram' && !newImageUrl.trim() && !newVideoUrl.trim())}
              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer disabled:opacity-50"
            >
              Prepare Post Draft
            </button>
          </div>

          {/* Queue List */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-2xs space-y-3 min-w-0">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-emerald-600" />
                Publishing Queue ({queue.length})
              </h4>
              <span className="text-[10px] text-slate-400 font-mono">Select to review</span>
            </div>

            {queue.length === 0 ? <PageState state="empty" title="Publishing queue is empty" detail="Approved and prepared posts will appear here for review." /> : (
              <div className="space-y-2">
                {queue.map((post) => (
                  <div
                    key={post.id}
                    onClick={() => setSelectedPostId(post.id)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      selectedPost?.id === post.id
                        ? 'border-emerald-500 bg-emerald-50/50 shadow-2xs'
                        : 'border-slate-200 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5 min-w-0">
                      <span className="text-xs font-bold text-slate-900 truncate flex-1">{post.topic}</span>
                      <span className={`text-[9px] uppercase font-mono px-2 py-0.5 rounded-full font-bold flex-shrink-0 ${
                        post.status === 'published' ? 'bg-emerald-100 text-emerald-800' :
                        post.status === 'approved' ? 'bg-blue-100 text-blue-800' :
                        post.status === 'waiting_approval' ? 'bg-amber-100 text-amber-900' :
                        'bg-slate-100 text-slate-700'
                      }`}>
                        {post.status.replace('_', ' ')}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1">
                      <span className="capitalize font-medium text-emerald-800">{post.platform}</span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {new Date(post.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Review & Approval Gate (7 cols) */}
        <div className="lg:col-span-7 space-y-4 min-w-0">
          {selectedPost ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-2xs space-y-4 min-w-0">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3 min-w-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900 truncate">{selectedPost.topic}</h3>
                    <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">
                      {selectedPost.platform}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">Post ID: {selectedPost.id}</p>
                </div>
              </div>

              {/* Social Card Preview */}
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">Platform Preview Card</span>
                  <span className="text-[10px] font-mono text-emerald-800 bg-emerald-100/60 px-1.5 py-0.2 rounded">
                    Aspect: 9:16 / 16:9
                  </span>
                </div>

                {/* Video asset preview if present */}
                {selectedPost.videoUrl && (
                  <div className="rounded-xl overflow-hidden bg-black aspect-video flex items-center justify-center">
                    <video
                      controls
                      poster={selectedPost.thumbnailUrl}
                      src={selectedPost.videoUrl}
                      className="w-full h-full object-contain"
                    />
                  </div>
                )}

                {/* Caption text */}
                <div className="space-y-1">
                  <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-line bg-white p-3 rounded-xl border border-slate-200">
                    {selectedPost.caption}
                  </p>
                </div>

                {/* Hashtags */}
                {selectedPost.hashtags && selectedPost.hashtags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedPost.hashtags.map((tag, i) => (
                      <span key={i} className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-lg">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* HUMAN APPROVAL GATE CARD IN HINDI */}
              <div className="p-4 rounded-2xl bg-amber-50/80 border-2 border-amber-300 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-amber-700 flex-shrink-0" />
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      ⚠️ मानवीय अनुमति आवश्यक है (Human Approval Gateway)
                    </h4>
                    <p className="text-[11px] text-amber-900 mt-0.5 font-medium leading-relaxed">
                      यह कार्रवाई सार्वजनिक रूप से दिखाई दे सकती है। कृपया विवरण की समीक्षा करें। आगे बढ़ने के लिए अपनी स्पष्ट अनुमति दें।
                    </p>
                  </div>
                </div>

                {selectedPost.auditReport && (
                  <div className="text-[11px] text-emerald-800 bg-emerald-50 p-2.5 rounded-xl border border-emerald-200 font-mono">
                    ✅ {selectedPost.auditReport}
                  </div>
                )}

                {/* Actions Bar */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 pt-1">
                  {selectedPost.status === 'waiting_approval' || selectedPost.status === 'draft' ? (
                    !isReviewingGate ? (
                      /* Step 1: First click ONLY opens review. Action is NOT executed. */
                      <div className="flex items-center gap-2 w-full sm:w-auto">
                        <button
                          type="button"
                          onClick={() => setIsReviewingGate(true)}
                          className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 active:scale-95 text-white text-xs font-bold shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
                        >
                          <Eye className="w-4 h-4" />
                          <span>कार्रवाई की समीक्षा करें (Review Action)</span>
                        </button>
                      </div>
                    ) : (
                      /* Step 2: Second click confirms and grants approval */
                      <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                        <button
                          type="button"
                          onClick={() => {
                            handleApprove(selectedPost.id);
                            setIsReviewingGate(false);
                          }}
                          disabled={isApproving}
                          className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-bold shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
                        >
                          <Check className="w-4 h-4" />
                          <span>{isApproving ? 'सत्यापन जारी है...' : 'पुष्टि करके स्वीकृति दें (Confirm & Approve)'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsReviewingGate(false)}
                          className="px-3 py-2.5 rounded-xl bg-white hover:bg-amber-50 text-amber-800 border border-amber-300 text-xs font-semibold transition-all cursor-pointer"
                        >
                          रद्द करें (Cancel)
                        </button>
                      </div>
                    )
                  ) : (
                    <div className="flex items-center gap-1.5 text-xs text-emerald-800 font-semibold bg-emerald-50 px-3 py-1.5 rounded-xl border border-emerald-200">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>मानवीय स्वीकृति प्रदान की गई (Operator Approved)</span>
                    </div>
                  )}

                  {/* Publishing Status: worker dispatch follows Owner approval. */}
                  <button
                    type="button"
                    onClick={() => handlePublish(selectedPost.id)}
                    disabled={selectedPost.status !== 'approved' || isPublishing}
                    className={`w-full sm:w-auto px-4 py-2.5 rounded-xl text-xs font-bold shadow-xs transition-all flex items-center justify-center gap-2 ${
                      selectedPost.status === 'approved'
                        ? 'bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white cursor-pointer'
                        : selectedPost.status === 'published'
                        ? 'bg-emerald-100 text-emerald-800 cursor-default'
                        : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    <Send className="w-4 h-4" />
                    <span>
                      {isPublishing ? 'Publishing...' :
                       selectedPost.status === 'published' ? 'Published' :
                       'Refresh Publish Status'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 text-center text-slate-400 text-xs bg-white rounded-2xl border border-slate-200">
              Select a post draft on the left to review and approve.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
