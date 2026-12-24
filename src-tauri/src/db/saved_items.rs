// Saved items: small records a plugin keeps for the user (Live Radio's
// favorite stations), held by the host so a sync provider (the Community
// plugin) can carry them to the user's other devices. Unlike plugin_storage,
// which is private to its plugin and never leaves this device.
//
// An item is (plugin, collection, key) → a JSON value, with the time it last
// changed in unix milliseconds. Removing one keeps a row with no value (a
// tombstone), so the removal reaches the other devices too. Between devices
// the newest change wins. The wire spelling of a collection is
// "<pluginId>/<name>", the form the Community server keys on.
use super::*;
use serde::{Deserialize, Serialize};

/// Largest value, as JSON text. The Community server holds the same limit.
pub const SAVED_VALUE_MAX_BYTES: usize = 8192;
pub const SAVED_KEY_MAX_CHARS: usize = 512;

/// One of a plugin's own items, as `api.saved.list` hands it back.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SavedItem {
    pub key: String,
    /// JSON text.
    pub value: String,
    pub changed_at: i64,
}

/// An item as a sync provider sees it: any plugin's, removals included.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSavedItem {
    /// "<pluginId>/<name>".
    pub collection: String,
    pub key: String,
    /// JSON text, or None for a removal.
    pub value: Option<String>,
    pub changed_at: i64,
}

/// A plugin id or a collection name: lowercase letters, digits, `.`, `_`, `-`,
/// starting with a letter or digit, at most 64 characters.
pub fn valid_saved_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit())
        && name.len() <= 64
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
}

/// "<pluginId>/<name>" → its two parts, when both are valid.
pub fn split_synced_collection(collection: &str) -> Option<(&str, &str)> {
    let (plugin, name) = collection.split_once('/')?;
    (valid_saved_name(plugin) && valid_saved_name(name)).then_some((plugin, name))
}

fn check_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.chars().count() > SAVED_KEY_MAX_CHARS {
        return Err(format!("a saved item's key must be 1–{SAVED_KEY_MAX_CHARS} characters"));
    }
    if key.chars().any(char::is_control) {
        return Err("a saved item's key can't hold control characters".into());
    }
    Ok(())
}

fn check_value(value: &str) -> Result<(), String> {
    if value.len() > SAVED_VALUE_MAX_BYTES {
        return Err(format!("a saved item's value must be at most {SAVED_VALUE_MAX_BYTES} bytes of JSON"));
    }
    serde_json::from_str::<serde_json::Value>(value).map_err(|e| format!("a saved item's value must be JSON: {e}"))?;
    Ok(())
}

fn check_owned(plugin_id: &str, collection: &str) -> Result<(), String> {
    if !valid_saved_name(plugin_id) {
        return Err(format!("plugin id \"{plugin_id}\" can't keep saved items (lowercase letters, digits, . _ - only)"));
    }
    if !valid_saved_name(collection) {
        return Err(format!("\"{collection}\" isn't a collection name: lowercase letters, digits, . _ -, at most 64"));
    }
    Ok(())
}

impl Database {
    /// The plugin's items in one collection, removals left out, by key.
    pub fn saved_list(&self, plugin_id: &str, collection: &str) -> Result<Vec<SavedItem>, String> {
        check_owned(plugin_id, collection)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT key, value, changed_at FROM plugin_saved_items
                 WHERE plugin_id = ?1 AND collection = ?2 AND value IS NOT NULL ORDER BY key",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![plugin_id, collection], |r| {
                Ok(SavedItem { key: r.get(0)?, value: r.get(1)?, changed_at: r.get(2)? })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<SqlResult<Vec<_>>>().map_err(|e| e.to_string())
    }

    /// Save (`Some`) or remove (`None`) one of the plugin's own items. The
    /// change is stamped `now_ms`, or one past the item's last change when the
    /// clock says otherwise, so this device's latest change is always its
    /// newest. Returns the change as a sync provider sends it, or None when
    /// nothing changed (the same value again, or removing what isn't there).
    pub fn saved_write(
        &self,
        plugin_id: &str,
        collection: &str,
        key: &str,
        value: Option<&str>,
        now_ms: i64,
    ) -> Result<Option<SyncedSavedItem>, String> {
        check_owned(plugin_id, collection)?;
        check_key(key)?;
        if let Some(v) = value {
            check_value(v)?;
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let have: Option<(Option<String>, i64)> = conn
            .query_row(
                "SELECT value, changed_at FROM plugin_saved_items WHERE plugin_id = ?1 AND collection = ?2 AND key = ?3",
                params![plugin_id, collection, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let before = have.as_ref().and_then(|(v, _)| v.as_deref());
        if before == value {
            return Ok(None);
        }
        let changed_at = have.map_or(now_ms, |(_, at)| now_ms.max(at + 1));
        conn.execute(
            "INSERT INTO plugin_saved_items (plugin_id, collection, key, value, changed_at) VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(plugin_id, collection, key) DO UPDATE SET value = excluded.value, changed_at = excluded.changed_at",
            params![plugin_id, collection, key, value, changed_at],
        )
        .map_err(|e| e.to_string())?;
        Ok(Some(SyncedSavedItem {
            collection: format!("{plugin_id}/{collection}"),
            key: key.to_string(),
            value: value.map(String::from),
            changed_at,
        }))
    }

    /// Every item of every plugin, removals included: what a sync provider
    /// sends the first time.
    pub fn saved_list_all(&self) -> Result<Vec<SyncedSavedItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT plugin_id, collection, key, value, changed_at FROM plugin_saved_items ORDER BY changed_at")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let plugin: String = r.get(0)?;
                let collection: String = r.get(1)?;
                Ok(SyncedSavedItem {
                    collection: format!("{plugin}/{collection}"),
                    key: r.get(2)?,
                    value: r.get(3)?,
                    changed_at: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<SqlResult<Vec<_>>>().map_err(|e| e.to_string())
    }

    /// Changes another device made: each applied only when newer than this
    /// device's own for the item, so the newest change wins everywhere. Kept
    /// for a plugin that isn't installed here too, so installing it later
    /// finds the user's items. An item that breaks the rules is skipped.
    /// Returns those that changed what the owner sees (a newer time with the
    /// same value is stored but changes nothing to show).
    pub fn saved_apply(&self, items: &[SyncedSavedItem]) -> Result<Vec<SyncedSavedItem>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let mut changed = Vec::new();
        for item in items {
            let Some((plugin, collection)) = split_synced_collection(&item.collection) else {
                log::warn!("Skipped a synced saved item in an invalid collection: {:?}", item.collection);
                continue;
            };
            if let Err(e) = check_key(&item.key).and_then(|_| item.value.as_deref().map_or(Ok(()), check_value)) {
                log::warn!("Skipped a synced saved item in {}: {}", item.collection, e);
                continue;
            }
            let have: Option<(Option<String>, i64)> = tx
                .query_row(
                    "SELECT value, changed_at FROM plugin_saved_items WHERE plugin_id = ?1 AND collection = ?2 AND key = ?3",
                    params![plugin, collection, item.key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if have.as_ref().is_some_and(|(_, at)| item.changed_at <= *at) {
                continue;
            }
            tx.execute(
                "INSERT INTO plugin_saved_items (plugin_id, collection, key, value, changed_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(plugin_id, collection, key) DO UPDATE SET value = excluded.value, changed_at = excluded.changed_at",
                params![plugin, collection, item.key, item.value, item.changed_at],
            )
            .map_err(|e| e.to_string())?;
            if have.and_then(|(v, _)| v) != item.value {
                changed.push(item.clone());
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(collection: &str, key: &str, value: Option<&str>, changed_at: i64) -> SyncedSavedItem {
        SyncedSavedItem { collection: collection.into(), key: key.into(), value: value.map(String::from), changed_at }
    }

    #[test]
    fn names_are_lowercase_slugs() {
        assert!(valid_saved_name("live-radio"));
        assert!(valid_saved_name("favorites"));
        assert!(valid_saved_name("a.b_c-1"));
        assert!(!valid_saved_name(""));
        assert!(!valid_saved_name("-x"));
        assert!(!valid_saved_name("Favorites"));
        assert!(!valid_saved_name("a/b"));
        assert!(!valid_saved_name(&"x".repeat(65)));
        assert_eq!(split_synced_collection("live-radio/favorites"), Some(("live-radio", "favorites")));
        assert_eq!(split_synced_collection("live-radio"), None);
        assert_eq!(split_synced_collection("live-radio/a/b"), None);
    }

    #[test]
    fn a_plugin_saves_lists_and_removes_its_own_items() {
        let db = Database::new_in_memory().unwrap();
        let put = db.saved_write("live-radio", "favorites", "uuid-1", Some(r#"{"name":"FIP"}"#), 1000).unwrap().unwrap();
        assert_eq!(put, item("live-radio/favorites", "uuid-1", Some(r#"{"name":"FIP"}"#), 1000));
        db.saved_write("live-radio", "favorites", "uuid-2", Some("2"), 1000).unwrap();
        db.saved_write("other", "favorites", "uuid-3", Some("3"), 1000).unwrap();
        let keys: Vec<_> = db.saved_list("live-radio", "favorites").unwrap().into_iter().map(|i| i.key).collect();
        assert_eq!(keys, ["uuid-1", "uuid-2"]);

        // The same value again changes nothing.
        assert_eq!(db.saved_write("live-radio", "favorites", "uuid-1", Some(r#"{"name":"FIP"}"#), 2000).unwrap(), None);
        // A removal is kept as a tombstone, stamped after the last change even
        // when the clock went back.
        let gone = db.saved_write("live-radio", "favorites", "uuid-1", None, 500).unwrap().unwrap();
        assert_eq!(gone, item("live-radio/favorites", "uuid-1", None, 1001));
        assert_eq!(db.saved_list("live-radio", "favorites").unwrap().len(), 1);
        assert_eq!(db.saved_write("live-radio", "favorites", "uuid-1", None, 3000).unwrap(), None);
        assert!(db.saved_list_all().unwrap().contains(&gone));
    }

    #[test]
    fn writes_check_names_keys_and_values() {
        let db = Database::new_in_memory().unwrap();
        assert!(db.saved_write("live-radio", "Favorites", "k", Some("1"), 1).is_err());
        assert!(db.saved_write("Live Radio", "favorites", "k", Some("1"), 1).is_err());
        assert!(db.saved_write("live-radio", "favorites", "", Some("1"), 1).is_err());
        assert!(db.saved_write("live-radio", "favorites", "a\nb", Some("1"), 1).is_err());
        assert!(db.saved_write("live-radio", "favorites", "k", Some("not json"), 1).is_err());
        let big = format!("\"{}\"", "x".repeat(SAVED_VALUE_MAX_BYTES));
        assert!(db.saved_write("live-radio", "favorites", "k", Some(&big), 1).is_err());
    }

    #[test]
    fn applied_changes_win_only_when_newer() {
        let db = Database::new_in_memory().unwrap();
        db.saved_write("live-radio", "favorites", "a", Some("1"), 1000).unwrap();
        let changed = db
            .saved_apply(&[
                item("live-radio/favorites", "a", Some("0"), 900), // older: ignored
                item("live-radio/favorites", "b", Some("2"), 900), // new here
                item("not-installed/stuff", "c", Some("3"), 900),  // kept for later
                item("bad", "d", Some("4"), 900),                  // no collection: skipped
                item("live-radio/favorites", "e", Some("nope"), 900), // not JSON: skipped
            ])
            .unwrap();
        assert_eq!(changed.iter().map(|i| i.key.as_str()).collect::<Vec<_>>(), ["b", "c"]);
        assert_eq!(db.saved_list("live-radio", "favorites").unwrap()[0].value, "1");
        assert_eq!(db.saved_list("not-installed", "stuff").unwrap().len(), 1);

        // A newer removal removes; the same state at a newer time changes nothing to show.
        let changed = db
            .saved_apply(&[item("live-radio/favorites", "a", None, 2000), item("live-radio/favorites", "b", Some("2"), 2000)])
            .unwrap();
        assert_eq!(changed, [item("live-radio/favorites", "a", None, 2000)]);
        assert_eq!(db.saved_list("live-radio", "favorites").unwrap().len(), 1);
        // This device's next change is stamped after the applied one.
        let again = db.saved_write("live-radio", "favorites", "b", Some("5"), 1500).unwrap().unwrap();
        assert_eq!(again.changed_at, 2001);
    }
}
