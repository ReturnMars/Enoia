use std::collections::HashMap;
use std::ffi::OsString;
use std::path::Path;
use std::process::Command;
use std::sync::OnceLock;

const CONTROL_KEYS: &[&str] = &[
    "CODEG_TOKEN",
    "CODEG_PORT",
    "CODEG_HOST",
    "CODEG_DATA_DIR",
    "CODEG_AUTH",
    "CODEG_PROXY_AUTH_HEADER",
    "CODEG_PROXY_AUTH_JWKS_URL",
    "CODEG_PROXY_AUTH_ISSUER",
    "CODEG_PROXY_AUTH_AUDIENCE",
    "CODEG_BRIDGE_PORTS",
    "CODEG_BRIDGE_HOST_PATTERN",
    "CODEG_BRIDGE_PUBLIC_HOST",
    "CODEG_SUPERVISED",
    "CODEG_ORBYT_MANAGED",
];

static CONTROL_ENV: OnceLock<HashMap<&'static str, OsString>> = OnceLock::new();

fn take_controls(
    mut take: impl FnMut(&str) -> Option<OsString>,
) -> HashMap<&'static str, OsString> {
    CONTROL_KEYS
        .iter()
        .filter_map(|&key| take(key).map(|value| (key, value)))
        .collect()
}

/// Keep launch configuration in memory instead of exporting it to subprocesses.
///
/// # Safety
/// Call only in the single-threaded server entry point, before starting any
/// threads or async runtime. Nothing else may read or modify the process env.
pub unsafe fn capture(data_dir: &Path) {
    let mut controls = take_controls(|key| {
        let value = std::env::var_os(key);
        std::env::remove_var(key);
        value
    });
    controls.insert("CODEG_DATA_DIR", data_dir.as_os_str().to_owned());
    assert!(CONTROL_ENV.set(controls).is_ok());
}

pub(crate) fn value_os(key: &str) -> Option<OsString> {
    match CONTROL_ENV.get() {
        Some(controls) => controls.get(key).cloned(),
        None => std::env::var_os(key),
    }
}

pub fn value(key: &str) -> Option<String> {
    value_os(key)?.into_string().ok()
}

pub(crate) fn restore_for_self_restart(command: &mut Command) {
    if let Some(controls) = CONTROL_ENV.get() {
        command.envs(controls);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_keys_are_taken_without_touching_agent_environment() {
        let keys = [
            "CODEG_TOKEN",
            "CODEG_PORT",
            "CODEG_HOST",
            "CODEG_DATA_DIR",
            "CODEG_AUTH",
            "CODEG_BRIDGE_PORTS",
            "CODEG_SUPERVISED",
            "CODEG_ORBYT_MANAGED",
        ];
        let mut env = HashMap::from([("PATH", OsString::from("fixture"))]);
        env.extend(keys.map(|key| (key, OsString::new())));
        let controls = take_controls(|key| env.remove(key));
        assert!(keys.iter().all(|key| controls.contains_key(key)));
        assert_eq!(env, HashMap::from([("PATH", OsString::from("fixture"))]));
    }
}
