use crate::models::{
    Artist, BackupImportResult, DbHistoryEvent, DbLyricsCache, DbPlaylist, DbSong, LocalFileRecord,
    PlaylistTransition, RewrapArtistStat, RewrapSample, RewrapStats, RewrapTrackStat,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const SCHEMA_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS song (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  artists TEXT NOT NULL,
  duration INTEGER DEFAULT -1,
  thumbnail_url TEXT,
  album_id TEXT,
  album_name TEXT,
  explicit INTEGER DEFAULT 0,
  year INTEGER,
  liked INTEGER DEFAULT 0,
  liked_date INTEGER,
  total_play_time INTEGER DEFAULT 0,
  in_library INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_song_liked ON song(liked);
CREATE INDEX IF NOT EXISTS idx_song_in_library ON song(in_library);

CREATE TABLE IF NOT EXISTS playlist (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  browse_id TEXT,
  description TEXT,
  thumbnail_url TEXT,
  is_editable INTEGER DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_song_map (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  playlist_id TEXT NOT NULL REFERENCES playlist(id) ON DELETE CASCADE,
  song_id TEXT NOT NULL REFERENCES song(id) ON DELETE CASCADE,
  position INTEGER DEFAULT 0,
  added_at INTEGER NOT NULL,
  UNIQUE(playlist_id, song_id)
);

CREATE INDEX IF NOT EXISTS idx_psm_playlist ON playlist_song_map(playlist_id);
CREATE INDEX IF NOT EXISTS idx_psm_song ON playlist_song_map(song_id);

CREATE TABLE IF NOT EXISTS event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  song_id TEXT NOT NULL REFERENCES song(id) ON DELETE CASCADE,
  timestamp INTEGER NOT NULL,
  play_time INTEGER DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_event_timestamp ON event(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_event_song ON event(song_id);

CREATE TABLE IF NOT EXISTS lyrics_cache (
  song_id TEXT PRIMARY KEY,
  lyrics TEXT NOT NULL,
  provider TEXT DEFAULT 'Unknown',
  cached_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS local_files (
  song_id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  cover_path TEXT,
  file_size INTEGER DEFAULT 0,
  imported_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_transitions (
  playlist_id TEXT NOT NULL REFERENCES playlist(id) ON DELETE CASCADE,
  from_track_id TEXT NOT NULL,
  to_track_id TEXT NOT NULL,
  fade_out_before_end_sec REAL NOT NULL DEFAULT 8.0,
  entry_offset_sec REAL NOT NULL DEFAULT 0.0,
  overlap_sec REAL NOT NULL DEFAULT 6.0,
  curve TEXT NOT NULL DEFAULT 'equal-power',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, from_track_id, to_track_id)
);

CREATE INDEX IF NOT EXISTS idx_pt_playlist ON playlist_transitions(playlist_id);
"#;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub struct MochyDatabase {
    conn: Mutex<Connection>,
}

impl MochyDatabase {
    pub fn open<P: AsRef<Path>>(db_path: P) -> Result<Self, String> {
        let path = db_path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.exists() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.execute_batch(SCHEMA_SQL).map_err(|e| e.to_string())?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn upsert_song_value(&self, song: &Value) -> Result<(), String> {
        let id = song
            .get("id")
            .and_then(|v| v.as_str())
            .or_else(|| song.get("videoId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();
        if id.is_empty() {
            return Err("Missing song id".to_string());
        }

        let title = song
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown")
            .to_string();

        let artists_val = song
            .get("artists")
            .cloned()
            .unwrap_or_else(|| Value::Array(vec![]));
        let artists_json = serde_json::to_string(&artists_val).unwrap_or_else(|_| "[]".to_string());

        let duration = song.get("duration").and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_f64().map(|f| f.round() as i64))
        });

        let raw_thumbnail_url = song
            .get("thumbnailUrl")
            .and_then(|v| v.as_str())
            .or_else(|| song.get("thumbnail").and_then(|v| v.as_str()))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let is_yt_vid = id.len() == 11
            && !id.starts_with("sc:")
            && !id.starts_with("LP_")
            && !id.starts_with("VL")
            && !id.starts_with("UC")
            && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');

        let thumbnail_url = match raw_thumbnail_url {
            Some(ref u)
                if is_yt_vid
                    && (u.contains("googleusercontent.com") || u.contains("ggpht.com")) =>
            {
                Some(format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg"))
            }
            None if is_yt_vid => Some(format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg")),
            other => other,
        };

        let album_id = song
            .get("albumId")
            .and_then(|v| v.as_str())
            .or_else(|| {
                song.get("album")
                    .and_then(|a| a.get("id"))
                    .and_then(|v| v.as_str())
            })
            .map(|s| s.to_string());

        let album_name = song
            .get("albumName")
            .and_then(|v| v.as_str())
            .or_else(|| song.get("album").and_then(|a| a.as_str()))
            .or_else(|| {
                song.get("album")
                    .and_then(|a| a.get("name"))
                    .and_then(|v| v.as_str())
            })
            .map(|s| s.to_string());

        let explicit = song
            .get("explicit")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let year = song.get("year").and_then(|v| v.as_i64());
        let liked = song.get("liked").and_then(|v| v.as_bool());
        let liked_date = song.get("likedDate").and_then(|v| v.as_i64());
        let total_play_time = song.get("totalPlayTime").and_then(|v| v.as_i64());
        let in_library = song.get("inLibrary").and_then(|v| v.as_i64());

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let existing = Self::get_song_inner(&conn, &id)?;
        let now = now_ms();

        let eff_duration = duration
            .or_else(|| existing.as_ref().map(|e| e.duration))
            .unwrap_or(-1);
        let eff_thumb = thumbnail_url.or_else(|| existing.as_ref().and_then(|e| e.thumbnail_url.clone()));
        let eff_album_id = album_id.or_else(|| existing.as_ref().and_then(|e| e.album_id.clone()));
        let eff_album_name = album_name.or_else(|| existing.as_ref().and_then(|e| e.album_name.clone()));
        let eff_year = year.or_else(|| existing.as_ref().and_then(|e| e.year));
        let eff_liked = liked
            .unwrap_or_else(|| existing.as_ref().map(|e| e.liked).unwrap_or(false));
        let eff_liked_date = liked_date.or_else(|| existing.as_ref().and_then(|e| e.liked_date));
        let eff_play_time = total_play_time
            .or_else(|| existing.as_ref().map(|e| e.total_play_time))
            .unwrap_or(0);
        let eff_in_library = in_library.or_else(|| existing.as_ref().and_then(|e| e.in_library));
        let eff_created = existing.as_ref().map(|e| e.created_at).unwrap_or(now);

        conn.execute(
            r#"
            INSERT INTO song (
              id, title, artists, duration, thumbnail_url, album_id, album_name,
              explicit, year, liked, liked_date, total_play_time, in_library, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
            ON CONFLICT(id) DO UPDATE SET
              title = excluded.title,
              artists = excluded.artists,
              duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE song.duration END,
              thumbnail_url = COALESCE(excluded.thumbnail_url, song.thumbnail_url),
              album_id = COALESCE(excluded.album_id, song.album_id),
              album_name = COALESCE(excluded.album_name, song.album_name),
              explicit = COALESCE(excluded.explicit, song.explicit),
              year = COALESCE(excluded.year, song.year)
            "#,
            params![
                id,
                title,
                artists_json,
                eff_duration,
                eff_thumb,
                eff_album_id,
                eff_album_name,
                if explicit { 1i64 } else { 0i64 },
                eff_year,
                if eff_liked { 1i64 } else { 0i64 },
                eff_liked_date,
                eff_play_time,
                eff_in_library,
                eff_created,
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(())
    }

    pub fn upsert_db_song(&self, song: &DbSong) -> Result<(), String> {
        let val = serde_json::to_value(song).map_err(|e| e.to_string())?;
        self.upsert_song_value(&val)
    }

    fn map_row_to_song(row: &rusqlite::Row<'_>) -> rusqlite::Result<DbSong> {
        let id: String = row.get("id")?;
        let title: String = row.get::<_, Option<String>>("title")?.unwrap_or_else(|| "Unknown".to_string());
        let artists_raw: String = row.get::<_, Option<String>>("artists")?.unwrap_or_else(|| "[]".to_string());
        let artists: Vec<Artist> = serde_json::from_str(&artists_raw).unwrap_or_else(|_| {
            if artists_raw.trim().is_empty() {
                vec![]
            } else {
                vec![Artist {
                    name: artists_raw,
                    id: None,
                }]
            }
        });
        let duration: i64 = row.get::<_, Option<i64>>("duration")?.unwrap_or(-1);
        let raw_thumbnail_url: Option<String> = row.get("thumbnail_url")?;
        let is_yt_vid = id.len() == 11
            && !id.starts_with("sc:")
            && !id.starts_with("LP_")
            && !id.starts_with("VL")
            && !id.starts_with("UC")
            && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        let thumbnail_url = match raw_thumbnail_url {
            Some(ref u)
                if is_yt_vid
                    && (u.contains("googleusercontent.com") || u.contains("ggpht.com")) =>
            {
                Some(format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg"))
            }
            None if is_yt_vid => Some(format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg")),
            other => other,
        };
        let album_id: Option<String> = row.get("album_id")?;
        let album_name: Option<String> = row.get("album_name")?;
        let explicit: i64 = row.get::<_, Option<i64>>("explicit")?.unwrap_or(0);
        let year: Option<i64> = row.get("year")?;
        let liked: i64 = row.get::<_, Option<i64>>("liked")?.unwrap_or(0);
        let liked_date: Option<i64> = row.get("liked_date")?;
        let total_play_time: i64 = row.get::<_, Option<i64>>("total_play_time")?.unwrap_or(0);
        let in_library: Option<i64> = row.get("in_library")?;
        let created_at: i64 = row.get::<_, Option<i64>>("created_at")?.unwrap_or(0);

        Ok(DbSong {
            id,
            title,
            artists,
            duration,
            thumbnail: thumbnail_url.clone(),
            thumbnail_url,
            album_id,
            album_name,
            explicit: explicit == 1,
            year,
            liked: liked == 1,
            liked_date,
            total_play_time,
            in_library,
            created_at,
        })
    }

    fn get_song_inner(conn: &Connection, id: &str) -> Result<Option<DbSong>, String> {
        conn.query_row("SELECT * FROM song WHERE id = ?1", params![id], Self::map_row_to_song)
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn get_song(&self, id: &str) -> Result<Option<DbSong>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        Self::get_song_inner(&conn, id)
    }

    pub fn is_liked(&self, song_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let liked: Option<i64> = conn
            .query_row(
                "SELECT liked FROM song WHERE id = ?1",
                params![song_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(liked.unwrap_or(0) == 1)
    }

    pub fn set_liked(
        &self,
        song_id: &str,
        liked: bool,
        metadata: Option<&Value>,
    ) -> Result<bool, String> {
        if let Some(meta) = metadata {
            let mut obj = meta.clone();
            if let Some(map) = obj.as_object_mut() {
                map.insert("id".to_string(), Value::String(song_id.to_string()));
                if !map.contains_key("title") {
                    map.insert("title".to_string(), Value::String("Unknown".to_string()));
                }
            }
            let _ = self.upsert_song_value(&obj);
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = now_ms();
        let liked_date: Option<i64> = if liked { Some(now) } else { None };
        conn.execute(
            "UPDATE song SET liked = ?1, liked_date = ?2 WHERE id = ?3",
            params![if liked { 1i64 } else { 0i64 }, liked_date, song_id],
        )
        .map_err(|e| e.to_string())?;

        Ok(liked)
    }

    pub fn toggle_like(&self, song_id: &str, metadata: Option<&Value>) -> Result<bool, String> {
        let current = self.is_liked(song_id)?;
        let next = !current;
        self.set_liked(song_id, next, metadata)
    }

    pub fn get_liked_songs(&self) -> Result<Vec<DbSong>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT * FROM song WHERE liked = 1 ORDER BY liked_date DESC, created_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_row_to_song)
            .map_err(|e| e.to_string())?;
        let mut songs = Vec::new();
        for row in rows {
            songs.push(row.map_err(|e| e.to_string())?);
        }
        Ok(songs)
    }

    pub fn add_history(
        &self,
        song_id: &str,
        play_time_sec: i64,
        metadata: Option<&Value>,
    ) -> Result<(), String> {
        if let Some(meta) = metadata {
            let mut obj = meta.clone();
            if let Some(map) = obj.as_object_mut() {
                map.insert("id".to_string(), Value::String(song_id.to_string()));
                if !map.contains_key("title") {
                    map.insert("title".to_string(), Value::String("Unknown".to_string()));
                }
            }
            let _ = self.upsert_song_value(&obj);
        }

        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let now = now_ms();
        tx.execute(
            "INSERT INTO event (song_id, timestamp, play_time) VALUES (?1, ?2, ?3)",
            params![song_id, now, play_time_sec],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE song SET total_play_time = total_play_time + ?1 WHERE id = ?2",
            params![play_time_sec, song_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_history(&self, limit: i64, offset: i64) -> Result<Vec<DbHistoryEvent>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT e.id as event_id, e.song_id as id, e.timestamp, e.play_time,
                       s.title, s.artists, s.duration, s.thumbnail_url, s.album_id, s.album_name,
                       s.explicit, s.year, s.liked, s.liked_date, s.total_play_time, s.in_library, s.created_at
                FROM event e
                LEFT JOIN song s ON e.song_id = s.id
                ORDER BY e.timestamp DESC
                LIMIT ?1 OFFSET ?2
                "#,
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![limit, offset], |row| {
                let event_id: i64 = row.get("event_id")?;
                let song_id: String = row.get("id")?;
                let timestamp: i64 = row.get("timestamp")?;
                let play_time: i64 = row.get("play_time")?;
                let title: Option<String> = row.get("title")?;

                let song = if title.is_some() {
                    Self::map_row_to_song(row)?
                } else {
                    DbSong {
                        id: song_id.clone(),
                        title: "Bài hát đã lưu".to_string(),
                        artists: vec![],
                        duration: -1,
                        thumbnail_url: None,
                        thumbnail: None,
                        album_id: None,
                        album_name: None,
                        explicit: false,
                        year: None,
                        liked: false,
                        liked_date: None,
                        total_play_time: 0,
                        in_library: None,
                        created_at: 0,
                    }
                };

                Ok(DbHistoryEvent {
                    id: event_id,
                    song_id,
                    timestamp,
                    play_time,
                    song: Some(song),
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn clear_history(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM event", []).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn random_playlist_id() -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        const CHARS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
        let mut x = nanos as u64 ^ 0x5DEECE66Du64;
        let mut s = String::from("LP_");
        for _ in 0..8 {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1);
            let idx = ((x >> 32) as usize) % CHARS.len();
            s.push(CHARS[idx] as char);
        }
        s
    }

    pub fn create_playlist(
        &self,
        name: &str,
        description: Option<&str>,
        thumbnail_url: Option<&str>,
        browse_id: Option<&str>,
    ) -> Result<DbPlaylist, String> {
        let id = Self::random_playlist_id();
        let now = now_ms();
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO playlist (id, name, browse_id, description, thumbnail_url, is_editable, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)
            "#,
            params![id, name, browse_id, description, thumbnail_url, now, now],
        )
        .map_err(|e| e.to_string())?;

        Ok(DbPlaylist {
            id,
            name: name.to_string(),
            browse_id: browse_id.map(|s| s.to_string()),
            description: description.map(|s| s.to_string()),
            thumbnail_url: thumbnail_url.map(|s| s.to_string()),
            is_editable: true,
            song_count: 0,
            created_at: now,
            updated_at: now,
        })
    }

    fn map_row_to_playlist(row: &rusqlite::Row<'_>) -> rusqlite::Result<DbPlaylist> {
        Ok(DbPlaylist {
            id: row.get("id")?,
            name: row.get("name")?,
            browse_id: row.get("browse_id")?,
            description: row.get("description")?,
            thumbnail_url: row.get("thumbnail_url")?,
            is_editable: row.get::<_, Option<i64>>("is_editable")?.unwrap_or(1) == 1,
            song_count: row.get::<_, Option<i64>>("song_count")?.unwrap_or(0),
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }

    pub fn get_playlists(&self) -> Result<Vec<DbPlaylist>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT p.*, COUNT(psm.song_id) as song_count
                FROM playlist p
                LEFT JOIN playlist_song_map psm ON p.id = psm.playlist_id
                GROUP BY p.id
                ORDER BY p.updated_at DESC
                "#,
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], Self::map_row_to_playlist)
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_playlist(&self, id: &str) -> Result<Option<DbPlaylist>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            r#"
            SELECT p.*, COUNT(psm.song_id) as song_count
            FROM playlist p
            LEFT JOIN playlist_song_map psm ON p.id = psm.playlist_id
            WHERE p.id = ?1
            GROUP BY p.id
            "#,
            params![id],
            Self::map_row_to_playlist,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn find_playlist_by_name(&self, name: &str) -> Result<Option<DbPlaylist>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            r#"
            SELECT p.*, COUNT(psm.song_id) as song_count
            FROM playlist p
            LEFT JOIN playlist_song_map psm ON p.id = psm.playlist_id
            WHERE LOWER(p.name) = LOWER(?1)
            GROUP BY p.id
            LIMIT 1
            "#,
            params![name],
            Self::map_row_to_playlist,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn delete_playlist(&self, id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changes = conn
            .execute("DELETE FROM playlist WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(changes > 0)
    }

    pub fn add_song_to_playlist(
        &self,
        playlist_id: &str,
        song_id: &str,
        metadata: Option<&Value>,
    ) -> Result<bool, String> {
        if let Some(meta) = metadata {
            let mut obj = meta.clone();
            if let Some(map) = obj.as_object_mut() {
                map.insert("id".to_string(), Value::String(song_id.to_string()));
                if !map.contains_key("title") {
                    map.insert("title".to_string(), Value::String("Unknown".to_string()));
                }
            }
            let _ = self.upsert_song_value(&obj);
        }

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = now_ms();
        let max_pos: Option<i64> = conn
            .query_row(
                "SELECT MAX(position) FROM playlist_song_map WHERE playlist_id = ?1",
                params![playlist_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        let next_pos = max_pos.unwrap_or(-1) + 1;

        let res = conn.execute(
            r#"
            INSERT INTO playlist_song_map (playlist_id, song_id, position, added_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(playlist_id, song_id) DO NOTHING
            "#,
            params![playlist_id, song_id, next_pos, now],
        );

        match res {
            Ok(_) => {
                let _ = conn.execute(
                    "UPDATE playlist SET updated_at = ?1 WHERE id = ?2",
                    params![now, playlist_id],
                );
                Ok(true)
            }
            Err(_) => Ok(false),
        }
    }

    pub fn remove_song_from_playlist(&self, playlist_id: &str, song_id: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let changes = conn
            .execute(
                "DELETE FROM playlist_song_map WHERE playlist_id = ?1 AND song_id = ?2",
                params![playlist_id, song_id],
            )
            .map_err(|e| e.to_string())?;
        if changes > 0 {
            let _ = conn.execute(
                "UPDATE playlist SET updated_at = ?1 WHERE id = ?2",
                params![now_ms(), playlist_id],
            );
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn replace_song_in_playlist(
        &self,
        playlist_id: &str,
        old_song_id: &str,
        new_song: &Value,
    ) -> Result<bool, String> {
        self.upsert_song_value(new_song)?;
        let new_id = new_song
            .get("id")
            .and_then(|v| v.as_str())
            .or_else(|| new_song.get("videoId").and_then(|v| v.as_str()))
            .unwrap_or("")
            .trim()
            .to_string();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let now = now_ms();
        if !new_id.is_empty() && new_id != old_song_id {
            let _ = conn.execute(
                "DELETE FROM playlist_song_map WHERE playlist_id = ?1 AND song_id = ?2",
                params![playlist_id, new_id],
            );
        }
        let changes = conn
            .execute(
                "UPDATE playlist_song_map SET song_id = ?1 WHERE playlist_id = ?2 AND song_id = ?3",
                params![new_id, playlist_id, old_song_id],
            )
            .map_err(|e| e.to_string())?;
        if changes > 0 {
            let _ = conn.execute(
                "UPDATE playlist SET updated_at = ?1 WHERE id = ?2",
                params![now, playlist_id],
            );
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn clear_playlist_songs(&self, playlist_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM playlist_song_map WHERE playlist_id = ?1",
            params![playlist_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_playlist_songs(&self, playlist_id: &str) -> Result<Vec<DbSong>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT s.*
                FROM playlist_song_map psm
                JOIN song s ON psm.song_id = s.id
                WHERE psm.playlist_id = ?1
                ORDER BY psm.position ASC
                "#,
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![playlist_id], Self::map_row_to_song)
            .map_err(|e| e.to_string())?;
        let mut songs = Vec::new();
        for r in rows {
            songs.push(r.map_err(|e| e.to_string())?);
        }
        Ok(songs)
    }

    pub fn get_cached_lyrics(&self, song_id: &str) -> Result<Option<DbLyricsCache>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT * FROM lyrics_cache WHERE song_id = ?1",
            params![song_id],
            |row| {
                Ok(DbLyricsCache {
                    song_id: row.get("song_id")?,
                    lyrics: row.get("lyrics")?,
                    provider: row.get("provider")?,
                    cached_at: row.get("cached_at")?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn cache_lyrics(&self, song_id: &str, lyrics: &str, provider: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO lyrics_cache (song_id, lyrics, provider, cached_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(song_id) DO UPDATE SET
              lyrics = excluded.lyrics,
              provider = excluded.provider,
              cached_at = excluded.cached_at
            "#,
            params![song_id, lyrics, provider, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO settings (key, value, updated_at)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(key) DO UPDATE SET
              value = excluded.value,
              updated_at = excluded.updated_at
            "#,
            params![key, value, now_ms()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM settings WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn export_backup_json(&self, frontend_settings: Option<Value>) -> Result<Value, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;

        // 1. Export all songs (library, liked, history metadata)
        let mut song_stmt = conn
            .prepare("SELECT * FROM song ORDER BY created_at DESC")
            .map_err(|e| e.to_string())?;
        let song_rows = song_stmt
            .query_map([], Self::map_row_to_song)
            .map_err(|e| e.to_string())?;
        let mut songs = Vec::new();
        for row in song_rows {
            songs.push(row.map_err(|e| e.to_string())?);
        }

        // 2. Export all playlists with ordered song IDs
        let mut pl_stmt = conn
            .prepare(
                r#"
                SELECT p.*, COUNT(psm.song_id) as song_count
                FROM playlist p
                LEFT JOIN playlist_song_map psm ON p.id = psm.playlist_id
                GROUP BY p.id
                ORDER BY p.created_at ASC
                "#,
            )
            .map_err(|e| e.to_string())?;
        let pl_rows = pl_stmt
            .query_map([], Self::map_row_to_playlist)
            .map_err(|e| e.to_string())?;
        let mut playlists_out = Vec::new();
        for row in pl_rows {
            let pl = row.map_err(|e| e.to_string())?;
            let mut ids_stmt = conn
                .prepare(
                    "SELECT song_id FROM playlist_song_map WHERE playlist_id = ?1 ORDER BY position ASC",
                )
                .map_err(|e| e.to_string())?;
            let id_rows = ids_stmt
                .query_map(params![pl.id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut song_ids = Vec::new();
            for sid in id_rows {
                song_ids.push(sid.map_err(|e| e.to_string())?);
            }
            playlists_out.push(json!({
                "id": pl.id,
                "name": pl.name,
                "browseId": pl.browse_id,
                "description": pl.description,
                "thumbnailUrl": pl.thumbnail_url,
                "createdAt": pl.created_at,
                "updatedAt": pl.updated_at,
                "songIds": song_ids,
            }));
        }

        // 3. Playlist pair transitions (no credentials/secrets)
        let transitions = Self::get_all_playlist_transitions_inner(&conn)?;

        // 4. Safe non-sensitive sync settings (strict allowlist only; NEVER export cookies/tokens)
        let read_opt_setting = |k: &str| -> Option<String> {
            if Self::is_sensitive_backup_key(k) {
                return None;
            }
            conn.query_row("SELECT value FROM settings WHERE key = ?1", params![k], |r| r.get(0))
                .optional()
                .ok()
                .flatten()
                .filter(|v: &String| !Self::looks_like_sensitive_value(v))
        };
        let db_settings = json!({
            "spotify_auto_sync": read_opt_setting("spotify_auto_sync"),
            "spotify_sync_playlists": read_opt_setting("spotify_sync_playlists"),
        });

        let sanitized_frontend = frontend_settings.map(Self::sanitize_backup_value);

        Ok(json!({
            "version": 2,
            "app": "Tày Music",
            "exportedAt": now_ms(),
            "songs": songs,
            "playlists": playlists_out,
            "playlistTransitions": transitions,
            "dbSettings": db_settings,
            "frontendSettings": sanitized_frontend,
        }))
    }

    pub fn import_backup_json(&self, backup: &Value) -> Result<BackupImportResult, String> {
        let obj = backup
            .as_object()
            .ok_or_else(|| "File sao lưu JSON không hợp lệ.".to_string())?;

        if !obj.contains_key("songs") && !obj.contains_key("playlists") {
            return Err("File JSON không chứa dữ liệu bài hát hoặc playlist của Tày Music.".to_string());
        }

        let mut songs_restored = 0usize;
        let mut liked_restored = 0usize;
        let mut playlists_restored = 0usize;
        let mut playlist_id_map: HashMap<String, String> = HashMap::new();

        if let Some(songs_arr) = obj.get("songs").and_then(|v| v.as_array()) {
            for song_val in songs_arr {
                if self.upsert_song_value(song_val).is_ok() {
                    songs_restored += 1;
                    if song_val.get("liked").and_then(|v| v.as_bool()) == Some(true) {
                        let sid = song_val
                            .get("id")
                            .or_else(|| song_val.get("videoId"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim();
                        if !sid.is_empty() && self.set_liked(sid, true, None).is_ok() {
                            liked_restored += 1;
                        }
                    }
                }
            }
        }

        if let Some(pls_arr) = obj.get("playlists").and_then(|v| v.as_array()) {
            for pl_val in pls_arr {
                let Some(name) = pl_val.get("name").and_then(|v| v.as_str()).map(|s| s.trim()) else {
                    continue;
                };
                if name.is_empty() {
                    continue;
                }
                let desc = pl_val.get("description").and_then(|v| v.as_str());
                let thumb = pl_val.get("thumbnailUrl").and_then(|v| v.as_str());
                let browse_id = pl_val.get("browseId").and_then(|v| v.as_str());
                let src_id = pl_val.get("id").and_then(|v| v.as_str());

                let target_pl = if let Some(id) = src_id {
                    if let Ok(Some(existing)) = self.get_playlist(id) {
                        existing
                    } else if let Ok(Some(by_name)) = self.find_playlist_by_name(name) {
                        by_name
                    } else {
                        self.create_playlist(name, desc, thumb, browse_id)?
                    }
                } else if let Ok(Some(by_name)) = self.find_playlist_by_name(name) {
                    by_name
                } else {
                    self.create_playlist(name, desc, thumb, browse_id)?
                };

                if let Some(old_id) = src_id {
                    playlist_id_map.insert(old_id.to_string(), target_pl.id.clone());
                }

                playlists_restored += 1;
                if let Some(song_ids) = pl_val.get("songIds").and_then(|v| v.as_array()) {
                    for sid_val in song_ids {
                        if let Some(sid) = sid_val.as_str() {
                            let _ = self.add_song_to_playlist(&target_pl.id, sid, None);
                        }
                    }
                }
            }
        }

        if let Some(tr_arr) = obj.get("playlistTransitions").and_then(|v| v.as_array()) {
            for tr_val in tr_arr {
                if let Ok(mut tr) = serde_json::from_value::<PlaylistTransition>(tr_val.clone()) {
                    if let Some(mapped) = playlist_id_map.get(&tr.playlist_id) {
                        tr.playlist_id = mapped.clone();
                    }
                    let _ = self.upsert_playlist_transition(&tr);
                }
            }
        }

        if let Some(db_settings) = obj.get("dbSettings").and_then(|v| v.as_object()) {
            for key in ["spotify_auto_sync", "spotify_sync_playlists"] {
                if let Some(val) = db_settings.get(key).and_then(|v| v.as_str()) {
                    let _ = self.set_setting(key, val);
                }
            }
        }

        let frontend_settings = obj
            .get("frontendSettings")
            .filter(|v| !v.is_null())
            .cloned()
            .map(Self::sanitize_backup_value);

        Ok(BackupImportResult {
            songs_restored,
            liked_restored,
            playlists_restored,
            frontend_settings,
        })
    }

    pub fn upsert_local_file(&self, rec: &LocalFileRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO local_files (song_id, file_path, mime_type, cover_path, file_size, imported_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            ON CONFLICT(song_id) DO UPDATE SET
                file_path = excluded.file_path,
                mime_type = excluded.mime_type,
                cover_path = COALESCE(excluded.cover_path, local_files.cover_path),
                file_size = excluded.file_size,
                imported_at = excluded.imported_at
            "#,
            params![
                rec.song_id,
                rec.file_path,
                rec.mime_type,
                rec.cover_path,
                rec.file_size as i64,
                rec.imported_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_local_file(&self, song_id: &str) -> Result<Option<LocalFileRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT song_id, file_path, mime_type, cover_path, file_size, imported_at FROM local_files WHERE song_id = ?1",
            params![song_id],
            |row| {
                Ok(LocalFileRecord {
                    song_id: row.get("song_id")?,
                    file_path: row.get("file_path")?,
                    mime_type: row.get("mime_type")?,
                    cover_path: row.get("cover_path")?,
                    file_size: row.get::<_, i64>("file_size")?.max(0) as u64,
                    imported_at: row.get("imported_at")?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn is_sensitive_backup_key(key: &str) -> bool {
        let lower = key.to_ascii_lowercase();
        const SENSITIVE_PATTERNS: [&str; 17] = [
            "cookie",
            "token",
            "secret",
            "api_key",
            "apikey",
            "auth",
            "sapisid",
            "sp_dc",
            "password",
            "passwd",
            "credential",
            "bearer",
            "session",
            "private_key",
            "privatekey",
            "yt_account",
            "spotify_account",
        ];
        if SENSITIVE_PATTERNS.iter().any(|pat| lower.contains(pat)) {
            return true;
        }
        lower.contains("visitordata") || lower.contains("visitor_data") || lower.contains("youtube_account")
    }

    fn looks_like_sensitive_value(s: &str) -> bool {
        s.contains("SAPISID=")
            || s.contains("__Secure-3PAPISID=")
            || s.contains("HSID=")
            || s.contains("sp_dc=")
            || s.contains("Bearer ")
            || s.contains("SAPISIDHASH ")
    }

    pub fn sanitize_backup_value(val: Value) -> Value {
        match val {
            Value::Object(map) => {
                let mut clean = serde_json::Map::new();
                for (k, v) in map {
                    if Self::is_sensitive_backup_key(&k) {
                        continue;
                    }
                    if let Value::String(ref s) = v {
                        if Self::looks_like_sensitive_value(s) {
                            continue;
                        }
                    }
                    clean.insert(k, Self::sanitize_backup_value(v));
                }
                Value::Object(clean)
            }
            Value::Array(arr) => {
                Value::Array(arr.into_iter().map(Self::sanitize_backup_value).collect())
            }
            other => other,
        }
    }

    fn normalize_transition_curve(raw: &str) -> String {
        match raw.trim() {
            "slow-lofi" | "fast-cut" | "linear" => raw.trim().to_string(),
            _ => "equal-power".to_string(),
        }
    }

    fn map_row_to_transition(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlaylistTransition> {
        Ok(PlaylistTransition {
            playlist_id: row.get("playlist_id")?,
            from_track_id: row.get("from_track_id")?,
            to_track_id: row.get("to_track_id")?,
            fade_out_before_end_sec: row.get("fade_out_before_end_sec")?,
            entry_offset_sec: row.get("entry_offset_sec")?,
            overlap_sec: row.get("overlap_sec")?,
            curve: row.get("curve")?,
            updated_at: row.get("updated_at")?,
        })
    }

    fn get_all_playlist_transitions_inner(
        conn: &Connection,
    ) -> Result<Vec<PlaylistTransition>, String> {
        let mut stmt = conn
            .prepare("SELECT * FROM playlist_transitions ORDER BY updated_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::map_row_to_transition)
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_playlist_transitions(
        &self,
        playlist_id: &str,
    ) -> Result<Vec<PlaylistTransition>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT * FROM playlist_transitions WHERE playlist_id = ?1 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![playlist_id], Self::map_row_to_transition)
            .map_err(|e| e.to_string())?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn upsert_playlist_transition(
        &self,
        t: &PlaylistTransition,
    ) -> Result<PlaylistTransition, String> {
        let playlist_id = t.playlist_id.trim().to_string();
        let from_track_id = t.from_track_id.trim().to_string();
        let to_track_id = t.to_track_id.trim().to_string();
        if playlist_id.is_empty() || from_track_id.is_empty() || to_track_id.is_empty() {
            return Err("Thiếu thông tin playlist hoặc ID bài hát.".to_string());
        }

        let fade_out = t.fade_out_before_end_sec.clamp(1.0, 30.0);
        let entry_offset = t.entry_offset_sec.clamp(0.0, 120.0);
        let overlap = t.overlap_sec.clamp(0.5, 15.0);
        let curve = Self::normalize_transition_curve(&t.curve);
        let now = now_ms();

        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            r#"
            INSERT INTO playlist_transitions (
                playlist_id, from_track_id, to_track_id,
                fade_out_before_end_sec, entry_offset_sec, overlap_sec, curve, updated_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            ON CONFLICT(playlist_id, from_track_id, to_track_id) DO UPDATE SET
                fade_out_before_end_sec = excluded.fade_out_before_end_sec,
                entry_offset_sec = excluded.entry_offset_sec,
                overlap_sec = excluded.overlap_sec,
                curve = excluded.curve,
                updated_at = excluded.updated_at
            "#,
            params![
                playlist_id,
                from_track_id,
                to_track_id,
                fade_out,
                entry_offset,
                overlap,
                curve,
                now
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(PlaylistTransition {
            playlist_id,
            from_track_id,
            to_track_id,
            fade_out_before_end_sec: fade_out,
            entry_offset_sec: entry_offset,
            overlap_sec: overlap,
            curve,
            updated_at: now,
        })
    }

    pub fn delete_playlist_transition(
        &self,
        playlist_id: &str,
        from_track_id: &str,
        to_track_id: &str,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let deleted = conn
            .execute(
                "DELETE FROM playlist_transitions WHERE playlist_id = ?1 AND from_track_id = ?2 AND to_track_id = ?3",
                params![playlist_id, from_track_id, to_track_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted > 0)
    }

    pub fn get_rewrap_stats(&self) -> Result<RewrapStats, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;

        let (mut total_listen_secs, total_plays, unique_songs): (i64, i64, i64) = conn
            .query_row(
                r#"
                SELECT
                  COALESCE(SUM(CASE
                    WHEN e.play_time > 0 THEN e.play_time
                    WHEN s.duration > 0 THEN s.duration
                    ELSE 0
                  END), 0),
                  COUNT(*),
                  COUNT(DISTINCT e.song_id)
                FROM event e
                LEFT JOIN song s ON e.song_id = s.id
                "#,
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|e| e.to_string())?;

        if total_plays == 0 {
            let fallback_time: i64 = conn
                .query_row("SELECT COALESCE(SUM(total_play_time), 0) FROM song", [], |r| {
                    r.get(0)
                })
                .unwrap_or(0);
            if fallback_time > 0 {
                total_listen_secs = fallback_time;
            }
        }

        let mut stmt = conn
            .prepare(
                r#"
                SELECT
                  e.song_id,
                  COALESCE(s.title, 'Bài hát đã lưu') AS title,
                  COALESCE(s.artists, '[]') AS artists_raw,
                  s.thumbnail_url,
                  COUNT(*) AS play_count,
                  COALESCE(SUM(CASE
                    WHEN e.play_time > 0 THEN e.play_time
                    WHEN s.duration > 0 THEN s.duration
                    ELSE 0
                  END), 0) AS listen_secs
                FROM event e
                LEFT JOIN song s ON e.song_id = s.id
                GROUP BY e.song_id
                ORDER BY play_count DESC, listen_secs DESC
                "#,
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |row| {
                let song_id: String = row.get(0)?;
                let title: String = row.get(1)?;
                let artists_raw: String = row.get(2)?;
                let raw_thumb: Option<String> = row.get(3)?;
                let play_count: i64 = row.get(4)?;
                let listen_secs: i64 = row.get(5)?;
                Ok((song_id, title, artists_raw, raw_thumb, play_count, listen_secs))
            })
            .map_err(|e| e.to_string())?;

        let mut top_tracks: Vec<RewrapTrackStat> = Vec::new();
        let mut artist_agg: HashMap<String, (i64, i64)> = HashMap::new();
        let mut samples: Vec<RewrapSample> = Vec::new();

        for r in rows {
            let (song_id, title, artists_raw, raw_thumb, play_count, listen_secs) =
                r.map_err(|e| e.to_string())?;

            let artists: Vec<Artist> = serde_json::from_str(&artists_raw).unwrap_or_else(|_| {
                if artists_raw.trim().is_empty() {
                    vec![]
                } else {
                    vec![Artist {
                        name: artists_raw.clone(),
                        id: None,
                    }]
                }
            });

            let is_yt_vid = song_id.len() == 11
                && !song_id.starts_with("sc:")
                && !song_id.starts_with("LP_")
                && !song_id.starts_with("VL")
                && !song_id.starts_with("UC")
                && song_id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            let thumbnail_url = match raw_thumb {
                Some(ref u)
                    if is_yt_vid
                        && (u.contains("googleusercontent.com") || u.contains("ggpht.com")) =>
                {
                    Some(format!("https://i.ytimg.com/vi/{song_id}/mqdefault.jpg"))
                }
                None if is_yt_vid => Some(format!("https://i.ytimg.com/vi/{song_id}/mqdefault.jpg")),
                other => other,
            };

            let primary_artist = artists
                .first()
                .map(|a| a.name.trim().to_string())
                .unwrap_or_default();

            for a in &artists {
                let clean_name = a.name.trim();
                let lower = clean_name.to_ascii_lowercase();
                if clean_name.is_empty() || lower == "unknown" || lower == "nghệ sĩ chưa rõ" {
                    continue;
                }
                let entry = artist_agg.entry(clean_name.to_string()).or_insert((0, 0));
                entry.0 += play_count;
                entry.1 += listen_secs;
            }

            if samples.len() < 300 {
                samples.push(RewrapSample {
                    title: title.clone(),
                    artist: primary_artist,
                    listen_secs,
                });
            }

            if top_tracks.len() < 5 {
                top_tracks.push(RewrapTrackStat {
                    song_id,
                    title,
                    artists,
                    thumbnail_url,
                    play_count,
                    listen_secs,
                });
            }
        }

        let mut top_artists: Vec<RewrapArtistStat> = artist_agg
            .into_iter()
            .map(|(name, (play_count, listen_secs))| RewrapArtistStat {
                name,
                play_count,
                listen_secs,
            })
            .collect();
        top_artists.sort_by(|a, b| {
            b.listen_secs
                .cmp(&a.listen_secs)
                .then_with(|| b.play_count.cmp(&a.play_count))
        });
        top_artists.truncate(5);

        Ok(RewrapStats {
            total_listen_secs,
            total_plays,
            unique_songs,
            top_tracks,
            top_artists,
            samples,
        })
    }
}
