import React, { useEffect, useState } from 'react';
import { PageState } from './PageState';

type Story = { id: string; text: string; mediaUrl: string | null; expiresAt: string };
type Reel = { id: string; caption: string; mediaUrl: string; likes: number; likedByMe: boolean };
type Follow = { userId: string; followedAt: string };

export const SocialExtensionsPanel: React.FC = () => {
  const [stories, setStories] = useState<Story[]>([]);
  const [reels, setReels] = useState<Reel[]>([]);
  const [following, setFollowing] = useState<Follow[]>([]);
  const [storyText, setStoryText] = useState('');
  const [storyUrl, setStoryUrl] = useState('');
  const [reelCaption, setReelCaption] = useState('');
  const [reelUrl, setReelUrl] = useState('');
  const [memberId, setMemberId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = async () => {
    setLoading(true); setLoadError('');
    try {
      const paths = ['stories', 'reels', 'following'];
      const responses = await Promise.all(paths.map(path => fetch('/api/aaksh/social/' + path, { credentials: 'same-origin', cache: 'no-store' })));
      const data = await Promise.all(responses.map(response => response.json().catch(() => ({}))));
      if (responses[0].ok) setStories(data[0].stories || []);
      if (responses[1].ok) setReels(data[1].reels || []);
      if (responses[2].ok) setFollowing(data[2].following || []);
      if (responses.some(response => !response.ok)) setLoadError('Some social features are temporarily unavailable. Please try again later.');
    } catch { setLoadError('Social features are temporarily unavailable.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const submit = async (path: string, payload: Record<string, string>) => {
    setBusy(true); setNotice('');
    try {
      const response = await fetch('/api/aaksh/social/' + path, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Request failed.');
      await load();
      return data;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Request failed.');
      return null;
    } finally { setBusy(false); }
  };

  const unfollow = async (id: string) => {
    setBusy(true);
    try {
      const response = await fetch('/api/aaksh/social/users/' + encodeURIComponent(id) + '/follow', { method: 'DELETE', credentials: 'same-origin' });
      if (!response.ok) throw new Error('Unfollow request failed.');
      setFollowing(items => items.filter(item => item.userId !== id));
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Unfollow failed.'); }
    finally { setBusy(false); }
  };

  const likeReel = async (reel: Reel) => {
    try {
      const response = await fetch('/api/aaksh/social/reels/' + encodeURIComponent(reel.id) + '/like', { method: 'POST', credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Like failed.');
      setReels(items => items.map(item => item.id === reel.id ? { ...item, likedByMe: data.liked, likes: data.likes } : item));
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Like failed.'); }
  };

  return <div className="space-y-4">
    {loading && <PageState state="loading" title="Loading social features" detail="Refreshing stories, follows and reels." />}
    {loadError && <PageState state="error" title="Social features unavailable" detail={loadError} actionLabel="Try again" onAction={() => void load()} />}
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
      <h3 className="font-semibold text-slate-900">24-hour Stories</h3>
      <p className="text-xs text-slate-500">Text or public HTTPS media link. Stories expire automatically after 24 hours.</p>
      <textarea value={storyText} onChange={event => setStoryText(event.target.value)} rows={2} maxLength={1000} placeholder="Add a story…" className="w-full rounded-lg border border-slate-200 p-2 text-xs" />
      <input value={storyUrl} onChange={event => setStoryUrl(event.target.value)} placeholder="Optional HTTPS image/video URL" className="w-full rounded-lg border border-slate-200 p-2 text-xs" />
      <button disabled={busy || (!storyText.trim() && !storyUrl.trim())} onClick={async () => { const result = await submit('stories', { text: storyText.trim(), mediaUrl: storyUrl.trim() }); if (result) { setStoryText(''); setStoryUrl(''); } }} className="w-full rounded-lg bg-blue-700 p-2 text-xs font-semibold text-white disabled:opacity-50">Publish story</button>
      {stories.length === 0 && !loading ? <PageState state="empty" title="No stories yet" detail="Share a short update with your workspace." /> : stories.map(story => <div key={story.id} className="rounded-lg bg-slate-50 p-2"><p className="text-xs text-slate-700">{story.text || 'Media story'}</p>{story.mediaUrl && <a href={story.mediaUrl} target="_blank" rel="noreferrer" className="break-all text-[11px] text-blue-700">Open media</a>}<p className="text-[10px] text-slate-400">Expires {new Date(story.expiresAt).toLocaleString()}</p></div>)}
    </section>

    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
      <h3 className="font-semibold text-slate-900">Friends & Follow</h3>
      <p className="text-xs text-slate-500">Follow active members inside your current workspace using their member UUID.</p>
      <input value={memberId} onChange={event => setMemberId(event.target.value)} placeholder="Workspace member UUID" className="w-full rounded-lg border border-slate-200 p-2 text-xs" />
      <button disabled={busy || !memberId.trim()} onClick={async () => { const result = await submit('users/' + encodeURIComponent(memberId.trim()) + '/follow', {}); if (result) setMemberId(''); }} className="w-full rounded-lg border border-blue-200 bg-blue-50 p-2 text-xs font-semibold text-blue-800 disabled:opacity-50">Follow member</button>
      {following.length === 0 && !loading ? <PageState state="empty" title="No followed members" detail="Follow a workspace member to see them here." /> : following.map(item => <div key={item.userId} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 p-2"><span className="min-w-0 break-all text-[10px] text-slate-600">{item.userId}</span><button disabled={busy} onClick={() => void unfollow(item.userId)} className="text-[11px] font-semibold text-rose-700">Unfollow</button></div>)}
    </section>

    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
      <h3 className="font-semibold text-slate-900">Reels feed</h3>
      <p className="text-xs text-slate-500">Save short-video HTTPS links in your tenant feed. Public publishing still needs approval.</p>
      <input value={reelCaption} onChange={event => setReelCaption(event.target.value)} maxLength={2000} placeholder="Reel caption" className="w-full rounded-lg border border-slate-200 p-2 text-xs" />
      <input value={reelUrl} onChange={event => setReelUrl(event.target.value)} placeholder="Public HTTPS video URL" className="w-full rounded-lg border border-slate-200 p-2 text-xs" />
      <button disabled={busy || !reelUrl.trim()} onClick={async () => { const result = await submit('reels', { caption: reelCaption.trim(), mediaUrl: reelUrl.trim() }); if (result) { setReelCaption(''); setReelUrl(''); } }} className="w-full rounded-lg bg-blue-700 p-2 text-xs font-semibold text-white disabled:opacity-50">Add reel</button>
      {reels.map(reel => <article key={reel.id} className="rounded-lg bg-slate-50 p-2"><video controls preload="metadata" src={reel.mediaUrl} className="w-full rounded-lg bg-black" /><p className="mt-2 text-xs text-slate-700">{reel.caption}</p><button onClick={() => void likeReel(reel)} className="mt-1 text-xs font-semibold text-blue-700">{reel.likedByMe ? '♥ Liked' : '♡ Like'} · {reel.likes}</button></article>)}
      {reels.length === 0 && !loading && <PageState state="empty" title="No reels yet" detail="Add a video link to start your workspace feed." />}
    </section>
    {notice && <p role="status" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{notice}</p>}
  </div>;
};
