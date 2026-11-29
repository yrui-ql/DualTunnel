use crate::core::config_store::CustomRule;
use crate::core::contracts::CoexistenceHints;
use crate::core::leak_guard::{LeakGuardConfig, LeakGuardMode};
use serde_yaml::{Mapping, Value};
use std::fs;
use std::path::Path;

const PUBLIC_DNS: [&str; 2] = ["223.5.5.5", "119.29.29.29"];

const CHINA_DIRECT_SAFETY_RULES: [&str; 17] = [
    "GEOIP,LAN,DIRECT",
    "DOMAIN-SUFFIX,douyin.com,DIRECT",
    "DOMAIN-SUFFIX,douyincdn.com,DIRECT",
    "DOMAIN-SUFFIX,douyinvod.com,DIRECT",
    "DOMAIN-SUFFIX,douyinpic.com,DIRECT",
    "DOMAIN-SUFFIX,bytedance.com,DIRECT",
    "DOMAIN-SUFFIX,byteimg.com,DIRECT",
    "DOMAIN-SUFFIX,snssdk.com,DIRECT",
    "DOMAIN-SUFFIX,weixin.qq.com,DIRECT",
    "DOMAIN-SUFFIX,wechat.com,DIRECT",
    "DOMAIN-SUFFIX,qq.com,DIRECT",
    "DOMAIN-SUFFIX,alipay.com,DIRECT",
    "DOMAIN-SUFFIX,taobao.com,DIRECT",
    "DOMAIN-SUFFIX,jd.com,DIRECT",
    "DOMAIN-SUFFIX,bilibili.com,DIRECT",
    "DOMAIN-SUFFIX,baidu.com,DIRECT",
    "GEOIP,CN,DIRECT",
];

/// Merges `CoexistenceHints`, optional `probe_address` IP, and `LeakGuardConfig`
/// into a copy of `subscription.yaml` and writes `runtime.yaml`.
/// Original `subscription.yaml` is strictly read-only.
pub fn merge_subscription_to_runtime(
    subscription_path: &Path,
    runtime_path: &Path,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
) -> Result<(), String> {
    merge_subscription_with_guard(
        subscription_path,
        runtime_path,
        hints,
        probe_address,
        mixed_port,
        &LeakGuardConfig::default(),
    )
}

pub fn merge_subscription_with_guard(
    subscription_path: &Path,
    runtime_path: &Path,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
    leak_guard: &LeakGuardConfig,
) -> Result<(), String> {
    let raw = fs::read_to_string(subscription_path)
        .map_err(|e| format!("read subscription.yaml failed: {e}"))?;
    let merged = merge_yaml_string(&raw, hints, probe_address, mixed_port, leak_guard)?;
    fs::write(runtime_path, merged).map_err(|e| format!("write runtime.yaml failed: {e}"))
}

pub fn merge_subscription_with_controller(
    subscription_path: &Path,
    runtime_path: &Path,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
    leak_guard: &LeakGuardConfig,
    controller_addr: Option<&str>,
    controller_secret: Option<&str>,
) -> Result<(), String> {
    merge_subscription_full(
        subscription_path,
        runtime_path,
        hints,
        probe_address,
        mixed_port,
        leak_guard,
        controller_addr,
        controller_secret,
        &[],
        true,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn merge_subscription_full(
    subscription_path: &Path,
    runtime_path: &Path,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
    leak_guard: &LeakGuardConfig,
    controller_addr: Option<&str>,
    controller_secret: Option<&str>,
    custom_rules: &[CustomRule],
    china_direct_guard: bool,
) -> Result<(), String> {
    let raw = fs::read_to_string(subscription_path)
        .map_err(|e| format!("read subscription.yaml failed: {e}"))?;
    let merged = merge_yaml_string_full(
        &raw,
        hints,
        probe_address,
        mixed_port,
        leak_guard,
        controller_addr,
        controller_secret,
        custom_rules,
        china_direct_guard,
    )?;
    fs::write(runtime_path, merged).map_err(|e| format!("write runtime.yaml failed: {e}"))
}

pub fn merge_yaml_string(
    subscription_yaml: &str,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
    leak_guard: &LeakGuardConfig,
) -> Result<String, String> {
    merge_yaml_string_full(
        subscription_yaml,
        hints,
        probe_address,
        mixed_port,
        leak_guard,
        None,
        None,
        &[],
        false,
    )
}

pub fn merge_yaml_string_with_controller(
    subscription_yaml: &str,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
    leak_guard: &LeakGuardConfig,
    controller_addr: Option<&str>,
    controller_secret: Option<&str>,
) -> Result<String, String> {
    merge_yaml_string_full(
        subscription_yaml,
        hints,
        probe_address,
        mixed_port,
        leak_guard,
        controller_addr,
        controller_secret,
        &[],
        true,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn merge_yaml_string_full(
    subscription_yaml: &str,
    hints: &CoexistenceHints,
    probe_address: Option<&str>,
    mixed_port: u16,
    leak_guard: &LeakGuardConfig,
    controller_addr: Option<&str>,
    controller_secret: Option<&str>,
    custom_rules: &[CustomRule],
    china_direct_guard: bool,
) -> Result<String, String> {
    let mut doc: Value =
        serde_yaml::from_str(subscription_yaml).map_err(|e| format!("invalid YAML: {e}"))?;
    let root = doc
        .as_mapping_mut()
        .ok_or_else(|| "YAML root must be a mapping".to_string())?;

    root.insert(
        Value::String("mixed-port".into()),
        Value::Number(mixed_port.into()),
    );
    // Strip legacy controller pipes/sockets from migrated configs (e.g. Clash Verge)
    root.remove(&Value::String("external-controller-pipe".into()));
    root.remove(&Value::String("external-controller-unix".into()));
    root.remove(&Value::String("port".into()));
    root.remove(&Value::String("socks-port".into()));

    if let Some(addr) = controller_addr {
        root.insert(
            Value::String("external-controller".into()),
            Value::String(addr.to_string()),
        );
    }
    if let Some(sec) = controller_secret {
        root.insert(
            Value::String("secret".into()),
            Value::String(sec.to_string()),
        );
    }

    if leak_guard.block_ipv6_leak {
        root.insert(Value::String("ipv6".into()), Value::Bool(false));
    }

    // 1. DNS fake-ip-filter & nameserver-policy
    let dns = ensure_mapping(root, "dns");
    let fake_ip = ensure_sequence(dns, "fake-ip-filter");
    for domain in hints.gateway_domains.iter().chain(hints.intranet_domains.iter()) {
        push_unique_string(fake_ip, domain);
    }

    let ns_policy = ensure_mapping(dns, "nameserver-policy");
    let public_dns_val = Value::Sequence(
        PUBLIC_DNS
            .iter()
            .map(|s| Value::String((*s).to_string()))
            .collect(),
    );
    for domain in &hints.gateway_domains {
        ns_policy.insert(Value::String(domain.clone()), public_dns_val.clone());
    }
    if !hints.intranet_dns.is_empty() {
        let intra_dns_val = Value::Sequence(
            hints
                .intranet_dns
                .iter()
                .map(|s| Value::String(s.clone()))
                .collect(),
        );
        for domain in &hints.intranet_domains {
            ns_policy.insert(Value::String(domain.clone()), intra_dns_val.clone());
        }
    }

    // 2. TUN route-exclude-address (gateway CIDRs + probe IP /32 to prevent TUN hijacking probes)
    // Default tun.enable to false for non-elevated startup unless explicitly enabled
    let tun = ensure_mapping(root, "tun");
    tun.insert(Value::String("enable".into()), Value::Bool(false));
    let exclude = ensure_sequence(tun, "route-exclude-address");
    for cidr in &hints.gateway_cidrs {
        push_unique_string(exclude, cidr);
    }
    if let Some(probe) = probe_address {
        if let Some(ip_cidr) = extract_probe_ip_cidr(probe) {
            push_unique_string(exclude, &ip_cidr);
        }
    }

    // 3. Relay exit (dialer-proxy) for clean dedicated exit IP
    if leak_guard.relay_exit.enabled
        && !leak_guard.relay_exit.entry_group.trim().is_empty()
        && !leak_guard.relay_exit.exit_proxy_name.trim().is_empty()
    {
        if let Some(Value::Sequence(proxies)) = root.get_mut(&Value::String("proxies".into())) {
            for item in proxies.iter_mut() {
                if let Some(map) = item.as_mapping_mut() {
                    let is_target = map
                        .get(&Value::String("name".into()))
                        .and_then(|v| v.as_str())
                        == Some(leak_guard.relay_exit.exit_proxy_name.trim());
                    if is_target {
                        map.insert(
                            Value::String("dialer-proxy".into()),
                            Value::String(leak_guard.relay_exit.entry_group.trim().to_string()),
                        );
                    }
                }
            }
        }
    }

    // 4. Region-locked fail-closed fallback group (NEVER falls back to DIRECT)
    if leak_guard.mode != LeakGuardMode::Off && leak_guard.safe_region_group.enabled {
        let srg = &leak_guard.safe_region_group;
        let groups = ensure_sequence(root, "proxy-groups");

        // Remove any previous injected group with the same name
        groups.retain(|g| {
            g.as_mapping()
                .and_then(|m| m.get(&Value::String("name".into())))
                .and_then(|v| v.as_str())
                != Some(srg.group_name.as_str())
        });

        let mut proxies_list: Vec<Value> = srg
            .candidate_nodes
            .iter()
            .filter(|n| !n.trim().is_empty() && !n.trim().eq_ignore_ascii_case("DIRECT"))
            .map(|n| Value::String(n.trim().to_string()))
            .collect();
        // Hard Fail-Closed terminal action: REJECT (0ms IP leak prevention)
        proxies_list.push(Value::String("REJECT".to_string()));

        let mut group_map = Mapping::new();
        group_map.insert(
            Value::String("name".into()),
            Value::String(srg.group_name.clone()),
        );
        group_map.insert(Value::String("type".into()), Value::String("fallback".into()));
        group_map.insert(
            Value::String("url".into()),
            Value::String("https://www.gstatic.com/generate_204".into()),
        );
        group_map.insert(
            Value::String("interval".into()),
            Value::Number(srg.health_check_interval_sec.max(10).into()),
        );
        group_map.insert(Value::String("proxies".into()), Value::Sequence(proxies_list));
        groups.insert(0, Value::Mapping(group_map));

        // Pin strict domains to the top of `rules` so they never hit MATCH,DIRECT
        if !srg.strict_domains.is_empty() {
            let rules = ensure_sequence(root, "rules");
            for domain in srg.strict_domains.iter().rev() {
                let d = domain.trim();
                if d.is_empty() {
                    continue;
                }
                let rule_str = format!("DOMAIN-SUFFIX,{d},{}", srg.group_name);
                if !rules.iter().any(|r| r.as_str() == Some(rule_str.as_str())) {
                    rules.insert(0, Value::String(rule_str));
                }
            }
        }
    }

    // 5. China direct safety net (inserted ahead of MATCH so domestic sites like Douyin/WeChat never break)
    if china_direct_guard {
        let rules = ensure_sequence(root, "rules");
        let insert_pos = rules
            .iter()
            .position(|r| {
                r.as_str()
                    .map(|s| s.trim().to_ascii_uppercase().starts_with("MATCH,"))
                    .unwrap_or(false)
            })
            .unwrap_or(rules.len());
        let mut offset = 0usize;
        for guard_rule in CHINA_DIRECT_SAFETY_RULES {
            if !rules.iter().any(|r| {
                r.as_str()
                    .map(|s| s.eq_ignore_ascii_case(guard_rule))
                    .unwrap_or(false)
            }) {
                rules.insert(insert_pos + offset, Value::String(guard_rule.to_string()));
                offset += 1;
            }
        }
    }

    // 6. User custom rules (highest priority — always prepended to the very top of `rules`)
    if !custom_rules.is_empty() {
        let primary_group = find_primary_proxy_group(root);
        let rules = ensure_sequence(root, "rules");
        for rule in custom_rules.iter().rev() {
            if !rule.enabled {
                continue;
            }
            let rtype = rule.rule_type.trim().to_ascii_uppercase();
            let payload = rule.payload.trim();
            if rtype.is_empty() || payload.is_empty() {
                continue;
            }
            let target = match rule.action.trim().to_ascii_uppercase().as_str() {
                "DIRECT" => "DIRECT".to_string(),
                "REJECT" => "REJECT".to_string(),
                "PROXY" => primary_group.clone(),
                other if !other.is_empty() => rule.action.trim().to_string(),
                _ => primary_group.clone(),
            };
            let formatted = if (rtype == "IP-CIDR" || rtype == "IP-CIDR6")
                && !payload.to_ascii_lowercase().contains("no-resolve")
            {
                format!("{rtype},{payload},{target},no-resolve")
            } else {
                format!("{rtype},{payload},{target}")
            };
            rules.retain(|r| {
                !r.as_str()
                    .map(|s| s.eq_ignore_ascii_case(&formatted))
                    .unwrap_or(false)
            });
            rules.insert(0, Value::String(formatted));
        }
    }

    serde_yaml::to_string(&doc).map_err(|e| format!("serialize runtime.yaml failed: {e}"))
}

fn find_primary_proxy_group(root: &Mapping) -> String {
    if let Some(Value::Sequence(groups)) = root.get(&Value::String("proxy-groups".into())) {
        for g in groups {
            if let Some(m) = g.as_mapping() {
                let gtype = m
                    .get(&Value::String("type".into()))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if gtype == "select" {
                    if let Some(name) = m.get(&Value::String("name".into())).and_then(|v| v.as_str())
                    {
                        return name.to_string();
                    }
                }
            }
        }
        if let Some(name) = groups
            .first()
            .and_then(|g| g.as_mapping())
            .and_then(|m| m.get(&Value::String("name".into())))
            .and_then(|v| v.as_str())
        {
            return name.to_string();
        }
    }
    "Proxy".to_string()
}

fn ensure_mapping<'a>(parent: &'a mut Mapping, key: &str) -> &'a mut Mapping {
    let k = Value::String(key.to_string());
    if !parent.get(&k).map(|v| v.is_mapping()).unwrap_or(false) {
        parent.insert(k.clone(), Value::Mapping(Mapping::new()));
    }
    parent.get_mut(&k).unwrap().as_mapping_mut().unwrap()
}

fn ensure_sequence<'a>(parent: &'a mut Mapping, key: &str) -> &'a mut Vec<Value> {
    let k = Value::String(key.to_string());
    if !parent.get(&k).map(|v| v.is_sequence()).unwrap_or(false) {
        parent.insert(k.clone(), Value::Sequence(Vec::new()));
    }
    parent.get_mut(&k).unwrap().as_sequence_mut().unwrap()
}

fn push_unique_string(seq: &mut Vec<Value>, item: &str) {
    let trimmed = item.trim();
    if trimmed.is_empty() {
        return;
    }
    let exists = seq.iter().any(|v| v.as_str() == Some(trimmed));
    if !exists {
        seq.push(Value::String(trimmed.to_string()));
    }
}

fn extract_probe_ip_cidr(probe_address: &str) -> Option<String> {
    let host = probe_address.split(':').next()?.trim();
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok()) {
        Some(format!("{host}/32"))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::leak_guard::{RelayExitConfig, SafeRegionGroupConfig};
    use tempfile::tempdir;

    #[test]
    fn merges_hints_and_probe_ip_without_modifying_original_subscription() {
        let dir = tempdir().unwrap();
        let sub_path = dir.path().join("subscription.yaml");
        let run_path = dir.path().join("runtime.yaml");

        let original = "mixed-port: 7890\ndns:\n  fake-ip-filter:\n    - '*.lan'\n";
        fs::write(&sub_path, original).unwrap();

        let hints = CoexistenceHints {
            gateway_domains: vec!["vpn.example.com".into()],
            gateway_cidrs: vec!["203.0.113.0/24".into()],
            intranet_domains: vec!["*.corp.internal".into()],
            intranet_dns: vec!["10.0.0.53".into()],
            pause_tun_on_connect: false,
        };

        merge_subscription_to_runtime(&sub_path, &run_path, &hints, Some("10.0.0.1:443"), 7897)
            .unwrap();

        assert_eq!(fs::read_to_string(&sub_path).unwrap(), original);

        let runtime: Value =
            serde_yaml::from_str(&fs::read_to_string(&run_path).unwrap()).unwrap();
        assert_eq!(runtime["mixed-port"].as_u64(), Some(7897));
        assert_eq!(runtime["ipv6"].as_bool(), Some(false));

        let excludes = runtime["tun"]["route-exclude-address"].as_sequence().unwrap();
        assert!(excludes.iter().any(|v| v.as_str() == Some("10.0.0.1/32")));
    }

    #[test]
    fn injects_region_locked_fail_closed_group_and_relay_dialer_proxy() {
        let sub = "proxies:\n  - name: Clean-JP-Exit\n    type: socks5\nrules:\n  - MATCH,DIRECT\n";
        let guard = LeakGuardConfig {
            mode: LeakGuardMode::FailClosed,
            block_ipv6_leak: true,
            allowed_exit_countries: vec!["JP".into()],
            blocked_exit_countries: vec![],
            safe_region_group: SafeRegionGroupConfig {
                enabled: true,
                group_name: "Safe-JP".into(),
                candidate_nodes: vec!["JP-01".into(), "DIRECT".into(), "JP-02".into()],
                health_check_interval_sec: 20,
                strict_domains: vec!["openai.com".into()],
            },
            relay_exit: RelayExitConfig {
                enabled: true,
                entry_group: "Transit".into(),
                exit_proxy_name: "Clean-JP-Exit".into(),
            },
            notify_on_block: true,
        };

        let out = merge_yaml_string(sub, &CoexistenceHints::default(), None, 7897, &guard).unwrap();
        let doc: Value = serde_yaml::from_str(&out).unwrap();

        // Relay dialer-proxy injected
        assert_eq!(
            doc["proxies"][0]["dialer-proxy"].as_str(),
            Some("Transit")
        );

        // Safe group strips DIRECT and terminates with REJECT
        let group_proxies = doc["proxy-groups"][0]["proxies"].as_sequence().unwrap();
        let names: Vec<&str> = group_proxies.iter().filter_map(|v| v.as_str()).collect();
        assert_eq!(names, vec!["JP-01", "JP-02", "REJECT"]);

        // Strict domain pinned ahead of MATCH,DIRECT
        assert_eq!(
            doc["rules"][0].as_str(),
            Some("DOMAIN-SUFFIX,openai.com,Safe-JP")
        );
    }

    #[test]
    fn injects_custom_rules_ahead_of_subscription_and_china_direct_guard() {
        let sub = "proxy-groups:\n  - name: MainSelect\n    type: select\n    proxies: [DIRECT]\nrules:\n  - DOMAIN-SUFFIX,example.org,MainSelect\n  - MATCH,MainSelect\n";
        let custom = vec![
            CustomRule {
                id: "r1".into(),
                rule_type: "DOMAIN-SUFFIX".into(),
                payload: "my-intranet.local".into(),
                action: "DIRECT".into(),
                enabled: true,
            },
            CustomRule {
                id: "r2".into(),
                rule_type: "DOMAIN-KEYWORD".into(),
                payload: "claude".into(),
                action: "PROXY".into(),
                enabled: true,
            },
        ];

        let out = merge_yaml_string_full(
            sub,
            &CoexistenceHints::default(),
            None,
            17897,
            &LeakGuardConfig::default(),
            None,
            None,
            &custom,
            true,
        )
        .unwrap();
        let doc: Value = serde_yaml::from_str(&out).unwrap();
        let rules: Vec<&str> = doc["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();

        assert_eq!(rules[0], "DOMAIN-SUFFIX,my-intranet.local,DIRECT");
        assert_eq!(rules[1], "DOMAIN-KEYWORD,claude,MainSelect");
        assert!(rules.contains(&"DOMAIN-SUFFIX,douyin.com,DIRECT"));
        assert!(rules.contains(&"GEOIP,CN,DIRECT"));
        assert_eq!(*rules.last().unwrap(), "MATCH,MainSelect");
    }
}
