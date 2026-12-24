# Security Runbooks

Security architecture: [../architecture/SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md).

This folder will hold the operational security procedures (Phase 9–10):

- [x] Secret rotation (TLS, DB passwords, MFA key, internal SSH token, SMTP, backup key): [INSTALL.md §9](../operations/INSTALL.md#9-secret-rotation)
- [x] Incident response for a leaked PAT or SSH key: [INCIDENT_RESPONSE §1](INCIDENT_RESPONSE.md#1-leaked-pat-or-ssh-key)
- [x] Suspected account takeover: [INCIDENT_RESPONSE §2](INCIDENT_RESPONSE.md#2-suspected-account-takeover) (suspension shuts down all credentials, ADR-057)
- [x] Restore from backup and DR drill: [RUNBOOK.md §2](../operations/RUNBOOK.md), [DISASTER_RECOVERY.md](../operations/DISASTER_RECOVERY.md)
- [x] Security test reports: [Phase 9 ZAP scan](ZAP_REPORT_PHASE_9.md), [Phase 10 ZAP and image scan](ZAP_REPORT_PHASE_10.md)
