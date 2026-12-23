/**
 * Turkish interface texts (ADR-084): the reference dictionary. Every other
 * language has exactly this shape (the type checker enforces it). Texts that
 * take values are functions. Group by screen; keep the wording the product
 * uses elsewhere (help, e-mails).
 */
import { errors } from "./tr/errors";
import { ui } from "./tr/ui";
import { code } from "./tr/code";
import { review } from "./tr/review";
import { admin } from "./tr/admin";
import { settings } from "./tr/settings";
import { pages } from "./tr/pages";
import { help } from "./tr/help";
import { rules } from "./tr/rules";
import { server } from "./tr/server";

export const tr = {
  common: {
    signIn: "Giriş",
    signOut: "Çıkış",
    backToSignIn: "Girişe dön",
    loginLabel: "Kullanıcı adı veya e-posta",
  },
  frame: {
    openMenu: "Menüyü aç",
    closeMenu: "Menüyü kapat",
    menu: "Menü",
    mainMenu: "Ana menü",
    thisRepo: "Bu repo",
    thisPage: "Bu sayfa",
    create: "Oluştur",
    newRepo: "Yeni repo",
    newProject: "Yeni proje",
    accountMenu: "Hesap menüsü",
    signedInAs: "Giriş yapan",
    myProfile: "Profilim",
    administration: "Yönetim",
    accountSettings: "Hesap ayarları",
  },
  nav: {
    home: "Ana sayfa",
    repos: "Repolar",
    projects: "Projeler",
    admin: "Yönetim",
    help: "Yardım",
  },
  account: {
    security: "Güvenlik",
    "ssh-keys": "SSH anahtarları",
    notifications: "Bildirimler",
  },
  adminSections: {
    overview: "Genel bakış",
    users: "Kullanıcılar",
    projects: "Projeler",
    maintenance: "Bakım",
    ci: "CI",
    repos: "Silinen repolar",
    audit: "Denetim kayıtları",
  },
  repoSections: {
    code: "Kod",
    issues: "Issue'lar",
    pulls: "Pull request'ler",
    ci: "CI",
    releases: "Sürümler",
    security: "Güvenlik",
    settings: "Ayarlar",
    openIssues: (n: number) => `${n} açık`,
    openAlerts: (n: number) => `${n} açık uyarı`,
  },
  theme: {
    label: "Tema",
    system: "Sistem",
    light: "Açık",
    dark: "Koyu",
  },
  language: {
    label: "Dil",
  },
  login: {
    pageTitle: "Giriş",
    heading: "Tayyar'a giriş",
    form: "Giriş",
    password: "Parola",
    submit: "Giriş yap",
    submitting: "Giriş yapılıyor…",
    forgot: "Parolamı unuttum",
    noAccount: "Hesabınız yoksa sistem yöneticinize başvurun.",
    noAccountOrForgot: "Hesabınız yoksa veya parolanızı unuttuysanız sistem yöneticinize başvurun.",
  },
  forgotPassword: {
    pageTitle: "Parola sıfırlama",
    heading: "Parolanızı sıfırlayın",
    form: "Parola sıfırlama",
    intro: "Kullanıcı adınızı veya e-posta adresinizi yazın; hesabınızın e-posta adresine bir sıfırlama bağlantısı gönderelim.",
    submit: "Sıfırlama bağlantısı gönder",
    submitting: "Gönderiliyor…",
    disabled: "E-posta ile parola sıfırlama bu sunucuda kapalı. Parolanızı sıfırlamak için sistem yöneticinize başvurun.",
    sent: "Bu bilgilere ait etkin bir hesap varsa kayıtlı e-posta adresine bir sıfırlama bağlantısı gönderildi. Bağlantı 30 dakika geçerlidir ve bir kez kullanılabilir.",
    notArrived: "E-posta birkaç dakika içinde gelmezse istenmeyen posta klasörüne bakın veya sistem yöneticinize başvurun.",
  },
  errors, ui, code, review, admin, settings, pages, help, rules, server,
};

export type Messages = typeof tr;
