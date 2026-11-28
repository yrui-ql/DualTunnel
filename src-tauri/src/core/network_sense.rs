use crate::core::contracts::{IntranetProfile, NetworkEnv};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

const PROBE_TIMEOUT_MS: u64 = 850;

/// Evaluates whether the host is currently inside a configured intranet.
/// Never calls any geolocation/map API. Uses SSID allowlist + 850ms direct TCP connect.
pub fn sense_network(
    profile: &IntranetProfile,
    current_ssid: Option<&str>,
    intranet_already_connected: bool,
) -> NetworkEnv {
    sense_network_with_probe(profile, current_ssid, intranet_already_connected, tcp_probe)
}

pub fn sense_network_with_probe<F>(
    profile: &IntranetProfile,
    current_ssid: Option<&str>,
    intranet_already_connected: bool,
    probe_fn: F,
) -> NetworkEnv
where
    F: FnOnce(&str) -> bool,
{
    if !profile.enabled {
        return NetworkEnv::Unknown;
    }

    if let Some(ssid) = current_ssid {
        if profile
            .trusted_ssids
            .iter()
            .any(|s| s.eq_ignore_ascii_case(ssid.trim()))
        {
            return NetworkEnv::Intranet {
                profile_id: profile.id.clone(),
                reason: format!("Wi-Fi: {ssid}"),
            };
        }
    }

    // Do not misclassify as physically inside the office while the VPN tunnel is already up.
    if intranet_already_connected {
        return NetworkEnv::External;
    }

    if !profile.probe_address.trim().is_empty() && probe_fn(&profile.probe_address) {
        return NetworkEnv::Intranet {
            profile_id: profile.id.clone(),
            reason: "内网直通 · 850ms TCP 探活可达".to_string(),
        };
    }

    NetworkEnv::External
}

fn tcp_probe(addr_str: &str) -> bool {
    let timeout = Duration::from_millis(PROBE_TIMEOUT_MS);
    let Ok(addrs) = addr_str.to_socket_addrs() else {
        return false;
    };
    for addr in addrs {
        if try_connect(addr, timeout) {
            return true;
        }
    }
    false
}

fn try_connect(addr: SocketAddr, timeout: Duration) -> bool {
    TcpStream::connect_timeout(&addr, timeout).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::contracts::CoexistenceHints;
    use std::collections::HashMap;

    fn make_profile(probe: String) -> IntranetProfile {
        IntranetProfile {
            id: "corp".into(),
            name: "Corp".into(),
            provider_kind: "mock".into(),
            server: "vpn.example.org".into(),
            group: String::new(),
            username: "alice".into(),
            extra_options: HashMap::new(),
            coexistence: CoexistenceHints::default(),
            trusted_ssids: vec!["Corp-5G".into()],
            probe_address: probe,
            auto_connect_when_external: true,
            enabled: true,
        }
    }

    #[test]
    fn disabled_profile_skips_sensing() {
        let mut p = make_profile("127.0.0.1:9".into());
        p.enabled = false;
        assert_eq!(sense_network(&p, Some("Corp-5G"), false), NetworkEnv::Unknown);
    }

    #[test]
    fn ssid_allowlist_hits_intranet() {
        let p = make_profile("127.0.0.1:9".into());
        assert!(matches!(
            sense_network(&p, Some("Corp-5G"), false),
            NetworkEnv::Intranet { .. }
        ));
    }

    #[test]
    fn probe_detects_intranet_and_skips_when_already_connected() {
        let p = make_profile("10.0.0.1:443".into());

        assert!(matches!(
            sense_network_with_probe(&p, None, false, |_| true),
            NetworkEnv::Intranet { .. }
        ));
        assert_eq!(
            sense_network_with_probe(&p, None, false, |_| false),
            NetworkEnv::External
        );
        assert_eq!(
            sense_network_with_probe(&p, None, true, |_| true),
            NetworkEnv::External
        );
    }
}
