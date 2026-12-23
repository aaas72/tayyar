import type { Messages } from "./tr";
import { errors } from "./en/errors";
import { ui } from "./en/ui";
import { code } from "./en/code";
import { review } from "./en/review";
import { admin } from "./en/admin";
import { settings } from "./en/settings";
import { pages } from "./en/pages";
import { help } from "./en/help";
import { rules } from "./en/rules";
import { server } from "./en/server";

/** English interface texts (ADR-084); same shape as the Turkish dictionary. */
export const en: Messages = {
  common: {
    signIn: "Sign in",
    signOut: "Sign out",
    backToSignIn: "Back to sign in",
    loginLabel: "Username or email",
  },
  frame: {
    openMenu: "Open menu",
    closeMenu: "Close menu",
    menu: "Menu",
    mainMenu: "Main menu",
    thisRepo: "This repository",
    thisPage: "This page",
    create: "Create",
    newRepo: "New repository",
    newProject: "New project",
    accountMenu: "Account menu",
    signedInAs: "Signed in as",
    myProfile: "Your profile",
    administration: "Administration",
    accountSettings: "Account settings",
  },
  nav: {
    home: "Home",
    repos: "Repositories",
    projects: "Projects",
    admin: "Administration",
    help: "Help",
  },
  account: {
    security: "Security",
    "ssh-keys": "SSH keys",
    notifications: "Notifications",
  },
  adminSections: {
    overview: "Overview",
    users: "Users",
    projects: "Projects",
    maintenance: "Maintenance",
    ci: "CI",
    repos: "Deleted repositories",
    audit: "Audit log",
  },
  repoSections: {
    code: "Code",
    issues: "Issues",
    pulls: "Pull requests",
    ci: "CI",
    releases: "Releases",
    security: "Security",
    settings: "Settings",
    openIssues: (n: number) => `${n} open`,
    openAlerts: (n: number) => `${n} open ${n === 1 ? "alert" : "alerts"}`,
  },
  theme: {
    label: "Theme",
    system: "System",
    light: "Light",
    dark: "Dark",
  },
  language: {
    label: "Language",
  },
  login: {
    pageTitle: "Sign in",
    heading: "Sign in to Tayyar",
    form: "Sign in",
    password: "Password",
    submit: "Sign in",
    submitting: "Signing in…",
    forgot: "Forgot password",
    noAccount: "No account? Ask your administrator.",
    noAccountOrForgot: "No account, or forgot your password? Ask your administrator.",
  },
  forgotPassword: {
    pageTitle: "Reset password",
    heading: "Reset your password",
    form: "Reset password",
    intro: "Enter your username or email address and we will send a reset link to the email address of your account.",
    submit: "Send reset link",
    submitting: "Sending…",
    disabled: "Resetting a password by email is turned off on this server. Ask your administrator to reset it.",
    sent: "If an active account matches, a reset link has been sent to its email address. The link is valid for 30 minutes and works once.",
    notArrived: "If the email does not arrive within a few minutes, check your spam folder or ask your administrator.",
  },
  errors, ui, code, review, admin, settings, pages, help, rules, server,
};
