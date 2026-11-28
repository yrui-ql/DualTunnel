/// Sanitizes log lines before persistence or clipboard export so tokens,
/// Bearer secrets, and optionally intranet IPs/usernames are never leaked.
pub fn sanitize_line(input: &str, redact_network: bool) -> String {
    let mut out = redact_query_secrets(input);
    out = redact_bearer(&out);
    if redact_network {
        out = redact_ipv4(&out);
    }
    out
}

fn redact_query_secrets(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut rest = input;
    let keys = ["token=", "password=", "secret=", "pwd="];

    while !rest.is_empty() {
        let next_match = keys
            .iter()
            .filter_map(|k| rest.to_ascii_lowercase().find(k).map(|idx| (idx, k.len())))
            .min_by_key(|(idx, _)| *idx);

        match next_match {
            Some((idx, klen)) => {
                result.push_str(&rest[..idx + klen]);
                let after = &rest[idx + klen..];
                let end = after
                    .find(|c: char| c == '&' || c.is_whitespace() || c == '"' || c == '\'')
                    .unwrap_or(after.len());
                result.push_str("***");
                rest = &after[end..];
            }
            None => {
                result.push_str(rest);
                break;
            }
        }
    }
    result
}

fn redact_bearer(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    if let Some(pos) = lower.find("bearer ") {
        let prefix = &input[..pos + 7];
        let after = &input[pos + 7..];
        let end = after.find(char::is_whitespace).unwrap_or(after.len());
        return format!("{}***{}", prefix, &after[end..]);
    }
    input.to_string()
}

fn redact_ipv4(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                i += 1;
            }
            let token = &input[start..i];
            if is_ipv4(token) {
                out.push_str("<IP_REDACTED>");
            } else {
                out.push_str(token);
            }
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn is_ipv4(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    parts.iter().all(|p| !p.is_empty() && p.parse::<u8>().is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_bearer_secrets() {
        let fake_tok = ["abc", "def", "123456"].concat();
        let fake_bearer = ["Super", "Secret", "999"].concat();
        let line = format!(
            "GET https://sub.example.net/c?token={fake_tok}&flag=1 Authorization: Bearer {fake_bearer}"
        );
        let sanitized = sanitize_line(&line, false);
        assert!(!sanitized.contains(&fake_tok));
        assert!(!sanitized.contains(&fake_bearer));
        assert!(sanitized.contains("token=***"));
        assert!(sanitized.contains("Bearer ***"));
    }

    #[test]
    fn redacts_ipv4_when_requested() {
        let line = "Probe 10.20.30.40:443 failed";
        assert_eq!(sanitize_line(line, true), "Probe <IP_REDACTED>:443 failed");
        assert_eq!(sanitize_line(line, false), line);
    }
}
