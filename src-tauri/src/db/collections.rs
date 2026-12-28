// Auto-split from db.rs. Shared types/helpers live in db/mod.rs;
// these are inherent `impl Database` methods reachable via `use super::*`.
use super::*;
use crate::models::FieldUpdate;

/// One track to ingest from a manifest (already resolved to metadata + URL).
pub struct ManifestIngestTrack {
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_secs: Option<f64>,
    pub track_number: Option<i32>,
    pub format: Option<String>,
    pub year: Option<i32>,
    /// Direct playable URL — stored verbatim as `tracks.path`.
    pub url: String,
    pub tags: Vec<String>,
}

pub struct ManifestIngestStats {
    pub removed: u64,
}

/// Set a single `tracks` column to `value` for every id in `track_ids`,
/// chunked to stay under SQLite's bound-parameter limit. `column` is always a
/// trusted string literal at the call sites (never user input), so the
/// interpolation is safe.
fn update_track_column<T: rusqlite::types::ToSql + Copy>(
    conn: &rusqlite::Connection,
    track_ids: &[i64],
    column: &str,
    value: T,
) -> SqlResult<()> {
    for chunk in track_ids.chunks(500) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("UPDATE tracks SET {} = ?1 WHERE id IN ({})", column, placeholders);
        let mut params: Vec<&dyn rusqlite::types::ToSql> = Vec::with_capacity(chunk.len() + 1);
        params.push(&value);
        for id in chunk {
            params.push(id);
        }
        conn.execute(&sql, params.as_slice())?;
    }
    Ok(())
}

/// After a year Set, carry it onto every touched album whose tracks now ALL
/// carry that year. `albums.year` is otherwise written only when the row is
/// created (a rescan never refreshes it), so retagging a whole album's year
/// left the album — its card, hero, and Year sort — on the old value.
/// A partial edit (one track of a compilation) stays a track-level override,
/// and Clear deliberately doesn't touch the album: clearing a track's override
/// is what makes the album year resurface.
fn sync_album_year_from_tracks(
    conn: &rusqlite::Connection,
    track_ids: &[i64],
    year: i32,
) -> SqlResult<()> {
    for chunk in track_ids.chunks(500) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "UPDATE albums SET year = ?1 \
             WHERE id IN (SELECT album_id FROM tracks WHERE album_id IS NOT NULL AND id IN ({})) \
             AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = albums.id \
                             AND (t.year IS NULL OR t.year != ?1))",
            placeholders
        );
        let mut params: Vec<&dyn rusqlite::types::ToSql> = Vec::with_capacity(chunk.len() + 1);
        params.push(&year);
        for id in chunk {
            params.push(id);
        }
        conn.execute(&sql, params.as_slice())?;
    }
    Ok(())
}

/// How tag edits are applied in bulk_update_tracks.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TagMode {
    /// Replace each track's tags with exactly `tag_names`.
    Replace,
    /// Add `tag_names` to each track, keeping existing tags.
    Add,
    /// Remove `tag_names` from each track, keeping the rest.
    Remove,
}

impl TagMode {
    /// Parse the mode the command layer receives. There is no default: a
    /// missing or unknown mode is an error, never a silent Replace (which
    /// wipes every other tag on the tracks).
    pub fn parse(s: Option<&str>) -> Result<TagMode, String> {
        match s {
            Some("add") => Ok(TagMode::Add),
            Some("remove") => Ok(TagMode::Remove),
            Some("replace") => Ok(TagMode::Replace),
            Some(other) => Err(format!("unknown tag_mode \"{other}\" — expected add, remove or replace")),
            None => Err("tag_mode is required with tag_names (add, remove or replace)".to_string()),
        }
    }
}

/// What `bulk_update_tracks` does to the tracks' tags.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub enum TagEdit {
    /// Tags are not touched.
    #[default]
    Unchanged,
    /// Each track's tags become exactly these.
    Replace(Vec<String>),
    /// Add `add` to every track and take `remove` off every track; tags named
    /// in neither are kept. The Edit Properties dialog sends its exact delta
    /// this way, so a tag only some of the selected tracks carry survives an
    /// edit that never mentioned it (a Replace would drop it from all).
    Delta { add: Vec<String>, remove: Vec<String> },
}

impl TagEdit {
    /// Build the edit from the command's wire fields: `tag_names` + `tag_mode`
    /// (plugins, the control API) or `tags_add` / `tags_remove` (the dialog's
    /// delta) — one shape or the other, never both.
    pub fn from_fields(
        tag_names: Option<Vec<String>>,
        tag_mode: Option<&str>,
        tags_add: Option<Vec<String>>,
        tags_remove: Option<Vec<String>>,
    ) -> Result<TagEdit, String> {
        if tags_add.is_some() || tags_remove.is_some() {
            if tag_names.is_some() || tag_mode.is_some() {
                return Err("pass tag_names with tag_mode, or tags_add / tags_remove — not both".to_string());
            }
            let add = tags_add.unwrap_or_default();
            let remove = tags_remove.unwrap_or_default();
            // Two empty lists change no tag, so no file's genre is rewritten.
            if add.is_empty() && remove.is_empty() {
                return Ok(TagEdit::Unchanged);
            }
            return Ok(TagEdit::Delta { add, remove });
        }
        // The mode only matters with tag names; without them nothing reads it.
        let Some(names) = tag_names else { return Ok(TagEdit::Unchanged) };
        Ok(match TagMode::parse(tag_mode)? {
            TagMode::Replace => TagEdit::Replace(names),
            TagMode::Add => TagEdit::Delta { add: names, remove: Vec::new() },
            TagMode::Remove => TagEdit::Delta { add: Vec::new(), remove: names },
        })
    }

    pub fn is_unchanged(&self) -> bool {
        matches!(self, TagEdit::Unchanged)
    }
}

/// The tag row named `name`, matched accent- and case-insensitively.
fn find_tag_id_conn(conn: &rusqlite::Connection, name: &str) -> SqlResult<Option<i64>> {
    conn.query_row(
        "SELECT id FROM tags WHERE strip_diacritics(unicode_lower(name)) = strip_diacritics(unicode_lower(?1))",
        params![name],
        |row| row.get(0),
    ).optional()
}

fn find_or_create_tag_ids_conn(conn: &rusqlite::Connection, names: &[String]) -> SqlResult<Vec<i64>> {
    let mut ids = Vec::with_capacity(names.len());
    for name in names {
        let id = match find_tag_id_conn(conn, name)? {
            Some(id) => id,
            None => {
                conn.execute("INSERT INTO tags (name) VALUES (?1)", params![name])?;
                conn.last_insert_rowid()
            }
        };
        ids.push(id);
    }
    Ok(ids)
}

impl Database {

    // --- Collections ---

    pub fn add_collection(
        &self,
        kind: &str,
        name: &str,
        path: Option<&str>,
        url: Option<&str>,
        username: Option<&str>,
        password_token: Option<&str>,
        salt: Option<&str>,
        auth_method: Option<&str>,
    ) -> SqlResult<Collection> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO collections (kind, name, path, url, username, password_token, salt, auth_method)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![kind, name, path, url, username, password_token, salt, auth_method.unwrap_or("token")],
        )?;
        let id = conn.last_insert_rowid();
        Ok(Collection {
            id,
            kind: kind.to_string(),
            name: name.to_string(),
            path: path.map(|s| s.to_string()),
            url: url.map(|s| s.to_string()),
            username: username.map(|s| s.to_string()),
            last_synced_at: None,
            auto_update: false,
            auto_update_interval_mins: 60,
            enabled: true,
            last_sync_duration_secs: None,
            last_sync_error: None,
            server_flavor: None,
            is_network: path.is_some_and(crate::models::is_on_network_volume),
            mount_source: None,
        })
    }

    pub fn remove_collection(&self, collection_id: i64) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM tracks WHERE collection_id = ?1",
            params![collection_id],
        )?;
        conn.execute(
            "DELETE FROM collections WHERE id = ?1",
            params![collection_id],
        )?;
        Ok(())
    }

    pub fn get_collections(&self) -> SqlResult<Vec<Collection>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT id, kind, name, path, url, username, last_synced_at, auto_update, auto_update_interval_mins, enabled, last_sync_duration_secs, last_sync_error, server_flavor, mount_source FROM collections ORDER BY name"
        )?;
        let rows = stmt.query_map([], |row| collection_from_row(row))?;
        rows.collect()
    }

    /// The enabled local collection holding the most tracks of `album` (by
    /// `artist`, as track artist or album artist), else of `artist` alone —
    /// where an imported song belongs so an album isn't split across drives.
    /// Names match like `find_tracks_by_metadata` (accents and case ignored).
    /// `None` when no local collection has either.
    pub fn local_collection_holding(
        &self,
        artist: &str,
        album: Option<&str>,
    ) -> SqlResult<Option<(i64, ImportPlacement)>> {
        let artist = artist.trim();
        if artist.is_empty() {
            return Ok(None);
        }
        let conn = self.reader();
        let artist_v = match_variants(artist);
        let ph = |n: usize| vec!["?"; n].join(", ");
        let best = |sql: &str, params: Vec<String>| -> SqlResult<Option<i64>> {
            let mut stmt = conn.prepare(sql)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(params))?;
            match rows.next()? {
                Some(row) => Ok(Some(row.get(0)?)),
                None => Ok(None),
            }
        };
        let local = "co.kind = 'local' AND co.enabled = 1 AND co.path IS NOT NULL";

        if let Some(album) = album.map(str::trim).filter(|a| !a.is_empty()) {
            let album_v = match_variants(album);
            let sql = format!(
                "SELECT t.collection_id FROM tracks t \
                 JOIN collections co ON co.id = t.collection_id \
                 JOIN albums al ON al.id = t.album_id \
                 LEFT JOIN artists ta ON ta.id = t.artist_id \
                 LEFT JOIN artists aa ON aa.id = al.artist_id \
                 WHERE {local} \
                 AND strip_diacritics(unicode_lower(al.title)) IN ({}) \
                 AND (strip_diacritics(unicode_lower(ta.name)) IN ({}) \
                      OR strip_diacritics(unicode_lower(aa.name)) IN ({})) \
                 GROUP BY t.collection_id ORDER BY COUNT(*) DESC, t.collection_id LIMIT 1",
                ph(album_v.len()), ph(artist_v.len()), ph(artist_v.len())
            );
            if let Some(id) = best(&sql, [album_v, artist_v.clone(), artist_v.clone()].concat())? {
                return Ok(Some((id, ImportPlacement::Album)));
            }
        }

        let sql = format!(
            "SELECT t.collection_id FROM tracks t \
             JOIN collections co ON co.id = t.collection_id \
             JOIN artists ar ON ar.id = t.artist_id \
             WHERE {local} \
             AND strip_diacritics(unicode_lower(ar.name)) IN ({}) \
             GROUP BY t.collection_id ORDER BY COUNT(*) DESC, t.collection_id LIMIT 1",
            ph(artist_v.len())
        );
        Ok(best(&sql, artist_v)?.map(|id| (id, ImportPlacement::Artist)))
    }

    pub fn get_collection_stats(&self) -> SqlResult<Vec<CollectionStats>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(&format!(
            "SELECT collection_id,
                    COUNT(*) as track_count,
                    SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END) as video_count,
                    COALESCE(SUM(file_size), 0) as total_size,
                    COALESCE(SUM(duration_secs), 0.0) as total_duration
             FROM tracks
             WHERE collection_id IS NOT NULL
             GROUP BY collection_id"
        ))?;
        let rows = stmt.query_map([], |row| {
            Ok(CollectionStats {
                collection_id: row.get(0)?,
                track_count: row.get(1)?,
                video_count: row.get(2)?,
                total_size: row.get(3)?,
                total_duration: row.get(4)?,
            })
        })?;
        rows.collect()
    }

    pub fn get_collection_by_id(&self, collection_id: i64) -> SqlResult<Collection> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, kind, name, path, url, username, last_synced_at, auto_update, auto_update_interval_mins, enabled, last_sync_duration_secs, last_sync_error, server_flavor, mount_source FROM collections WHERE id = ?1",
            params![collection_id],
            |row| collection_from_row(row),
        )
    }

    pub fn get_collection_credentials(&self, collection_id: i64) -> SqlResult<CollectionCredentials> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT url, username, password_token, salt, auth_method, server_flavor FROM collections WHERE id = ?1",
            params![collection_id],
            |row| {
                Ok(CollectionCredentials {
                    url: row.get(0)?,
                    username: row.get(1)?,
                    password_token: row.get(2)?,
                    salt: row.get(3)?,
                    auth_method: row.get::<_, Option<String>>(4)?.unwrap_or_else(|| "token".to_string()),
                    server_flavor: row.get(5)?,
                })
            },
        )
    }

    /// Save which server a Jellyfin collection is (`jellyfin::ServerFlavor`
    /// as text). Only ever written from a successful probe.
    /// Record the network share a collection's folder is on. Writes only when
    /// it changed, so calling it on every scan costs nothing.
    pub fn set_collection_mount_source(&self, collection_id: i64, url: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET mount_source = ?2 WHERE id = ?1 AND mount_source IS NOT ?2",
            params![collection_id, url],
        )?;
        Ok(())
    }

    pub fn set_collection_server_flavor(&self, collection_id: i64, flavor: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET server_flavor = ?2 WHERE id = ?1 AND server_flavor IS NOT ?2",
            params![collection_id, flavor],
        )?;
        Ok(())
    }

    pub fn update_collection(
        &self,
        collection_id: i64,
        name: &str,
        auto_update: bool,
        auto_update_interval_mins: i64,
        enabled: bool,
    ) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET name = ?2, auto_update = ?3, auto_update_interval_mins = ?4, enabled = ?5 WHERE id = ?1",
            params![collection_id, name, auto_update as i32, auto_update_interval_mins, enabled as i32],
        )?;
        Ok(())
    }

    /// Replace a subsonic collection's server URL and credentials. Library rows
    /// store only the remote track id — their `subsonic://{host}/…` path is
    /// built from `co.url` at query time (`PATH_EXPR`) — so they follow the new
    /// URL with no rewrite. Stored locations elsewhere do not; see
    /// `rewrite_playlist_source_prefix`.
    ///
    /// Clears a sync error like `clear_collection_sync_error`, sync time included.
    pub fn update_collection_connection(
        &self,
        collection_id: i64,
        url: &str,
        username: &str,
        password_token: &str,
        salt: Option<&str>,
        auth_method: &str,
    ) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET url = ?2, username = ?3, password_token = ?4, salt = ?5, auth_method = ?6, last_synced_at = CASE WHEN last_sync_error IS NULL THEN last_synced_at END, last_sync_error = NULL WHERE id = ?1",
            params![collection_id, url, username, password_token, salt, auth_method],
        )?;
        Ok(())
    }

    /// Re-point saved playlist entries whose `source` starts with `old_prefix`
    /// at `new_prefix`. Playlist entries persist the full location, so without
    /// this a server URL change strands every subsonic entry on the old host.
    /// Returns the number of entries rewritten.
    pub fn rewrite_playlist_source_prefix(&self, old_prefix: &str, new_prefix: &str) -> SqlResult<usize> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE playlist_tracks SET source = ?2 || substr(source, length(?1) + 1) WHERE substr(source, 1, length(?1)) = ?1",
            params![old_prefix, new_prefix],
        )
    }

    /// Rename a collection. Used by manifest sync to apply the manifest's own
    /// display name over the provisional name the collection was created with.
    pub fn set_collection_name(&self, collection_id: i64, name: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET name = ?2 WHERE id = ?1",
            params![collection_id, name],
        )?;
        Ok(())
    }

    pub fn update_collection_synced(&self, collection_id: i64, duration_secs: f64) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET last_synced_at = strftime('%s', 'now'), last_sync_duration_secs = ?2, last_sync_error = NULL WHERE id = ?1",
            params![collection_id, duration_secs],
        )?;
        Ok(())
    }

    pub fn update_collection_sync_error(&self, collection_id: i64, error: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET last_sync_error = ?2, last_synced_at = strftime('%s', 'now') WHERE id = ?1",
            params![collection_id, error],
        )?;
        Ok(())
    }

    /// The server answers again, but nothing was synced. `last_synced_at` then
    /// holds the failed attempt's time, so it goes too: kept, it would read as
    /// a sync that worked and hold the next auto-update back a full interval.
    /// Without an error the time is a real sync's and stays.
    pub fn clear_collection_sync_error(&self, collection_id: i64) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE collections SET last_synced_at = CASE WHEN last_sync_error IS NULL THEN last_synced_at END, last_sync_error = NULL WHERE id = ?1",
            params![collection_id],
        )?;
        Ok(())
    }

    pub fn get_track_paths_for_collection(&self, collection_id: i64) -> SqlResult<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT path FROM tracks WHERE collection_id = ?1")?;
        let rows = stmt.query_map(params![collection_id], |row| row.get(0))?;
        rows.collect()
    }

    /// Full track rows for a collection (with reconstructed paths). Used by the
    /// publish flow to bundle a whole local collection.
    pub fn get_tracks_for_collection(&self, collection_id: i64) -> SqlResult<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let sql = format!("{} WHERE t.collection_id = ?1 ORDER BY t.title", TRACK_SELECT);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![collection_id], |row| track_from_row(row))?;
        rows.collect()
    }

    /// Read the stored HTTP ETag / Last-Modified for a manifest collection (for
    /// conditional re-fetch). Returns `(None, None)` when absent.
    pub fn get_manifest_http_cache(&self, collection_id: i64) -> SqlResult<(Option<String>, Option<String>)> {
        let conn = self.conn.lock().unwrap();
        let r = conn
            .query_row(
                "SELECT etag, last_modified FROM manifest_http_cache WHERE collection_id = ?1",
                params![collection_id],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?)),
            )
            .optional()?;
        Ok(r.unwrap_or((None, None)))
    }

    pub fn set_manifest_http_cache(&self, collection_id: i64, etag: Option<&str>, last_modified: Option<&str>) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO manifest_http_cache (collection_id, etag, last_modified) VALUES (?1, ?2, ?3)
             ON CONFLICT(collection_id) DO UPDATE SET etag = excluded.etag, last_modified = excluded.last_modified",
            params![collection_id, etag, last_modified],
        )?;
        Ok(())
    }

    /// Transactionally ingest a manifest's tracks into `collection_id`: upsert each
    /// track (keyed by URL), replace its tags, maintain the FTS index incrementally,
    /// and prune tracks no longer present. One transaction + incremental FTS (no
    /// global rebuild) keeps a sync O(changed rows), not O(whole library). Returns
    /// the prune count.
    pub fn manifest_ingest(
        &self,
        collection_id: i64,
        items: &[ManifestIngestTrack],
        progress_callback: impl Fn(u64, u64),
    ) -> SqlResult<ManifestIngestStats> {
        let mut conn = self.conn.lock().unwrap();

        // Disabled collections are excluded from FTS (mirrors the full rebuild);
        // we still store their tracks, just not their search-index rows.
        let enabled: bool = conn
            .query_row("SELECT enabled FROM collections WHERE id = ?1", params![collection_id], |r| r.get::<_, i64>(0))
            .optional()?
            .map(|v| v != 0)
            .unwrap_or(true);

        // Existing path -> rowid for this collection (upsert-id lookup + prune diff).
        let existing: std::collections::HashMap<String, i64> = {
            let mut stmt = conn.prepare("SELECT path, id FROM tracks WHERE collection_id = ?1")?;
            let rows = stmt.query_map(params![collection_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
            rows.collect::<SqlResult<_>>()?
        };

        let tx = conn.transaction()?;
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        let total = items.len() as u64;
        let mut done: u64 = 0;

        {
            let get_or_create_named = |table: &str, name: &str| -> SqlResult<i64> {
                let sel = format!(
                    "SELECT id FROM {} WHERE strip_diacritics(unicode_lower(name)) = strip_diacritics(unicode_lower(?1))",
                    table
                );
                if let Some(id) = tx.query_row(&sel, params![name], |r| r.get::<_, i64>(0)).optional()? {
                    return Ok(id);
                }
                tx.execute(&format!("INSERT INTO {} (name) VALUES (?1)", table), params![name])?;
                Ok(tx.last_insert_rowid())
            };
            let get_or_create_album = |title: &str, artist_id: Option<i64>, year: Option<i32>| -> SqlResult<i64> {
                if let Some(id) = tx
                    .query_row(
                        "SELECT id FROM albums WHERE strip_diacritics(unicode_lower(title)) = strip_diacritics(unicode_lower(?1)) AND (artist_id = ?2 OR (?2 IS NULL AND artist_id IS NULL))",
                        params![title, artist_id],
                        |r| r.get::<_, i64>(0),
                    )
                    .optional()?
                {
                    return Ok(id);
                }
                tx.execute("INSERT INTO albums (title, artist_id, year) VALUES (?1, ?2, ?3)", params![title, artist_id, year])?;
                Ok(tx.last_insert_rowid())
            };

            for item in items {
                done += 1;
                if item.title.trim().is_empty() || item.url.trim().is_empty() {
                    if done % 50 == 0 || done == total { progress_callback(done, total); }
                    continue;
                }

                // Blank and placeholder names ("[Unknown Album]") are no tag —
                // see `placeholder_names`.
                let artist_id = match crate::placeholder_names::real_artist_name(item.artist.as_deref()) {
                    Some(a) => Some(get_or_create_named("artists", a)?),
                    None => None,
                };
                let album_id = match crate::placeholder_names::real_album_title(item.album.as_deref()) {
                    Some(al) => Some(get_or_create_album(al, artist_id, item.year)?),
                    None => None,
                };

                tx.execute(
                    &format!(
                        "INSERT INTO tracks (path, title, artist_id, album_id, track_number, duration_secs, format, file_size, modified_at, collection_id, year, media_type)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, NULL, ?8, ?9, {})
                     ON CONFLICT(collection_id, path) DO UPDATE SET
                        title=excluded.title, artist_id=excluded.artist_id, album_id=excluded.album_id,
                        track_number=excluded.track_number, duration_secs=excluded.duration_secs,
                        format=excluded.format, year=excluded.year, media_type=excluded.media_type",
                        super::media_type_from_format_sql("?7")
                    ),
                    params![item.url, item.title, artist_id, album_id, item.track_number, item.duration_secs, item.format, collection_id, item.year],
                )?;
                let track_id: i64 = tx.query_row(
                    "SELECT id FROM tracks WHERE collection_id IS ?1 AND path = ?2",
                    params![collection_id, item.url],
                    |r| r.get(0),
                )?;
                seen.insert(item.url.clone());

                // Replace this track's tags.
                tx.execute("DELETE FROM track_tags WHERE track_id = ?1", params![track_id])?;
                for tag in &item.tags {
                    if tag.trim().is_empty() { continue; }
                    let tag_id = get_or_create_named("tags", tag)?;
                    tx.execute("INSERT OR IGNORE INTO track_tags (track_id, tag_id) VALUES (?1, ?2)", params![track_id, tag_id])?;
                }

                // Incremental FTS: refresh this row (delete + re-insert), mirroring
                // the full rebuild's columns + strip_diacritics + enabled gate.
                // Manifest albums are keyed by the track artist (the format has no
                // albumArtist), so ?3 fills both artist columns.
                tx.execute("DELETE FROM tracks_fts WHERE rowid = ?1", params![track_id])?;
                if enabled {
                    let tag_names = item.tags.join(" ");
                    tx.execute(
                        "INSERT INTO tracks_fts (rowid, title, artist_name, album_artist, album_title, tag_names, path)
                         VALUES (?1, strip_diacritics(?2), strip_diacritics(?3), strip_diacritics(?3), strip_diacritics(?4), strip_diacritics(?5), strip_diacritics(?6))",
                        params![
                            track_id,
                            item.title,
                            item.artist.clone().unwrap_or_default(),
                            item.album.clone().unwrap_or_default(),
                            tag_names,
                            item.url
                        ],
                    )?;
                }

                if done % 50 == 0 || done == total { progress_callback(done, total); }
            }
        }

        // Prune tracks no longer in the manifest. A successful full JSON parse is a
        // complete snapshot, so the seen/not-seen diff is trustworthy.
        let removed_ids: Vec<i64> = existing
            .iter()
            .filter(|(p, _)| !seen.contains(p.as_str()))
            .map(|(_, id)| *id)
            .collect();
        for id in &removed_ids {
            tx.execute("DELETE FROM tracks_fts WHERE rowid = ?1", params![id])?;
            tx.execute("DELETE FROM tracks WHERE id = ?1", params![id])?; // track_tags cascade via FK
        }

        tx.commit()?;
        Ok(ManifestIngestStats { removed: removed_ids.len() as u64 })
    }

    pub fn delete_tracks_by_paths_in_collection(&self, collection_id: i64, paths: &[String]) -> SqlResult<()> {
        if paths.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        for chunk in paths.chunks(500) {
            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "DELETE FROM tracks WHERE collection_id = ?1 AND path IN ({})",
                placeholders
            );
            let mut stmt = conn.prepare(&sql)?;
            let mut params: Vec<&dyn rusqlite::types::ToSql> = Vec::with_capacity(chunk.len() + 1);
            params.push(&collection_id);
            params.extend(chunk.iter().map(|p| p as &dyn rusqlite::types::ToSql));
            stmt.execute(params.as_slice())?;
        }
        Ok(())
    }

    /// Delete every track of `collection_id` whose file lives under `rel_dir`,
    /// a directory path **relative to the collection root** — the form local
    /// tracks store in `tracks.path` (see `PATH_EXPR`). Prefix-matched with a
    /// trailing separator, so `Album` never sweeps `Album Deluxe`. Returns the
    /// removed rows as (id, collection-relative path).
    pub fn delete_tracks_under_dir(&self, collection_id: i64, rel_dir: &str) -> SqlResult<Vec<(i64, String)>> {
        let sep = if rel_dir.contains('\\') && !rel_dir.contains('/') { '\\' } else { std::path::MAIN_SEPARATOR };
        let mut prefix = rel_dir.trim_end_matches(['/', '\\']).to_string();
        prefix.push(sep);
        let conn = self.conn.lock().unwrap();
        let removed: Vec<(i64, String)> = {
            let mut stmt = conn.prepare(
                "SELECT id, path FROM tracks WHERE collection_id = ?1 AND substr(path, 1, ?2) = ?3",
            )?;
            let rows = stmt.query_map(params![collection_id, prefix.chars().count() as i64, prefix], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<SqlResult<Vec<_>>>()?
        };
        Self::delete_track_rows(&conn, &removed)?;
        Ok(removed)
    }

    /// The single-file counterpart of `delete_tracks_under_dir`: the row (if
    /// any) of `collection_id` stored at `rel_path`, removed and returned.
    pub fn delete_track_at_path(&self, collection_id: i64, rel_path: &str) -> SqlResult<Option<(i64, String)>> {
        let conn = self.conn.lock().unwrap();
        let removed: Vec<(i64, String)> = {
            let mut stmt = conn.prepare("SELECT id, path FROM tracks WHERE collection_id = ?1 AND path = ?2")?;
            let rows = stmt.query_map(params![collection_id, rel_path], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<SqlResult<Vec<_>>>()?
        };
        Self::delete_track_rows(&conn, &removed)?;
        Ok(removed.into_iter().next())
    }

    fn delete_track_rows(conn: &rusqlite::Connection, rows: &[(i64, String)]) -> SqlResult<()> {
        for (id, _) in rows {
            conn.execute("DELETE FROM tracks_fts WHERE rowid = ?1", params![id])?;
            conn.execute("DELETE FROM tracks WHERE id = ?1", params![id])?; // track_tags cascade via FK
        }
        Ok(())
    }

    pub fn delete_tracks_by_ids(&self, ids: &[i64]) -> SqlResult<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        for chunk in ids.chunks(500) {
            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!("DELETE FROM tracks WHERE id IN ({})", placeholders);
            let mut stmt = conn.prepare(&sql)?;
            let params: Vec<&dyn rusqlite::types::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::types::ToSql).collect();
            stmt.execute(params.as_slice())?;
        }
        Ok(())
    }

    /// Bulk update metadata fields on multiple tracks in a single transaction.
    /// Returns Vec of (track_id, path, collection_id) for file writing.
    pub fn bulk_update_tracks(
        &self,
        track_ids: &[i64],
        artist_name: FieldUpdate<&str>,
        album_artist_name: FieldUpdate<&str>,
        album_title: FieldUpdate<&str>,
        year: FieldUpdate<i32>,
        title: Option<&str>,
        track_number: FieldUpdate<i32>,
        tags: &TagEdit,
    ) -> SqlResult<Vec<(i64, String, Option<i64>)>> {
        if track_ids.is_empty() {
            return Ok(vec![]);
        }

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        let result = {
            let conn = self.conn.lock().unwrap();
            conn.execute_batch("BEGIN")?;

            let inner = (|| -> SqlResult<Vec<(i64, String, Option<i64>)>> {
                // Step 1: Artist. Set artist_id to a (found/created) artist, or
                // clear it to NULL. `ArtistOutcome::Assigned(target)` records what
                // every track's artist became (`None` = cleared); `Unchanged` means
                // the field was not touched at all.
                #[derive(Clone, Copy)]
                enum ArtistOutcome { Unchanged, Assigned(Option<i64>) }
                let artist_outcome = match artist_name {
                    FieldUpdate::Unchanged => ArtistOutcome::Unchanged,
                    FieldUpdate::Clear => {
                        update_track_column(&conn, track_ids, "artist_id", None::<i64>)?;
                        ArtistOutcome::Assigned(None)
                    }
                    FieldUpdate::Set(name) => {
                        // Respelled: the user's spelling wins over a row that
                        // differs only in case or accents (see the helper).
                        let aid = super::artists::find_or_create_artist_respelled_conn(&conn, name)?;
                        update_track_column(&conn, track_ids, "artist_id", aid)?;
                        ArtistOutcome::Assigned(Some(aid))
                    }
                };

                // Step 1a2: Album artist. The album a track files under is keyed by
                // its *effective album artist* — an explicit album artist when set,
                // else the track artist (the scanner's fallback for untagged files).
                // `Assigned(Some(id))` = explicit; `Assigned(None)` = cleared back
                // to the track-artist fallback; `Unchanged` = field untouched.
                #[derive(Clone, Copy)]
                enum AlbumArtistOutcome { Unchanged, Assigned(Option<i64>) }
                let album_artist_outcome = match album_artist_name {
                    FieldUpdate::Unchanged => AlbumArtistOutcome::Unchanged,
                    FieldUpdate::Clear => AlbumArtistOutcome::Assigned(None),
                    FieldUpdate::Set(name) => {
                        let aid = super::artists::get_or_create_artist_conn(&conn, name)?;
                        // The artist field already spelled this row: when both
                        // fields name it, the artist's spelling stands instead
                        // of the second write silently undoing the first.
                        let aid = if matches!(artist_outcome, ArtistOutcome::Assigned(Some(a)) if a == aid) {
                            aid
                        } else {
                            super::artists::respell_artist_conn(&conn, aid, name)?
                        };
                        AlbumArtistOutcome::Assigned(Some(aid))
                    }
                };

                // Step 1b: When the artist changed (set or cleared) but the album
                // title was NOT touched, move each track's album to one under the
                // new artist target (find or create). `target_aid` may be NULL.
                // Skipped when the album artist was edited too — an explicit album
                // artist owns the filing (Step 1c), and re-filing by track artist
                // here would immediately be undone there.
                if let ArtistOutcome::Assigned(target_aid) = artist_outcome {
                    if matches!(album_title, FieldUpdate::Unchanged)
                        && matches!(album_artist_outcome, AlbumArtistOutcome::Unchanged)
                    {
                        // Collect (track_id, album_title, album_year) for tracks that have albums
                        let mut track_albums: Vec<(i64, String, Option<i32>)> = Vec::new();
                        for chunk in track_ids.chunks(500) {
                            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                            let sql = format!(
                                "SELECT t.id, al.title, al.year FROM tracks t \
                                 JOIN albums al ON t.album_id = al.id \
                                 WHERE t.id IN ({})", placeholders
                            );
                            let mut stmt = conn.prepare(&sql)?;
                            let params: Vec<&dyn rusqlite::types::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::types::ToSql).collect();
                            let rows = stmt.query_map(params.as_slice(), |row| {
                                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, Option<i32>>(2)?))
                            })?;
                            for row in rows {
                                track_albums.push(row?);
                            }
                        }
                        // Group by album title to avoid redundant lookups
                        let mut album_cache: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
                        for (tid, title, album_year) in &track_albums {
                            let album_id = if let Some(&cached_id) = album_cache.get(title) {
                                cached_id
                            } else {
                                // The stored title, not one the user typed: no respell.
                                let id = super::albums::get_or_create_album_conn(&conn, title, target_aid, *album_year)?;
                                album_cache.insert(title.clone(), id);
                                id
                            };
                            conn.execute(
                                "UPDATE tracks SET album_id = ?1 WHERE id = ?2",
                                params![album_id, tid],
                            )?;
                        }
                    }
                }

                // Step 1c: An album-artist edit (album title untouched) re-files each
                // track's album under its new effective owner: the explicit album
                // artist, or — when cleared — the track's own (post-Step-1) artist.
                // This is the in-app fix for a compilation that scanned as per-artist
                // forks: set Album Artist = "Various Artists" on its tracks and the
                // forks converge on one album row.
                if let AlbumArtistOutcome::Assigned(explicit) = album_artist_outcome {
                    if matches!(album_title, FieldUpdate::Unchanged) {
                        let mut rows: Vec<(i64, Option<i64>, String, Option<i32>)> = Vec::new();
                        for chunk in track_ids.chunks(500) {
                            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                            let sql = format!(
                                "SELECT t.id, t.artist_id, al.title, al.year FROM tracks t \
                                 JOIN albums al ON t.album_id = al.id \
                                 WHERE t.id IN ({})", placeholders
                            );
                            let mut stmt = conn.prepare(&sql)?;
                            let params: Vec<&dyn rusqlite::types::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::types::ToSql).collect();
                            let found = stmt.query_map(params.as_slice(), |row| {
                                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?, row.get::<_, String>(2)?, row.get::<_, Option<i32>>(3)?))
                            })?;
                            for row in found {
                                rows.push(row?);
                            }
                        }
                        let mut album_cache: std::collections::HashMap<(String, Option<i64>), i64> = std::collections::HashMap::new();
                        for (tid, track_aid, title, album_year) in &rows {
                            let owner = explicit.or(*track_aid);
                            let key = (title.clone(), owner);
                            let album_id = if let Some(&cached_id) = album_cache.get(&key) {
                                cached_id
                            } else {
                                let id = super::albums::get_or_create_album_conn(&conn, title, owner, *album_year)?;
                                album_cache.insert(key, id);
                                id
                            };
                            conn.execute(
                                "UPDATE tracks SET album_id = ?1 WHERE id = ?2",
                                params![album_id, tid],
                            )?;
                        }
                    }
                }

                // Step 2: Album. Set to a (found/created) album, or clear to NULL.
                // The album-creation year follows the `year` field: Set → that
                // year, Clear → none, Unchanged → inherit the track's old album year.
                match album_title {
                    FieldUpdate::Unchanged => {}
                    FieldUpdate::Clear => {
                        update_track_column(&conn, track_ids, "album_id", None::<i64>)?;
                    }
                    // An explicit album artist keys the new album for ALL tracks,
                    // whatever their (possibly untouched, possibly varied) track
                    // artists — that's what makes "title + Various Artists" a
                    // one-step compilation merge. Cleared/untouched falls through
                    // to the track-artist-derived keying below.
                    FieldUpdate::Set(title) if matches!(album_artist_outcome, AlbumArtistOutcome::Assigned(Some(_))) => {
                        let AlbumArtistOutcome::Assigned(owner) = album_artist_outcome else { unreachable!() };
                        let album_year = match year {
                            FieldUpdate::Set(y) => Some(y),
                            FieldUpdate::Clear => None,
                            FieldUpdate::Unchanged => conn.query_row(
                                "SELECT al.year FROM tracks t JOIN albums al ON t.album_id = al.id WHERE t.id = ?1 AND al.year IS NOT NULL",
                                params![track_ids[0]],
                                |row| row.get(0),
                            ).optional().ok().flatten(),
                        };
                        let album_id = super::albums::find_or_create_album_respelled_conn(&conn, title, owner, album_year)?;
                        update_track_column(&conn, track_ids, "album_id", album_id)?;
                    }
                    FieldUpdate::Set(title) => match artist_outcome {
                        ArtistOutcome::Assigned(target_aid) => {
                            // All tracks now share `target_aid` (possibly NULL) — one album.
                            let album_year = match year {
                                FieldUpdate::Set(y) => Some(y),
                                FieldUpdate::Clear => None,
                                FieldUpdate::Unchanged => conn.query_row(
                                    "SELECT al.year FROM tracks t JOIN albums al ON t.album_id = al.id WHERE t.id = ?1 AND al.year IS NOT NULL",
                                    params![track_ids[0]],
                                    |row| row.get(0),
                                ).optional().ok().flatten(),
                            };
                            let album_id = super::albums::find_or_create_album_respelled_conn(&conn, title, target_aid, album_year)?;
                            update_track_column(&conn, track_ids, "album_id", album_id)?;
                        }
                        ArtistOutcome::Unchanged => {
                            // Artist was NOT changed — group tracks by the album
                            // artist their album is filed under now, falling back
                            // to the track artist (no album, or the album artist
                            // was just cleared). Grouping by the track artist
                            // alone split a "Various Artists" compilation into
                            // one album per performer on a mere title edit.
                            let owner_expr = if matches!(album_artist_outcome, AlbumArtistOutcome::Unchanged) {
                                "COALESCE(al.artist_id, t.artist_id)"
                            } else {
                                "t.artist_id"
                            };
                            let mut artist_groups: std::collections::HashMap<Option<i64>, Vec<i64>> = std::collections::HashMap::new();
                            for chunk in track_ids.chunks(500) {
                                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                                let sql = format!(
                                    "SELECT t.id, {} FROM tracks t LEFT JOIN albums al ON al.id = t.album_id WHERE t.id IN ({})",
                                    owner_expr, placeholders
                                );
                                let mut stmt = conn.prepare(&sql)?;
                                let params: Vec<&dyn rusqlite::types::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::types::ToSql).collect();
                                let rows = stmt.query_map(params.as_slice(), |row| {
                                    Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?))
                                })?;
                                for row in rows {
                                    let (tid, aid) = row?;
                                    artist_groups.entry(aid).or_default().push(tid);
                                }
                            }
                            for (aid, tids) in &artist_groups {
                                let album_year = match year {
                                    FieldUpdate::Set(y) => Some(y),
                                    FieldUpdate::Clear => None,
                                    FieldUpdate::Unchanged => conn.query_row(
                                        "SELECT al.year FROM tracks t JOIN albums al ON t.album_id = al.id WHERE t.id = ?1 AND al.year IS NOT NULL",
                                        params![tids[0]],
                                        |row| row.get(0),
                                    ).optional().ok().flatten(),
                                };
                                let album_id = super::albums::find_or_create_album_respelled_conn(&conn, title, *aid, album_year)?;
                                update_track_column(&conn, tids, "album_id", album_id)?;
                            }
                        }
                    },
                }

                // Step 3: Year (on the track row)
                match year {
                    FieldUpdate::Unchanged => {}
                    FieldUpdate::Clear => update_track_column(&conn, track_ids, "year", None::<i32>)?,
                    FieldUpdate::Set(y) => {
                        update_track_column(&conn, track_ids, "year", y)?;
                        sync_album_year_from_tracks(&conn, track_ids, y)?;
                    }
                }

                // Step 3b: Title (single-value, applied to all given ids). Title is
                // never cleared — a track always needs one.
                if let Some(t) = title {
                    update_track_column(&conn, track_ids, "title", t)?;
                }

                // Step 3c: Track number
                match track_number {
                    FieldUpdate::Unchanged => {}
                    FieldUpdate::Clear => update_track_column(&conn, track_ids, "track_number", None::<i32>)?,
                    FieldUpdate::Set(n) => update_track_column(&conn, track_ids, "track_number", n)?,
                }

                // Step 4: Tags
                match tags {
                    TagEdit::Unchanged => {}
                    TagEdit::Replace(names) => {
                        let tag_ids = find_or_create_tag_ids_conn(&conn, names)?;
                        for &tid in track_ids {
                            conn.execute("DELETE FROM track_tags WHERE track_id = ?1", params![tid])?;
                            for &tag_id in &tag_ids {
                                conn.execute(
                                    "INSERT OR IGNORE INTO track_tags (track_id, tag_id) VALUES (?1, ?2)",
                                    params![tid, tag_id],
                                )?;
                            }
                        }
                    }
                    TagEdit::Delta { add, remove } => {
                        // Removing a tag nobody has is a no-op — never a new
                        // empty tag row (the old Remove mode created one).
                        for name in remove {
                            let Some(tag_id) = find_tag_id_conn(&conn, name)? else { continue };
                            for &tid in track_ids {
                                conn.execute(
                                    "DELETE FROM track_tags WHERE track_id = ?1 AND tag_id = ?2",
                                    params![tid, tag_id],
                                )?;
                            }
                        }
                        let tag_ids = find_or_create_tag_ids_conn(&conn, add)?;
                        for &tid in track_ids {
                            for &tag_id in &tag_ids {
                                conn.execute(
                                    "INSERT OR IGNORE INTO track_tags (track_id, tag_id) VALUES (?1, ?2)",
                                    params![tid, tag_id],
                                )?;
                            }
                        }
                    }
                }

                // Step 5: Update modified_at
                for chunk in track_ids.chunks(500) {
                    let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                    let sql = format!("UPDATE tracks SET modified_at = ?1 WHERE id IN ({})", placeholders);
                    let mut all_params: Vec<Box<dyn rusqlite::types::ToSql>> = vec![Box::new(now)];
                    all_params.extend(chunk.iter().map(|id| Box::new(*id) as Box<dyn rusqlite::types::ToSql>));
                    let param_refs: Vec<&dyn rusqlite::types::ToSql> = all_params.iter().map(|p| p.as_ref()).collect();
                    conn.execute(&sql, param_refs.as_slice())?;
                }

                // Step 6: Collect track info for file writing (reconstruct full URI)
                let mut results: Vec<(i64, String, Option<i64>)> = Vec::new();
                for chunk in track_ids.chunks(500) {
                    let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                    let sql = format!(
                        "SELECT t.id, {}, t.collection_id \
                         FROM tracks t LEFT JOIN collections co ON t.collection_id = co.id \
                         WHERE t.id IN ({})",
                        PATH_EXPR, placeholders
                    );
                    let mut stmt = conn.prepare(&sql)?;
                    let params: Vec<&dyn rusqlite::types::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::types::ToSql).collect();
                    let rows = stmt.query_map(params.as_slice(), |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<i64>>(2)?,
                        ))
                    })?;
                    for row in rows {
                        results.push(row?);
                    }
                }

                // Step 7: Commit
                conn.execute_batch("COMMIT")?;
                Ok(results)
            })();

            match inner {
                Ok(results) => Ok(results),
                Err(e) => {
                    let _ = conn.execute_batch("ROLLBACK");
                    Err(e)
                }
            }
        }; // lock dropped here

        // Step 7 continued: recompute counts and rebuild FTS after lock is released
        if result.is_ok() {
            self.recompute_counts()?;
            self.rebuild_fts()?;
        }

        result
    }
}

#[cfg(test)]
mod tests {
    use crate::db::Database;

    /// A manifest's placeholder album / artist ingest as none, like a scan's.
    #[test]
    fn test_manifest_placeholder_names_ingest_as_no_tag() {
        let db = Database::new_in_memory().unwrap();
        let cid = db
            .add_collection("manifest", "Catalog", None, Some("https://example.com/m.json"), None, None, None, None)
            .unwrap()
            .id;
        let item = |title: &str, artist: &str, album: &str| super::ManifestIngestTrack {
            title: title.into(),
            artist: Some(artist.into()),
            album: Some(album.into()),
            duration_secs: None,
            track_number: None,
            format: None,
            year: None,
            url: format!("https://example.com/{title}.mp3"),
            tags: Vec::new(),
        };
        db.manifest_ingest(cid, &[item("one", "Mono", "[Unknown Album]"), item("two", "Unknown Artist", "Hymn")], |_, _| {})
            .unwrap();

        let tracks = db.get_tracks_for_collection(cid).unwrap();
        let one = tracks.iter().find(|t| t.title == "one").unwrap();
        assert_eq!(one.album_id, None);
        assert_eq!(one.artist_name.as_deref(), Some("Mono"));
        let two = tracks.iter().find(|t| t.title == "two").unwrap();
        assert_eq!(two.artist_id, None);
        assert_eq!(two.album_title.as_deref(), Some("Hymn"));
    }

    /// The plugin cleanup path drops the rows under a folder — and only under
    /// it. A prefix without the trailing separator would also take
    /// "Album Deluxe" when asked for "Album"; a scan that ran between the
    /// failed download and the cleanup is exactly when this runs. Paths are
    /// collection-relative, as local tracks store them.
    #[test]
    fn test_delete_tracks_under_dir_is_folder_scoped() {
        let db = Database::new_in_memory().unwrap();
        let local = db
            .add_collection("local", "music", Some("/music"), None, None, None, None, None)
            .unwrap();
        let other = db
            .add_collection("local", "more", Some("/more"), None, None, None, None, None)
            .unwrap();
        let artist = db.get_or_create_artist("Someone").unwrap();
        // Rows hold the path as the OS writes it: backslashes on Windows.
        let native = |rel: &str| rel.replace('/', std::path::MAIN_SEPARATOR_STR);
        let add = |rel: &str, col: i64| {
            let rel = &native(rel);
            db.upsert_track(rel, rel, Some(artist), None, None, None, Some("mp3"), None, None, Some(col), None)
                .unwrap()
        };
        let in_album_1 = add("Album/01.mp3", local.id);
        let in_album_2 = add("Album/disc2/01.mp3", local.id);
        let deluxe = add("Album Deluxe/01.mp3", local.id);
        let sibling = add("Other/01.mp3", local.id);
        let other_collection = add("Album/01.mp3", other.id);

        let mut removed = db.delete_tracks_under_dir(local.id, "Album").unwrap();
        removed.sort();
        assert_eq!(removed, vec![
            (in_album_1, native("Album/01.mp3")),
            (in_album_2, native("Album/disc2/01.mp3")),
        ]);

        let alive = |id: i64| db.get_tracks_by_ids(&[id]).unwrap().len() == 1;
        assert!(!alive(in_album_1));
        assert!(!alive(in_album_2));
        assert!(alive(deluxe), "a folder sharing the prefix must survive");
        assert!(alive(sibling));
        assert!(alive(other_collection), "another collection's identical relative path must survive");

        // A trailing separator on the input is tolerated, and a miss is zero.
        assert!(db.delete_tracks_under_dir(local.id, "Nothing/").unwrap().is_empty());

        // One file: only that collection's row, reported back.
        assert_eq!(db.delete_track_at_path(local.id, &native("Other/01.mp3")).unwrap(), Some((sibling, native("Other/01.mp3"))));
        assert!(!alive(sibling));
        assert!(alive(other_collection));
        assert_eq!(db.delete_track_at_path(local.id, &native("Other/01.mp3")).unwrap(), None);
    }
}
