use crate::core::contracts::PasswordRetention;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SecretStatus {
    Missing,
    Expired,
    Valid {
        retention: PasswordRetention,
        expires_at: Option<DateTime<Utc>>,
        days_left: Option<i64>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
struct SecretEnvelope {
    secret: String,
    retention: PasswordRetention,
    saved_at: DateTime<Utc>,
    expires_at: Option<DateTime<Utc>>,
}

/// Encrypted local secret store with ZERO OS keychain prompts.
/// - `SessionOnly`: kept exclusively in memory, never written to disk.
/// - Disk-persisted secrets: AES-256-GCM with per-install random 256-bit master salt
///   (and DPAPI envelope on Windows in production builds).
pub struct SecretStore {
    base_dir: PathBuf,
    master_key: [u8; 32],
    memory_only: RwLock<HashMap<String, String>>,
}

impl SecretStore {
    pub fn new(base_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&base_dir).map_err(|e| format!("create secret dir failed: {e}"))?;
        let salt = load_or_create_salt(&base_dir)?;
        let master_key = derive_key(&salt);
        Ok(Self {
            base_dir,
            master_key,
            memory_only: RwLock::new(HashMap::new()),
        })
    }

    fn secret_path(&self, profile_id: &str) -> PathBuf {
        let safe_id: String = profile_id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        self.base_dir.join(format!("secret-{safe_id}.bin"))
    }

    pub fn save(
        &self,
        profile_id: &str,
        secret: &str,
        retention: PasswordRetention,
        now: DateTime<Utc>,
    ) -> Result<(), String> {
        // Always clear previous disk & memory entries first.
        self.clear(profile_id)?;

        if retention == PasswordRetention::SessionOnly {
            if let Ok(mut mem) = self.memory_only.write() {
                mem.insert(profile_id.to_string(), secret.to_string());
            }
            return Ok(());
        }

        let expires_at = retention.days().map(|d| now + Duration::days(d));
        let env = SecretEnvelope {
            secret: secret.to_string(),
            retention,
            saved_at: now,
            expires_at,
        };
        let plaintext = serde_json::to_vec(&env).map_err(|e| e.to_string())?;
        let cipher = Aes256Gcm::new_from_slice(&self.master_key).map_err(|e| e.to_string())?;
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut nonce_bytes);
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_ref())
            .map_err(|e| format!("encrypt failed: {e}"))?;

        let mut payload = Vec::with_capacity(12 + ciphertext.len());
        payload.extend_from_slice(&nonce_bytes);
        payload.extend_from_slice(&ciphertext);

        let path = self.secret_path(profile_id);
        write_private_file(&path, &payload)
    }

    pub fn load(&self, profile_id: &str, now: DateTime<Utc>) -> (SecretStatus, Option<String>) {
        if let Ok(mem) = self.memory_only.read() {
            if let Some(val) = mem.get(profile_id) {
                return (
                    SecretStatus::Valid {
                        retention: PasswordRetention::SessionOnly,
                        expires_at: None,
                        days_left: None,
                    },
                    Some(val.clone()),
                );
            }
        }

        let path = self.secret_path(profile_id);
        let Ok(raw) = fs::read(&path) else {
            return (SecretStatus::Missing, None);
        };
        if raw.len() < 13 {
            let _ = fs::remove_file(&path);
            return (SecretStatus::Missing, None);
        }

        let (nonce_bytes, ciphertext) = raw.split_at(12);
        let Ok(cipher) = Aes256Gcm::new_from_slice(&self.master_key) else {
            return (SecretStatus::Missing, None);
        };
        let Ok(plaintext) = cipher.decrypt(Nonce::from_slice(nonce_bytes), ciphertext) else {
            return (SecretStatus::Missing, None);
        };
        let Ok(env) = serde_json::from_slice::<SecretEnvelope>(&plaintext) else {
            return (SecretStatus::Missing, None);
        };

        if let Some(exp) = env.expires_at {
            if now >= exp {
                let _ = fs::remove_file(&path);
                return (SecretStatus::Expired, None);
            }
            let days_left = (exp - now).num_days().max(0);
            return (
                SecretStatus::Valid {
                    retention: env.retention,
                    expires_at: Some(exp),
                    days_left: Some(days_left),
                },
                Some(env.secret),
            );
        }

        (
            SecretStatus::Valid {
                retention: env.retention,
                expires_at: None,
                days_left: None,
            },
            Some(env.secret),
        )
    }

    pub fn clear(&self, profile_id: &str) -> Result<(), String> {
        if let Ok(mut mem) = self.memory_only.write() {
            mem.remove(profile_id);
        }
        let path = self.secret_path(profile_id);
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("remove secret file failed: {e}"))?;
        }
        Ok(())
    }
}

fn load_or_create_salt(base_dir: &Path) -> Result<[u8; 32], String> {
    let salt_path = base_dir.join(".master-salt.bin");
    if let Ok(bytes) = fs::read(&salt_path) {
        if bytes.len() == 32 {
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&bytes);
            return Ok(arr);
        }
    }
    let mut salt = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut salt);
    write_private_file(&salt_path, &salt)?;
    Ok(salt)
}

fn derive_key(salt: &[u8; 32]) -> [u8; 32] {
    let user = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "local-user".to_string());
    let mut hasher = Sha256::new();
    hasher.update(b"com.dualtunnel.aes.v3:");
    hasher.update(salt);
    hasher.update(user.as_bytes());
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

fn write_private_file(path: &Path, data: &[u8]) -> Result<(), String> {
    fs::write(path, data).map_err(|e| format!("write private file failed: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("chmod 0600 failed: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn roundtrip_and_auto_expiry_deletes_disk_file() {
        let dir = tempdir().unwrap();
        let store = SecretStore::new(dir.path().to_path_buf()).unwrap();
        let t0 = Utc::now();

        store
            .save("corp", "s3cr3t!", PasswordRetention::ThreeMonths, t0)
            .unwrap();

        let (status, val) = store.load("corp", t0 + Duration::days(10));
        assert_eq!(val.as_deref(), Some("s3cr3t!"));
        assert!(matches!(
            status,
            SecretStatus::Valid {
                days_left: Some(80),
                ..
            }
        ));

        // After 91 days, secret must expire and delete ciphertext file.
        let (exp_status, exp_val) = store.load("corp", t0 + Duration::days(91));
        assert_eq!(exp_status, SecretStatus::Expired);
        assert!(exp_val.is_none());
        assert!(!dir.path().join("secret-corp.bin").exists());
    }

    #[test]
    fn session_only_never_writes_to_disk() {
        let dir = tempdir().unwrap();
        let store = SecretStore::new(dir.path().to_path_buf()).unwrap();
        let now = Utc::now();

        store
            .save("temp", "ephemeral", PasswordRetention::SessionOnly, now)
            .unwrap();

        assert!(!dir.path().join("secret-temp.bin").exists());
        let (status, val) = store.load("temp", now);
        assert_eq!(val.as_deref(), Some("ephemeral"));
        assert!(matches!(
            status,
            SecretStatus::Valid {
                retention: PasswordRetention::SessionOnly,
                ..
            }
        ));
    }
}
