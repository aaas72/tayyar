# Tayyar: Teknik Dokümantasyon

Bu klasör projenin **teknik anayasasıdır**. Yeni bir geliştirmeye başlamadan önce ilgili dokümanı oku. Mimariyi değiştiren her kararı [ADR](decisions/ARCHITECTURE_DECISION_RECORDS.md) dosyasına işle.

| Doküman | İçerik |
|---|---|
| [architecture/SYSTEM_ARCHITECTURE.md](architecture/SYSTEM_ARCHITECTURE.md) | Bağlam ve container diyagramları, modüller, sorumluluklar, veri akışları, açık sorular |
| [architecture/DATABASE_DESIGN.md](architecture/DATABASE_DESIGN.md) | ER diyagramları, konvansiyonlar, bütünlük, migration politikası |
| [architecture/SECURITY_ARCHITECTURE.md](architecture/SECURITY_ARCHITECTURE.md) | Güven sınırları, tehdit modeli, RBAC, auth, Git ve web güvenliği, yedekleme |
| [architecture/ARCHITECTURE_REVIEW.md](architecture/ARCHITECTURE_REVIEW.md) | Mimari denetim (2026-12-03): kritik sorunlar, düzeltmeler, ertelenenler, Faz 1 kesin gereksinimleri ve tamamlanma kriterleri |
| [architecture/GIT_ENGINE_DESIGN.md](architecture/GIT_ENGINE_DESIGN.md) | Storage, GitRunner güvenlik sözleşmesi, okuma/yazma, Smart HTTP, SSH, hook'lar |
| [development/DEVELOPMENT_ROADMAP.md](development/DEVELOPMENT_ROADMAP.md) | 10 faz, çıkış kriterleri, Definition of Done |
| [development/PHASE_1_IMPLEMENTATION_PLAN.md](development/PHASE_1_IMPLEMENTATION_PLAN.md) | Faz 1 durumu, fark analizi, kalan işler, kabul kriterleri |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Güncel durum: fazlar, iş kalemleri, açık konular |
| [development/PHASE_2_IMPLEMENTATION_PLAN.md](development/PHASE_2_IMPLEMENTATION_PLAN.md) | Faz 2 (Authentication): kesin kararlar, API yüzeyi, iş kalemleri, tamamlanma kriterleri |
| [development/PHASE_1_REPORT.md](development/PHASE_1_REPORT.md) | Faz 1 sonuç raporu: C1–C13 kanıtları, commit'ler, sapmalar, bilinen sınırlamalar |
| [decisions/ARCHITECTURE_DECISION_RECORDS.md](decisions/ARCHITECTURE_DECISION_RECORDS.md) | Tüm mimari kararlar (ADR-001…) |
| [security/](security/README.md) | Güvenlik runbook'ları (secret rotasyonu, olay müdahalesi; Faz 9–10) |
| [development/PHASE_10_IMPLEMENTATION_PLAN.md](development/PHASE_10_IMPLEMENTATION_PLAN.md) | Faz 10 (Production): staging, TLS, secret'lar, alarmlar, DR |
| [operations/RUNBOOK.md](operations/RUNBOOK.md) | İşletim kılavuzu: yedek, geri yükleme, uzlaştırma (`--apply`), e-posta, audit zinciri |
