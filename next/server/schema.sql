PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,username TEXT UNIQUE NOT NULL,nickname TEXT NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'USER',status TEXT NOT NULL DEFAULT 'ACTIVE',created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER REFERENCES users(id),expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS topics(id INTEGER PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL,color TEXT,creator_id INTEGER REFERENCES users(id));
CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id),title TEXT NOT NULL,body TEXT NOT NULL,tags TEXT NOT NULL DEFAULT '[]',topic_id INTEGER REFERENCES topics(id),status TEXT NOT NULL DEFAULT 'PUBLISHED',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,unlock_at TEXT,version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS media(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users(id),post_id INTEGER REFERENCES posts(id),url TEXT NOT NULL UNIQUE,type TEXT NOT NULL,position INTEGER NOT NULL DEFAULT 0,detached_at TEXT,retired_at TEXT);
CREATE TABLE IF NOT EXISTS ratings(post_id INTEGER REFERENCES posts(id),user_id INTEGER REFERENCES users(id),score INTEGER CHECK(score BETWEEN 1 AND 5),PRIMARY KEY(post_id,user_id));
CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY,post_id INTEGER REFERENCES posts(id),user_id INTEGER REFERENCES users(id),body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'ACTIVE',created_at TEXT NOT NULL);
CREATE VIEW IF NOT EXISTS visible_comments AS
  SELECT c.id,c.post_id,c.user_id,c.body,c.created_at,u.nickname AS author
  FROM comments c JOIN users u ON u.id=c.user_id
  WHERE c.status='ACTIVE' AND u.status!='DELETED';
CREATE VIEW IF NOT EXISTS visible_ratings AS
  SELECT r.post_id,r.user_id,r.score
  FROM ratings r JOIN users u ON u.id=r.user_id WHERE u.status!='DELETED';
CREATE TABLE IF NOT EXISTS photo_regions(
  id TEXT PRIMARY KEY,
  media_id INTEGER NOT NULL REFERENCES media(id),
  shape BLOB,
  geometry BLOB,
  cutout BLOB,
  overlay BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS comment_photo_anchors(
  comment_id INTEGER PRIMARY KEY REFERENCES comments(id) ON DELETE CASCADE,
  media_id INTEGER NOT NULL REFERENCES media(id),
  region_id TEXT REFERENCES photo_regions(id),
  subject TEXT,
  x REAL NOT NULL CHECK(x BETWEEN 0 AND 1),
  y REAL NOT NULL CHECK(y BETWEEN 0 AND 1)
);
CREATE INDEX IF NOT EXISTS anchors_media ON comment_photo_anchors(media_id,comment_id);
CREATE TRIGGER IF NOT EXISTS retire_detached_photo_comments
AFTER UPDATE OF post_id ON media
WHEN OLD.post_id IS NOT NULL AND NEW.post_id IS NOT OLD.post_id
BEGIN
  UPDATE comments SET status='DELETED'
  WHERE post_id=OLD.post_id AND id IN (
    SELECT comment_id FROM comment_photo_anchors WHERE media_id=OLD.id
  );
END;
CREATE TABLE IF NOT EXISTS rating_sequences(
  session_token TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  sequence INTEGER NOT NULL,
  PRIMARY KEY(session_token,post_id)
);
CREATE TABLE IF NOT EXISTS post_requests(
  user_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  revision INTEGER DEFAULT 1,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  PRIMARY KEY(user_id,request_id)
);
-- position 保留客户端选择顺序，旧数据由启动迁移按媒体 ID 回填。
CREATE TABLE IF NOT EXISTS comment_requests(
  user_id INTEGER NOT NULL REFERENCES users(id),
  post_id INTEGER NOT NULL REFERENCES posts(id),
  request_id TEXT NOT NULL,
  comment_id INTEGER NOT NULL REFERENCES comments(id),
  PRIMARY KEY(user_id,post_id,request_id)
);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,user_id INTEGER REFERENCES users(id),action TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,admin_id INTEGER REFERENCES users(id),target_type TEXT,target_id INTEGER,action TEXT,created_at TEXT,reason TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS topic_posts ON posts(topic_id,status,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS post_created ON posts(status,created_at);
CREATE INDEX IF NOT EXISTS event_created ON events(created_at,user_id);
CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id,status);
