use chrono::{Duration, Utc};
use cipher_meter::{
    settings::{Alerts, Settings},
    usage::{LimitWindow, Limits},
};

#[test]
fn validates_settings_and_preserves_unavailable_saved_folders() {
    let mut settings = Settings::default();
    assert!(settings.validate().is_ok());
    settings.warning = 95;
    assert!(settings.validate().is_err());
    settings = Settings::default();
    settings.providers = vec!["claude".into(), "claude".into()];
    assert!(settings.validate().is_err());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    settings = Settings::default();
    settings
        .extra_roots
        .insert("claude".into(), vec![dir.path().join("offline")]);
    assert!(settings.validate_new_roots(&Settings::default()).is_err());
    settings.save(&path).unwrap();
    let mut loaded = Settings::load(&path).unwrap();
    loaded.warning = 70;
    assert!(loaded.validate_new_roots(&settings).is_ok());
    loaded.save(&path).unwrap();
    assert_eq!(Settings::load(&path).unwrap(), loaded);
    for roots in [vec!["relative".into()], vec![dir.path().to_path_buf(); 9]] {
        loaded.extra_roots.insert("claude".into(), roots);
        std::fs::write(&path, serde_json::to_vec(&loaded).unwrap()).unwrap();
        assert!(Settings::load(&path).is_err());
    }
    std::fs::write(&path, b"{}").unwrap();
    assert_eq!(Settings::load(&path).unwrap(), Settings::default());
}

#[test]
fn alerts_retry_failed_delivery_and_persistence_without_duplicates() {
    let mut settings = Settings::default();
    let now = Utc::now();
    let mut limits = Limits {
        session: Some(LimitWindow {
            label: "Session".into(),
            percent: 75.,
            resets_at: Some(now + Duration::hours(1)),
        }),
        weekly: None,
        scoped: vec![],
        fetched_at: now,
    };
    let mut alerts = Alerts::default();
    let mut calls = 0;
    assert!(alerts
        .check("claude", &limits, &settings, now, |_| {
            calls += 1;
            Err("temporarily unavailable".into())
        })
        .is_err());
    assert_eq!(serde_json::to_string(&alerts).unwrap(), "[]");
    assert!(alerts
        .check(
            "claude",
            &limits,
            &settings,
            now + Duration::seconds(59),
            |_| {
                calls += 1;
                Ok(())
            }
        )
        .is_err());
    assert_eq!(calls, 1);
    alerts
        .check(
            "claude",
            &limits,
            &settings,
            now + Duration::seconds(60),
            |_| {
                calls += 1;
                Ok(())
            },
        )
        .unwrap();
    alerts
        .check(
            "claude",
            &limits,
            &settings,
            now + Duration::seconds(61),
            |_| {
                calls += 1;
                Ok(())
            },
        )
        .unwrap();
    assert_eq!(calls, 2);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("missing/alerts.json");
    assert!(alerts.persist(&path, now).is_err());
    std::fs::create_dir(path.parent().unwrap()).unwrap();
    assert!(alerts.persist(&path, now + Duration::seconds(59)).is_err());
    alerts.persist(&path, now + Duration::seconds(60)).unwrap();
    let mut restored: Alerts = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let mut delivered = 0;
    let mut send = |_| {
        delivered += 1;
        Ok(())
    };
    restored
        .check("claude", &limits, &settings, now, &mut send)
        .unwrap();
    limits.session.as_mut().unwrap().percent = 90.;
    restored
        .check("claude", &limits, &settings, now, &mut send)
        .unwrap();
    restored
        .check(
            "cursor",
            &limits,
            &settings,
            now + Duration::minutes(16),
            &mut send,
        )
        .unwrap();
    limits.session.as_mut().unwrap().resets_at = Some(now + Duration::hours(2));
    restored
        .check("claude", &limits, &settings, now, &mut send)
        .unwrap();
    settings.notifications = false;
    restored
        .check("cursor", &limits, &settings, now, &mut send)
        .unwrap();
    assert_eq!(delivered, 2);
}
