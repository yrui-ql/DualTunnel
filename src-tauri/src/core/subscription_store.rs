use serde_yaml::Value;
use std::fs;
use std::path::{Path, PathBuf};

/// Validates that raw subscription text is valid YAML containing at least one proxy node.
/// Rejects HTML error pages (e.g. 403/502), empty responses, or malformed YAML.
pub fn validate_subscription_yaml(raw: &str) -> Result<usize, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("订阅内容为空".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("<!doctype") || lower.starts_with("<html") {
        return Err("订阅返回了 HTML 错误页，已拒绝覆盖本地配置".to_string());
    }

    let doc: Value = serde_yaml::from_str(trimmed).map_err(|e| format!("YAML 解析失败: {e}"))?;
    let root = doc
        .as_mapping()
        .ok_or_else(|| "订阅根节点必须是 YAML 映射".to_string())?;
    let proxies = root
        .get(&Value::String("proxies".into()))
        .and_then(|v| v.as_sequence())
        .ok_or_else(|| "订阅缺少有效的 proxies 节点列表".to_string())?;
    if proxies.is_empty() {
        return Err("订阅 proxies 节点列表为空".to_string());
    }
    Ok(proxies.len())
}

/// Atomically updates `subscription.yaml` with validation and `.bak` backup for rollback.
pub fn atomic_update_subscription(mihomo_dir: &Path, raw: &str) -> Result<usize, String> {
    let count = validate_subscription_yaml(raw)?;
    fs::create_dir_all(mihomo_dir).map_err(|e| format!("创建配置目录失败: {e}"))?;

    let target = mihomo_dir.join("subscription.yaml");
    let tmp = mihomo_dir.join("subscription.yaml.tmp");
    let bak = mihomo_dir.join("subscription.yaml.bak");

    fs::write(&tmp, raw).map_err(|e| format!("写入临时订阅失败: {e}"))?;
    if target.exists() {
        fs::copy(&target, &bak).map_err(|e| format!("备份旧订阅失败: {e}"))?;
    }
    fs::rename(&tmp, &target).map_err(|e| format!("原子替换订阅失败: {e}"))?;
    Ok(count)
}

/// Rolls back `subscription.yaml` from `subscription.yaml.bak` if available.
pub fn rollback_subscription(mihomo_dir: &Path) -> Result<PathBuf, String> {
    let target = mihomo_dir.join("subscription.yaml");
    let bak = mihomo_dir.join("subscription.yaml.bak");
    if !bak.exists() {
        return Err("没有可回滚的历史订阅备份".to_string());
    }
    fs::copy(&bak, &target).map_err(|e| format!("回滚订阅失败: {e}"))?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn rejects_html_error_page_without_corrupting_existing_subscription() {
        let dir = tempdir().unwrap();
        let valid_v1 = "proxies:\n  - name: Node-1\n    type: trojan\n";
        assert_eq!(atomic_update_subscription(dir.path(), valid_v1).unwrap(), 1);

        let html_err = "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>";
        assert!(atomic_update_subscription(dir.path(), html_err).is_err());

        // Existing valid subscription remains untouched
        let current = fs::read_to_string(dir.path().join("subscription.yaml")).unwrap();
        assert_eq!(current, valid_v1);
    }

    #[test]
    fn creates_backup_and_rolls_back_cleanly() {
        let dir = tempdir().unwrap();
        let v1 = "proxies:\n  - name: Old-Node\n    type: vless\n";
        let v2 = "proxies:\n  - name: New-Node\n    type: trojan\n  - name: New-Node-2\n    type: hy2\n";

        assert_eq!(atomic_update_subscription(dir.path(), v1).unwrap(), 1);
        assert_eq!(atomic_update_subscription(dir.path(), v2).unwrap(), 2);

        rollback_subscription(dir.path()).unwrap();
        let restored = fs::read_to_string(dir.path().join("subscription.yaml")).unwrap();
        assert_eq!(restored, v1);
    }
}
