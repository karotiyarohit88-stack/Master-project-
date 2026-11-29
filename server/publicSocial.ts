import { Router, type Request, type Response } from 'express';
import { getPostgresPool } from '../database.ts';

type PublicSocialPool = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }>;
};

function unavailable(res: Response) {
  return res.status(503).json({ error: 'Public AAKSH community is temporarily unavailable.', code: 'PUBLIC_SOCIAL_UNAVAILABLE' });
}

export function createPublicSocialRouter(pool: PublicSocialPool | null = getPostgresPool() as unknown as PublicSocialPool | null) {
  const router = Router();

  router.get('/feed', async (req: Request, res: Response) => {
    if (!pool) return unavailable(res);
    const parsedLimit = Number.parseInt(String(req.query.limit || '30'), 10);
    const limit = Math.min(Math.max(Number.isFinite(parsedLimit) ? parsedLimit : 30, 1), 50);
    try {
      const result = await pool.query(
        `SELECT p.id, p.body, p.media_url, p.created_at,
                profile.username, profile.display_name, profile.avatar_url,
                (SELECT COUNT(*)::int FROM aaksh_social_public_likes l WHERE l.post_id = p.id) AS likes_count,
                (SELECT COUNT(*)::int FROM aaksh_social_public_comments c WHERE c.post_id = p.id) AS comments_count
           FROM aaksh_social_posts p
           JOIN aaksh_social_profiles profile
             ON profile.user_id = p.author_user_id
            AND profile.tenant_id = p.tenant_id
            AND profile.is_public = TRUE
          WHERE p.visibility = 'public' AND p.deleted_at IS NULL
          ORDER BY p.created_at DESC
          LIMIT $1`,
        [limit]
      );
      res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=30');
      return res.json({ success: true, posts: result.rows.map((row: any) => ({
        id: row.id,
        text: row.body,
        mediaUrl: row.media_url || null,
        username: row.username,
        displayName: row.display_name,
        avatarUrl: row.avatar_url || null,
        likes: row.likes_count,
        commentsCount: row.comments_count,
        createdAt: row.created_at
      })) });
    } catch {
      return unavailable(res);
    }
  });

  router.get('/profiles/:username', async (req: Request, res: Response) => {
    if (!pool) return unavailable(res);
    const username = String(req.params.username || '').toLowerCase();
    if (!/^[a-z0-9_]{3,30}$/.test(username)) {
      return res.status(400).json({ error: 'Profile username is invalid.', code: 'INVALID_USERNAME' });
    }
    try {
      const profile = await pool.query(
        `SELECT username, display_name, bio, avatar_url, created_at
           FROM aaksh_social_profiles
          WHERE username = $1 AND is_public = TRUE`,
        [username]
      );
      if (!profile.rows[0]) return res.status(404).json({ error: 'Public profile not found.', code: 'PROFILE_NOT_FOUND' });
      const posts = await pool.query(
        `SELECT p.id, p.body, p.media_url, p.created_at,
                (SELECT COUNT(*)::int FROM aaksh_social_public_likes l WHERE l.post_id = p.id) AS likes_count,
                (SELECT COUNT(*)::int FROM aaksh_social_public_comments c WHERE c.post_id = p.id) AS comments_count
           FROM aaksh_social_posts p
           JOIN aaksh_social_profiles profile
             ON profile.user_id = p.author_user_id AND profile.tenant_id = p.tenant_id
          WHERE profile.username = $1 AND profile.is_public = TRUE
            AND p.visibility = 'public' AND p.deleted_at IS NULL
          ORDER BY p.created_at DESC LIMIT 30`,
        [username]
      );
      return res.json({ success: true, profile: profile.rows[0], posts: posts.rows });
    } catch {
      return unavailable(res);
    }
  });

  return router;
}
