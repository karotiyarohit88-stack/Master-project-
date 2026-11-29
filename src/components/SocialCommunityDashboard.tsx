import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Heart, MessageCircle, Search, Share2, UserCircle2, Plus, RefreshCw, Globe2, LockKeyhole, Copy, Check, Send } from 'lucide-react';
import { getCsrfHeaders } from '../utils/csrf';

type Profile = { username: string; display_name: string; bio: string; avatar_url?: string | null; is_public: boolean };
type Post = {
  id: string; text: string; username?: string | null; displayName?: string | null;
  visibility: 'public' | 'workspace'; mediaUrl?: string | null; likes: number;
  commentsCount: number; likedByMe: boolean; createdAt: string;
};
type Comment = { id: string; text: string; username?: string; displayName?: string; createdAt: string };

async function readJson(response: Response) {
  const type = response.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new Error(`Server returned a non-JSON response (HTTP ${response.status}).`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

export const SocialCommunityDashboard: React.FC = () => {
  const [posts, setPosts] = useState<Post[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [isPublicProfile, setIsPublicProfile] = useState(true);
  const [postText, setPostText] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [visibility, setVisibility] = useState<'workspace' | 'public'>('workspace');
  const [search, setSearch] = useState('');
  const [comments, setComments] = useState<Record<string, Comment[]>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [expandedComments, setExpandedComments] = useState<Record<string, boolean>>({});
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [copiedPost, setCopiedPost] = useState('');
  const [viewedProfile, setViewedProfile] = useState<any>(null);

  const request = useCallback(async (url: string, body?: unknown) => {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json', ...getCsrfHeaders() },
        body: JSON.stringify(body)
      })
    });
    return readJson(response);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setNotice('');
    try {
      const [publicData, workspaceData, profileData] = await Promise.all([
        request('/api/aaksh/social/public-feed'),
        request('/api/aaksh/social/feed'),
        request('/api/aaksh/social/profile/me')
      ]);
      setPosts(previous => {
        const previousById = new Map(previous.map(post => [post.id, post]));
        const merged = new Map<string, Post>();
        (publicData.posts || []).forEach((post: any) => merged.set(post.id, {
          ...post, visibility: 'public', likedByMe: Boolean(post.likedByMe)
        }));
        (workspaceData.posts || []).forEach((post: Post) => merged.set(post.id, post));
        return [...merged.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      });
      const current = profileData.profile as Profile | null;
      setProfile(current);
      if (current) {
        setUsername(current.username);
        setDisplayName(current.display_name);
        setBio(current.bio || '');
        setIsPublicProfile(current.is_public);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Community feed could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => { void refresh(); }, [refresh]);

  const visiblePosts = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return posts;
    return posts.filter(post => [post.text, post.username, post.displayName].some(value => String(value || '').toLowerCase().includes(term)));
  }, [posts, search]);

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setNotice('');
    try {
      const data = await request('/api/aaksh/social/profile', {
        username, displayName, bio, isPublic: isPublicProfile
      });
      setProfile(data.profile);
      setShowProfileEditor(false);
      setNotice('Profile saved. Public profile visibility is controlled by your setting.');
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Profile could not be saved.');
    } finally { setBusy(false); }
  };

  const createPost = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!postText.trim()) return;
    setBusy(true); setNotice('');
    try {
      await request('/api/aaksh/social/posts', {
        text: postText.trim(),
        visibility,
        ...(mediaUrl.trim() ? { mediaUrl: mediaUrl.trim() } : {})
      });
      setPostText(''); setMediaUrl('');
      setNotice(visibility === 'public' ? 'Public post published to the AAKSH community feed.' : 'Workspace-only post saved.');
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Post could not be created.');
    } finally { setBusy(false); }
  };

  const toggleLike = async (post: Post) => {
    setBusy(true);
    try {
      const endpoint = post.visibility === 'public'
        ? `/api/aaksh/social/posts/${post.id}/public-like`
        : `/api/aaksh/social/posts/${post.id}/like`;
      const result = await request(endpoint, {});
      setPosts(current => current.map(item => item.id === post.id
        ? { ...item, likedByMe: Boolean(result.liked), likes: Number(result.likes ?? item.likes) }
        : item));
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Like could not be updated.');
    } finally { setBusy(false); }
  };

  const loadComments = async (post: Post) => {
    const endpoint = post.visibility === 'public'
      ? `/api/aaksh/social/posts/${post.id}/public-comments`
      : `/api/aaksh/social/posts/${post.id}/comments`;
    try {
      const data = await request(endpoint);
      setComments(current => ({ ...current, [post.id]: data.comments || [] }));
      setExpandedComments(current => ({ ...current, [post.id]: true }));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Comments could not be loaded.');
    }
  };

  const addComment = async (post: Post) => {
    const text = (commentDrafts[post.id] || '').trim();
    if (!text) return;
    setBusy(true);
    try {
      const endpoint = post.visibility === 'public'
        ? `/api/aaksh/social/posts/${post.id}/public-comments`
        : `/api/aaksh/social/posts/${post.id}/comments`;
      await request(endpoint, { text });
      setCommentDrafts(current => ({ ...current, [post.id]: '' }));
      await loadComments(post);
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Comment could not be saved.');
    } finally { setBusy(false); }
  };

  const openPublicProfile = async (handle: string) => {
    try {
      const data = await request('/api/public/social/profiles/' + encodeURIComponent(handle));
      setViewedProfile(data);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Public profile could not be opened.');
    }
  };

  const copyPostLink = async (post: Post) => {
    const url = `${window.location.origin}/#post-${post.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPost(post.id);
      window.setTimeout(() => setCopiedPost(''), 1800);
    } catch {
      setNotice('Copy is unavailable in this browser. Select the page link and copy it manually.');
    }
  };

  return (
    <main className="min-w-0 flex-1 overflow-y-auto bg-gradient-to-b from-blue-50 via-slate-50 to-white p-3 sm:p-6">
      <div className="mx-auto grid max-w-6xl gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section className="min-w-0">
          <div className="rounded-3xl bg-gradient-to-r from-blue-700 via-indigo-700 to-violet-700 p-5 text-white shadow-lg sm:p-7">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.18em] text-blue-100">Aakash Social</p>
                <h1 className="mt-2 text-2xl font-extrabold sm:text-3xl">Your community. Your creations.</h1>
                <p className="mt-2 max-w-xl text-sm text-blue-100">Share updates and creative work with your workspace or choose to make a post public.</p>
              </div>
              <div className="hidden h-14 w-14 items-center justify-center rounded-2xl bg-white/15 sm:flex"><Globe2 className="h-7 w-7" /></div>
            </div>
            <label className="mt-5 flex min-h-12 items-center gap-3 rounded-2xl bg-white px-4 text-slate-500 shadow-sm">
              <Search className="h-5 w-5 shrink-0 text-blue-600" />
              <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search posts, people and ideas…" className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400" />
            </label>
          </div>

          {notice && <div role="status" className="mt-4 rounded-2xl border border-blue-100 bg-white px-4 py-3 text-sm text-slate-700">{notice}</div>}

          <form onSubmit={createPost} className="mt-5 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-blue-700"><UserCircle2 className="h-6 w-6" /></div>
              <div><p className="text-sm font-bold text-slate-900">Create a post</p><p className="text-xs text-slate-500">Choose who can see it before sharing</p></div>
            </div>
            <textarea value={postText} onChange={event => setPostText(event.target.value)} rows={3} maxLength={5000} required placeholder="What would you like to share with the community?" className="mt-4 w-full resize-y rounded-2xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900 outline-none focus:border-blue-400" />
            <input value={mediaUrl} onChange={event => setMediaUrl(event.target.value)} placeholder="Optional media URL (HTTPS)" className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-blue-400" />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <label className="flex min-h-10 items-center gap-2 rounded-full bg-slate-100 px-3 text-xs font-semibold text-slate-700">
                <LockKeyhole className="h-4 w-4" />
                <select value={visibility} onChange={event => setVisibility(event.target.value as 'workspace' | 'public')} className="bg-transparent outline-none">
                  <option value="workspace">Workspace only</option>
                  <option value="public">Public community</option>
                </select>
              </label>
              <button type="submit" disabled={busy || !postText.trim()} className="inline-flex min-h-11 items-center gap-2 rounded-full bg-blue-600 px-5 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"><Plus className="h-4 w-4" />Share post</button>
            </div>
            {visibility === 'public' && !profile?.is_public && <p className="mt-2 text-xs text-amber-700">A public profile is required before your post can appear in the public feed.</p>}
          </form>

          <div className="mt-5 flex items-center justify-between gap-3">
            <div><h2 className="text-lg font-extrabold text-slate-900">Community feed</h2><p className="text-xs text-slate-500">Public posts plus your private workspace posts</p></div>
            <button type="button" onClick={() => void refresh()} disabled={loading} className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
          </div>

          <div className="mt-3 space-y-4">
            {visiblePosts.map(post => (
              <article id={`post-${post.id}`} key={post.id} className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-100 to-violet-100 text-blue-800"><UserCircle2 className="h-6 w-6" /></div>
                  <div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-slate-900">{post.displayName || post.username || 'Workspace member'}</p><p className="text-xs text-slate-500">{post.username ? '@' + post.username : 'Workspace member'} · {new Date(post.createdAt).toLocaleString()}</p></div>
                  <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${post.visibility === 'public' ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600'}`}>{post.visibility === 'public' ? 'PUBLIC' : 'WORKSPACE'}</span>
                </div>
                <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800">{post.text}</p>
                {post.mediaUrl && <a href={post.mediaUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-blue-700">Open attached media <Share2 className="h-4 w-4" /></a>}
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                  <button type="button" disabled={busy} onClick={() => void toggleLike(post)} className="inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold text-slate-600 hover:bg-rose-50"><Heart className={`h-4 w-4 ${post.likedByMe ? 'fill-rose-500 text-rose-500' : ''}`} />{post.likes} Like</button>
                  <button type="button" onClick={() => void loadComments(post)} className="inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold text-slate-600 hover:bg-blue-50"><MessageCircle className="h-4 w-4" />{post.commentsCount} Comment</button>
                  <button type="button" onClick={() => void copyPostLink(post)} className="ml-auto inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50">{copiedPost === post.id ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}{copiedPost === post.id ? 'Copied' : 'Copy link'}</button>
                </div>
                {expandedComments[post.id] && (
                  <div className="mt-2 space-y-3 border-t border-slate-100 pt-3">
                    {(comments[post.id] || []).map(comment => <div key={comment.id} className="rounded-2xl bg-slate-50 p-3"><p className="text-xs font-bold text-slate-800">{comment.displayName || comment.username || 'Member'}</p><p className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{comment.text}</p></div>)}
                    <div className="flex gap-2"><input value={commentDrafts[post.id] || ''} onChange={event => setCommentDrafts(current => ({ ...current, [post.id]: event.target.value }))} maxLength={2000} placeholder="Write a comment…" className="min-h-11 min-w-0 flex-1 rounded-full border border-slate-200 px-4 text-sm outline-none focus:border-blue-400" /><button type="button" disabled={busy || !(commentDrafts[post.id] || '').trim()} onClick={() => void addComment(post)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white disabled:opacity-40"><Send className="h-4 w-4" /></button></div>
                  </div>
                )}
              </article>
            ))}
            {!loading && visiblePosts.length === 0 && <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No posts match this search yet. Share the first update.</div>}
          </div>
        </section>

        <aside className="space-y-4">
          <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-100 text-blue-700"><UserCircle2 className="h-7 w-7" /></div>
              <div className="min-w-0"><p className="text-sm font-bold text-slate-900">{profile?.display_name || 'Your profile'}</p><p className="truncate text-xs text-slate-500">{profile ? '@' + profile.username : 'Set up your public identity'}</p></div>
            </div>
            <p className="mt-3 text-sm text-slate-600">{profile?.bio || 'Add a short bio so people can recognize your public posts.'}</p>
            <button type="button" onClick={() => setShowProfileEditor(value => !value)} className="mt-4 min-h-11 w-full rounded-full bg-slate-900 px-4 text-sm font-bold text-white">{showProfileEditor ? 'Close profile editor' : profile ? 'Edit profile' : 'Create profile'}</button>
            {profile && <p className="mt-2 text-center text-xs text-slate-500">Public profile: {profile.is_public ? 'ON' : 'OFF'}</p>}
          </section>

          {showProfileEditor && (
            <form onSubmit={saveProfile} className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="text-sm font-extrabold text-slate-900">Profile settings</h3>
              <label className="mt-3 block text-xs font-semibold text-slate-600">Username<input required minLength={3} maxLength={30} pattern="[a-zA-Z0-9_]+" value={username} onChange={event => setUsername(event.target.value.toLowerCase())} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm" /></label>
              <label className="mt-3 block text-xs font-semibold text-slate-600">Display name<input required maxLength={80} value={displayName} onChange={event => setDisplayName(event.target.value)} className="mt-1 min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm" /></label>
              <label className="mt-3 block text-xs font-semibold text-slate-600">Bio<textarea rows={3} maxLength={500} value={bio} onChange={event => setBio(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 p-3 text-sm" /></label>
              <label className="mt-3 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={isPublicProfile} onChange={event => setIsPublicProfile(event.target.checked)} />Allow my profile to appear publicly</label>
              <button type="submit" disabled={busy} className="mt-4 min-h-11 w-full rounded-full bg-blue-600 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save profile'}</button>
            </form>
          )}

          <section className="rounded-3xl border border-blue-100 bg-blue-50 p-5">
            <h3 className="text-sm font-extrabold text-blue-950">Privacy controls</h3>
            <p className="mt-2 text-xs leading-5 text-blue-900">Workspace posts stay inside your tenant. Public posts require your public profile to be enabled. Public profile and post links may be visible outside your workspace.</p>
          </section>
        </aside>
      </div>
      {viewedProfile && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-3" role="dialog" aria-modal="true" aria-label="Public profile">
          <section className="max-h-[85dvh] w-full max-w-xl overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div><p className="text-xs font-bold uppercase tracking-wider text-blue-700">Public AAKSH Profile</p><h2 className="mt-1 text-xl font-extrabold text-slate-950">{viewedProfile.profile.display_name}</h2><p className="text-sm text-slate-500">@{viewedProfile.profile.username}</p></div>
              <button type="button" onClick={() => setViewedProfile(null)} className="flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-700" aria-label="Close profile">×</button>
            </div>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{viewedProfile.profile.bio || 'No public bio.'}</p>
            <h3 className="mt-5 text-sm font-bold text-slate-900">Public posts</h3>
            <div className="mt-2 space-y-3">
              {(viewedProfile.posts || []).map((post: any) => <article key={post.id} className="rounded-2xl border border-slate-200 p-3"><p className="whitespace-pre-wrap text-sm text-slate-800">{post.body}</p>{post.media_url && <a href={post.media_url} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs font-semibold text-blue-700">Open media</a>}</article>)}
              {(!viewedProfile.posts || viewedProfile.posts.length === 0) && <p className="text-sm text-slate-500">No public posts yet.</p>}
            </div>
          </section>
        </div>
      )}
    </main>
  );
};
