use serde::{Deserialize, Serialize};
use serde_yaml::{Mapping, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SubscriptionKind {
    Remote,
    Local,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionProfile {
    pub id: String,
    pub name: String,
    pub url: String,
    pub kind: SubscriptionKind,
    pub enabled: bool,
    /// 0 = manual only; >0 = auto-refresh every N hours.
    pub update_interval_hours: u32,
    pub last_updated_unix: Option<i64>,
    pub node_count: usize,
}

/// Validates that raw subscription text is valid YAML containing at least one proxy node.
/// Rejects HTML error pages (e.g. 403/502), empty responses, or malformed YAML.
pub fn validate_subscription_yaml(raw: &str) -> Result<usize, String> {
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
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
    let clean = raw.trim_start_matches('\u{feff}');
    let count = validate_subscription_yaml(clean)?;
    fs::create_dir_all(mihomo_dir).map_err(|e| format!("创建配置目录失败: {e}"))?;

    let target = mihomo_dir.join("subscription.yaml");
    let tmp = mihomo_dir.join("subscription.yaml.tmp");
    let bak = mihomo_dir.join("subscription.yaml.bak");

    fs::write(&tmp, clean).map_err(|e| format!("写入临时订阅失败: {e}"))?;
    if target.exists() {
        fs::copy(&target, &bak).map_err(|e| format!("备份旧订阅失败: {e}"))?;
    }
    fs::rename(&tmp, &target).map_err(|e| format!("原子替换订阅失败: {e}"))?;
    Ok(count)
}

/// Saves a single subscription profile's raw YAML under `<mihomo_dir>/subs/<id>.yaml` atomically.
pub fn save_profile_yaml(mihomo_dir: &Path, profile_id: &str, raw: &str) -> Result<usize, String> {
    let clean = raw.trim_start_matches('\u{feff}');
    let count = validate_subscription_yaml(clean)?;
    let subs_dir = mihomo_dir.join("subs");
    fs::create_dir_all(&subs_dir).map_err(|e| format!("创建订阅目录失败: {e}"))?;

    let target = subs_dir.join(format!("{profile_id}.yaml"));
    let tmp = subs_dir.join(format!("{profile_id}.yaml.tmp"));
    let bak = subs_dir.join(format!("{profile_id}.yaml.bak"));

    fs::write(&tmp, clean).map_err(|e| format!("写入临时订阅失败: {e}"))?;
    if target.exists() {
        let _ = fs::copy(&target, &bak);
    }
    fs::rename(&tmp, &target).map_err(|e| format!("原子替换订阅失败: {e}"))?;
    Ok(count)
}

pub fn delete_profile_yaml(mihomo_dir: &Path, profile_id: &str) {
    let subs_dir = mihomo_dir.join("subs");
    let _ = fs::remove_file(subs_dir.join(format!("{profile_id}.yaml")));
    let _ = fs::remove_file(subs_dir.join(format!("{profile_id}.yaml.bak")));
}

/// Compiles all `enabled` subscriptions into `<mihomo_dir>/subscription.yaml`.
/// - 1 enabled subscription: copied verbatim (preserves exact groups & rules).
/// - 2+ enabled subscriptions: merges all proxies (deduplicating conflicting names),
///   injects merged nodes into Selector/URLTest groups of the primary profile, and adds
///   a per-subscription Selector group for each secondary subscription.
pub fn compile_enabled_subscriptions(
    mihomo_dir: &Path,
    profiles: &[SubscriptionProfile],
) -> Result<usize, String> {
    let subs_dir = mihomo_dir.join("subs");
    let mut active_docs: Vec<(&SubscriptionProfile, String)> = Vec::new();

    for p in profiles.iter().filter(|p| p.enabled) {
        let path = subs_dir.join(format!("{}.yaml", p.id));
        if let Ok(raw) = fs::read_to_string(&path) {
            if validate_subscription_yaml(&raw).is_ok() {
                active_docs.push((p, raw));
            }
        }
    }

    if active_docs.is_empty() {
        return Err("没有已启用的有效订阅，请先添加或启用至少一个订阅".to_string());
    }

    if active_docs.len() == 1 {
        return atomic_update_subscription(mihomo_dir, &active_docs[0].1);
    }

    let merged_yaml = merge_multiple_subscriptions(&active_docs)?;
    atomic_update_subscription(mihomo_dir, &merged_yaml)
}

fn merge_multiple_subscriptions(docs: &[(&SubscriptionProfile, String)]) -> Result<String, String> {
    let mut base: Value = serde_yaml::from_str(docs[0].1.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("解析主订阅失败: {e}"))?;
    let base_root = base
        .as_mapping_mut()
        .ok_or_else(|| "主订阅根节点无效".to_string())?;

    let mut seen_names: HashSet<String> = HashSet::new();
    let mut all_new_names: Vec<String> = Vec::new();
    let mut secondary_groups: Vec<(String, Vec<String>)> = Vec::new();

    if let Some(Value::Sequence(base_proxies)) = base_root.get(&Value::String("proxies".into())) {
        for p in base_proxies {
            if let Some(name) = p
                .as_mapping()
                .and_then(|m| m.get(&Value::String("name".into())))
                .and_then(|v| v.as_str())
            {
                seen_names.insert(name.to_string());
            }
        }
    }

    let mut extra_proxies: Vec<Value> = Vec::new();

    for (prof, raw) in docs.iter().skip(1) {
        let Ok(doc) = serde_yaml::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
            continue;
        };
        let Some(proxies) = doc
            .as_mapping()
            .and_then(|m| m.get(&Value::String("proxies".into())))
            .and_then(|v| v.as_sequence())
        else {
            continue;
        };

        let mut this_sub_names = Vec::new();
        for item in proxies {
            let mut cloned = item.clone();
            if let Some(map) = cloned.as_mapping_mut() {
                if let Some(orig) = map
                    .get(&Value::String("name".into()))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
                {
                    let final_name = if seen_names.contains(&orig) {
                        let candidate = format!("[{}] {}", prof.name, orig);
                        if seen_names.contains(&candidate) {
                            format!("[{}-{}] {}", prof.name, seen_names.len(), orig)
                        } else {
                            candidate
                        }
                    } else {
                        orig
                    };
                    seen_names.insert(final_name.clone());
                    map.insert(
                        Value::String("name".into()),
                        Value::String(final_name.clone()),
                    );
                    this_sub_names.push(final_name.clone());
                    all_new_names.push(final_name);
                    extra_proxies.push(cloned);
                }
            }
        }

        if !this_sub_names.is_empty() {
            secondary_groups.push((prof.name.clone(), this_sub_names));
        }
    }

    // Append merged proxies to base `proxies`
    if let Some(Value::Sequence(base_proxies)) =
        base_root.get_mut(&Value::String("proxies".into()))
    {
        base_proxies.extend(extra_proxies);
    }

    // Inject secondary node names into base Selector / URLTest groups and add per-sub groups
    if let Some(Value::Sequence(groups)) = base_root.get_mut(&Value::String("proxy-groups".into()))
    {
        for g in groups.iter_mut() {
            if let Some(gmap) = g.as_mapping_mut() {
                let gtype = gmap
                    .get(&Value::String("type".into()))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if matches!(gtype, "select" | "url-test" | "fallback") {
                    if let Some(Value::Sequence(plist)) =
                        gmap.get_mut(&Value::String("proxies".into()))
                    {
                        for name in &all_new_names {
                            if !plist.iter().any(|x| x.as_str() == Some(name.as_str())) {
                                plist.push(Value::String(name.clone()));
                            }
                        }
                    }
                }
            }
        }

        for (sub_name, names) in secondary_groups {
            let mut gmap = Mapping::new();
            gmap.insert(Value::String("name".into()), Value::String(sub_name));
            gmap.insert(Value::String("type".into()), Value::String("select".into()));
            gmap.insert(
                Value::String("proxies".into()),
                Value::Sequence(names.into_iter().map(Value::String).collect()),
            );
            groups.push(Value::Mapping(gmap));
        }
    }

    serde_yaml::to_string(&base).map_err(|e| format!("序列化合并订阅失败: {e}"))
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

    #[test]
    fn merges_multiple_enabled_subscriptions_and_deduplicates_names() {
        let dir = tempdir().unwrap();
        let sub1 = "proxies:\n  - name: HK-01\n    type: trojan\nproxy-groups:\n  - name: Proxy\n    type: select\n    proxies:\n      - HK-01\nrules:\n  - MATCH,Proxy\n";
        let sub2 = "proxies:\n  - name: HK-01\n    type: vless\n  - name: SG-01\n    type: hy2\n";

        assert_eq!(save_profile_yaml(dir.path(), "s1", sub1).unwrap(), 1);
        assert_eq!(save_profile_yaml(dir.path(), "s2", sub2).unwrap(), 2);

        let profiles = vec![
            SubscriptionProfile {
                id: "s1".into(),
                name: "SubA".into(),
                url: "https://a.example.org".into(),
                kind: SubscriptionKind::Remote,
                enabled: true,
                update_interval_hours: 24,
                last_updated_unix: None,
                node_count: 1,
            },
            SubscriptionProfile {
                id: "s2".into(),
                name: "SubB".into(),
                url: "https://b.example.org".into(),
                kind: SubscriptionKind::Remote,
                enabled: true,
                update_interval_hours: 24,
                last_updated_unix: None,
                node_count: 2,
            },
        ];

        let total = compile_enabled_subscriptions(dir.path(), &profiles).unwrap();
        assert_eq!(total, 3);

        let compiled = fs::read_to_string(dir.path().join("subscription.yaml")).unwrap();
        assert!(compiled.contains("[SubB] HK-01"));
        assert!(compiled.contains("SG-01"));
    }
}
