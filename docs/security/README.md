# Güvenlik Runbook'ları

Güvenlik mimarisi: [../architecture/SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md).

Bu klasör operasyonel güvenlik prosedürlerini barındıracak (Faz 9–10):

- [x] Secret rotasyonu (TLS, DB parolaları, MFA anahtarı, iç SSH token'ı, SMTP, yedek anahtarı): [INSTALL.md §9](../operations/INSTALL.md#9-secret-rotasyonu)
- [x] Sızan PAT veya SSH key için olay müdahalesi: [INCIDENT_RESPONSE §1](INCIDENT_RESPONSE.md#1-sızan-pat-veya-ssh-anahtarı)
- [x] Hesap ele geçirme şüphesi: [INCIDENT_RESPONSE §2](INCIDENT_RESPONSE.md#2-hesap-ele-geçirme-şüphesi) (askıya alma tüm kimlik bilgilerini kapatır, ADR-057)
- [x] Yedekten geri yükleme ve DR tatbikatı: [RUNBOOK.md §2](../operations/RUNBOOK.md), [DISASTER_RECOVERY.md](../operations/DISASTER_RECOVERY.md)
- [x] Güvenlik testi raporları: [Faz 9 ZAP taraması](ZAP_REPORT_PHASE_9.md), [Faz 10 ZAP ve imaj taraması](ZAP_REPORT_PHASE_10.md)
