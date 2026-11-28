use chrono::Local;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::RwLock;

pub const MAX_LOG_ENTRIES: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LogCategory {
    Intranet,
    Proxy,
    Sense,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeLogEntry {
    pub time: String,
    pub tag: LogCategory,
    pub msg: String,
}

/// Thread-safe bounded ring buffer for real-time application logs.
#[derive(Debug, Default)]
pub struct LogStore {
    entries: RwLock<VecDeque<RuntimeLogEntry>>,
}

impl LogStore {
    pub fn new() -> Self {
        Self {
            entries: RwLock::new(VecDeque::with_capacity(MAX_LOG_ENTRIES)),
        }
    }

    pub fn push(&self, tag: LogCategory, msg: impl Into<String>) {
        let entry = RuntimeLogEntry {
            time: Local::now().format("%H:%M:%S").to_string(),
            tag,
            msg: msg.into(),
        };
        if let Ok(mut guard) = self.entries.write() {
            if guard.len() >= MAX_LOG_ENTRIES {
                guard.pop_front();
            }
            guard.push_back(entry);
        }
    }

    pub fn list(&self) -> Vec<RuntimeLogEntry> {
        self.entries
            .read()
            .map(|g| g.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.entries.write() {
            guard.clear();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_ring_buffer_capacity_and_clears() {
        let store = LogStore::new();
        for i in 0..(MAX_LOG_ENTRIES + 15) {
            store.push(LogCategory::Proxy, format!("entry-{i}"));
        }
        let all = store.list();
        assert_eq!(all.len(), MAX_LOG_ENTRIES);
        assert_eq!(all.first().unwrap().msg, "entry-15");
        assert_eq!(all.last().unwrap().msg, format!("entry-{}", MAX_LOG_ENTRIES + 14));

        store.clear();
        assert!(store.list().is_empty());
    }
}
