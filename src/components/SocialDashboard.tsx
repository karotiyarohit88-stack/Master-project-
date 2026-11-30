import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Clapperboard, Heart, ImagePlus, Link2, MessageCircle, Send, Sparkles, Video } from 'lucide-react';
import type { AppView, ServerHealth } from '../types';

type FeedPost = { id: string; userId: string; text: string; likes: number; commentsCount: number; likedByMe: boolean; createdAt: string };
type FeedComment = { id: string; userId: string; text: string; createdAt: string };

export const SocialDashboard: React.FC<{ onSelectView: (view: AppView) => void; serverHealth: ServerHealth | null }> = ({ onSelectView, serverHealth }) => {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');
  const [commentsFor, setCommentsFor] = useState<string | null>(null);
  const [comments, setComments] = useState<FeedComment[]>([]);
  const [commentDraft, setCommentDraft] = useState('');
  const [busyPost, setBusyPost] = useState<string | null>(null);

  const loadFeed = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch('/api/aaksh/social/feed', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Social feed is unavailable. Check PostgreSQL and social migrations.');
      setPosts(Array.isArray(data.posts) ? data.posts : []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load social feed.'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadFeed(); }, [loadFeed]);

  const createPost = async () => {
    if (!draft.trim() || posting) return;
    setPosting(true); setError('');
    try {
      const response = await fetch('/api/aaksh/social/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ text: draft.trim() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Post could not be saved.');
      setPosts(current => [data.post, ...current]); setDraft('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Post could not be saved.'); }
    finally { setPosting(false); }
  };

  const toggleLike = async (post: FeedPost) => {
    setBusyPost(post.id);
    try {
      const response = await fetch('/api/aaksh/social/posts/' + encodeURIComponent(post.id) + '/like', { method: 'POST', credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Like could not be updated.');
      setPosts(current => current.map(item => item.id === post.id ? { ...item, likedByMe: data.liked, likes: data.likes } : item));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Like failed.'); }
    finally { setBusyPost(null); }
  };

  const openComments = async (postId: string) => {
    setCommentsFor(postId); setComments([]);
    try {
      const response = await fetch('/api/aaksh/social/posts/' + encodeURIComponent(postId) + '/comments', { credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Comments are unavailable.');
      setComments(Array.isArray(data.comments) ? data.comments : []);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Comments could not be loaded.'); }
  };

  const addComment = async () => {
    if (!commentsFor || !commentDraft.trim()) return;
    try {
      const response = await fetch('/api/aaksh/social/posts/' + encodeURIComponent(commentsFor) + '/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ text: commentDraft.trim() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Comment could not be saved.');
      setComments(current => [...current, data.comment]); setCommentDraft('');
      setPosts(current => current.map(post => post.id === commentsFor ? { ...post, commentsCount: post.commentsCount + 1 } : post));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Comment failed.'); }
  };

  const sharePost = async (post: FeedPost) => {
    const url = window.location.origin + '/?post=' + encodeURIComponent(post.id);
    try {
      if (navigator.share) await navigator.share({ title: 'AAKSH Social', text: post.text.slice(0, 160), url });
      else { await navigator.clipboard.writeText(url); setError(''); }
    } catch (cause) {
      if (cause instanceof Error && cause.name !== 'AbortError') setError('Share is unavailable on this device.');
    }
  };

  return <main className="flex-1 min-w-0 overflow-y-auto bg-slate-100">
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-4 p-3 sm:p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
      <section className="min-w-0 space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><p className="text-xs font-semibold uppercase tracking-wider text-blue-700">AAKSH Social</p><h2 className="text-2xl font-bold text-slate-900">Your world, together.</h2><p className="mt-1 text-sm text-slate-500">Share updates with people in your workspace.</p></div>
            <div className="flex items-center gap-2 rounded-full bg-slate-50 px-3 py-2 text-xs"><span className={'h-2 w-2 rounded-full ' + (serverHealth?.backend?.status === 'online' ? 'bg-emerald-500' : 'bg-amber-500')}/><span>Backend {serverHealth?.backend?.status === 'online' ? 'Online' : 'Checking'}</span></div>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            <button onClick={() => onSelectView('video')} className="flex min-h-20 flex-col items-center justify-center gap-2 rounded-xl bg-blue-50 p-3 text-xs font-semibold text-blue-800 hover:bg-blue-100"><Video className="h-5 w-5"/>Create Reel</button>
            <button onClick={() => onSelectView('publishing')} className="flex min-h-20 flex-col items-center justify-center gap-2 rounded-xl bg-slate-50 p-3 text-xs font-semibold text-slate-700 hover:bg-slate-100"><Clapperboard className="h-5 w-5"/>Entertainment</button>
            <button onClick={() => onSelectView('command')} className="flex min-h-20 flex-col items-center justify-center gap-2 rounded-xl bg-slate-50 p-3 text-xs font-semibold text-slate-700 hover:bg-slate-100"><Sparkles className="h-5 w-5"/>AI Studio</button>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center gap-2"><div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-700 text-sm font-bold text-white">AA</div><div><p className="text-sm font-semibold text-slate-900">Create a post</p><p className="text-xs text-slate-500">Visible to members of this workspace</p></div></div>
          <textarea value={draft} onChange={event => setDraft(event.target.value)} maxLength={5000} rows={3} placeholder="What's happening?" className="w-full resize-y rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"/>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-slate-400">{draft.length}/5000</span><button onClick={() => void createPost()} disabled={!draft.trim() || posting} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"><Send className="h-4 w-4"/>{posting ? 'Posting…' : 'Post'}</button></div>
        </div>

        {error && <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</div>}
        {loading ? <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">Loading your workspace feed…</div> : posts.length === 0 ? <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center"><Sparkles className="mx-auto h-8 w-8 text-blue-600"/><h3 className="mt-2 font-semibold text-slate-900">Your feed starts here</h3><p className="mt-1 text-sm text-slate-500">Create the first post for your workspace.</p></div> : posts.map(post => <article key={post.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-3"><div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 font-bold text-blue-800">AA</div><div className="min-w-0"><p className="text-sm font-semibold text-slate-900">Workspace member</p><p className="text-xs text-slate-500">{new Date(post.createdAt).toLocaleString()}</p></div></div>
          <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">{post.text}</p>
          <div className="mt-4 flex items-center justify-between border-b border-slate-100 pb-3 text-xs text-slate-500"><span>{post.likes} likes</span><span>{post.commentsCount} comments</span></div>
          <div className="grid grid-cols-3 gap-1 pt-2"><button disabled={busyPost === post.id} onClick={() => void toggleLike(post)} className={'flex min-h-10 items-center justify-center gap-2 rounded-lg text-xs font-semibold ' + (post.likedByMe ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-50')}><Heart className={'h-4 w-4 ' + (post.likedByMe ? 'fill-blue-700 text-blue-700' : '')}/>Like</button><button onClick={() => void openComments(post.id)} className="flex min-h-10 items-center justify-center gap-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50"><MessageCircle className="h-4 w-4"/>Comment</button><button onClick={() => void sharePost(post)} className="flex min-h-10 items-center justify-center gap-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-50"><Link2 className="h-4 w-4"/>Share</button></div>
          {commentsFor === post.id && <div className="mt-3 space-y-3 rounded-xl bg-slate-50 p-3"><div className="flex items-center justify-between"><p className="text-xs font-semibold text-slate-700">Comments</p><button onClick={() => setCommentsFor(null)} className="text-xs text-blue-700">Close</button></div>{comments.map(comment => <div key={comment.id} className="rounded-lg bg-white p-2"><p className="text-xs font-semibold text-slate-700">Workspace member</p><p className="text-sm text-slate-700">{comment.text}</p></div>)}<div className="flex gap-2"><input value={commentDraft} onChange={event => setCommentDraft(event.target.value)} maxLength={2000} placeholder="Write a comment…" className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"/><button onClick={() => void addComment()} className="rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white">Send</button></div></div>}
        </article>)}
      </section>

      <aside className="min-w-0 space-y-4">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><h3 className="font-semibold text-slate-900">Stories</h3><p className="mt-1 text-xs text-slate-500">Story publishing is not yet connected to a media-upload workflow.</p><button onClick={() => onSelectView('video')} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm font-semibold text-blue-800"><ImagePlus className="h-4 w-4"/>Open Video Studio</button></section>
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-center gap-2"><Activity className="h-4 w-4 text-blue-700"/><h3 className="font-semibold text-slate-900">System status</h3></div><div className="mt-3 space-y-3 text-sm"><div className="flex items-center justify-between"><span className="text-slate-600">Backend</span><span className="font-semibold">{serverHealth?.backend?.status === 'online' ? 'Online' : 'Unavailable'}</span></div><div className="flex items-center justify-between"><span className="text-slate-600">Gemini</span><span className="font-semibold">{serverHealth?.ai?.status === 'online' ? 'Online' : serverHealth?.ai?.status === 'blocked' ? 'Blocked by Emergency Halt' : serverHealth?.ai?.status === 'offline' ? 'Offline' : serverHealth?.ai?.status === 'unavailable' ? 'Owner check unavailable' : serverHealth?.ai?.configured ? 'Configured · not verified' : 'Not configured'}</span></div><p className="text-xs leading-5 text-slate-500">Gemini status uses a model-metadata connectivity check, not billable text generation.</p><button onClick={() => onSelectView('monitor')} className="w-full rounded-xl border border-slate-200 p-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">Open live monitoring</button></div></section>
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><h3 className="font-semibold text-slate-900">Reels & video</h3><p className="mt-1 text-xs text-slate-500">Create vertical video drafts in the existing Video Studio. Public posting remains approval-gated.</p><button onClick={() => onSelectView('video')} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-700 p-3 text-sm font-semibold text-white"><Video className="h-4 w-4"/>Create a Reel</button></section>
      </aside>
    </div>
  </main>;
};
