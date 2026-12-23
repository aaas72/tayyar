import type { ReactNode, SVGProps } from "react";

/**
 * The platform's own 16 px line icons (ADR-041 §1): drawn for Tayyar,
 * stroke in currentColor, decorative (aria-hidden) unless a label is given.
 */
type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number; label?: string };

function icon(name: string, paths: ReactNode) {
  function Icon({ size = 16, label, className = "", ...rest }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`inline-block shrink-0 ${className}`}
        aria-hidden={label ? undefined : true}
        role={label ? "img" : undefined}
        aria-label={label}
        focusable="false"
        {...rest}
      >
        {paths}
      </svg>
    );
  }
  Icon.displayName = `${name}Icon`;
  return Icon;
}

export const LogoIcon = icon(
  "Logo",
  <>
    <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="3.5" />
    <circle cx="5.5" cy="5.5" r="1.25" />
    <circle cx="5.5" cy="10.5" r="1.25" />
    <circle cx="10.5" cy="8" r="1.25" />
    <path d="M5.5 6.75v2.5M6.6 6.1 9.4 7.4" />
  </>,
);
export const RepoIcon = icon(
  "Repo",
  <>
    <path d="M3 2.75A1.25 1.25 0 0 1 4.25 1.5h8.25v10.25H4.25A1.25 1.25 0 0 0 3 13z" />
    <path d="M3 13a1.25 1.25 0 0 0 1.25 1.25H6M9 14.25h3.5v-2.5" />
    <path d="M6 11.75v3.5l1.5-1 1.5 1v-3.5" />
  </>,
);
export const ProjectIcon = icon(
  "Project",
  <>
    <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="1.5" />
    <path d="M1.75 5.75h12.5M6.25 5.75v8" />
  </>,
);
export const CodeIcon = icon("Code", <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />);
export const BranchIcon = icon(
  "Branch",
  <>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="4.5" r="1.5" />
    <path d="M4.5 5v6M11.5 6c0 3-7 2.5-7 5" />
  </>,
);
export const CommitIcon = icon(
  "Commit",
  <>
    <circle cx="8" cy="8" r="2.5" />
    <path d="M1 8h4.5M10.5 8H15" />
  </>,
);
export const PullRequestIcon = icon(
  "PullRequest",
  <>
    <circle cx="4" cy="3.5" r="1.5" />
    <circle cx="4" cy="12.5" r="1.5" />
    <circle cx="12" cy="12.5" r="1.5" />
    <path d="M4 5v6M12 11V6.5A2 2 0 0 0 10 4.5H7.5M9 3l-1.5 1.5L9 6" />
  </>,
);
export const MergeIcon = icon(
  "Merge",
  <>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="8.5" r="1.5" />
    <path d="M4.5 5v6M4.5 5c0 2.5 2 3.5 5.5 3.5" />
  </>,
);
export const PullRequestClosedIcon = icon(
  "PullRequestClosed",
  <>
    <circle cx="4" cy="3.5" r="1.5" />
    <circle cx="4" cy="12.5" r="1.5" />
    <circle cx="12" cy="12.5" r="1.5" />
    <path d="M4 5v6M12 11V8.5M10.5 2.5l3 3M13.5 2.5l-3 3" />
  </>,
);
export const PullRequestDraftIcon = icon(
  "PullRequestDraft",
  <>
    <circle cx="4" cy="3.5" r="1.5" />
    <circle cx="4" cy="12.5" r="1.5" />
    <circle cx="12" cy="12.5" r="1.5" />
    <path d="M4 5v6M12 3.5v.01M12 6.75v.01M12 9.5v.01" />
  </>,
);
export const CompareIcon = icon(
  "Compare",
  <>
    <path d="M5 2 2.5 4.5 5 7M2.5 4.5h7a2 2 0 0 1 2 2V7" />
    <path d="M11 14l2.5-2.5L11 9M13.5 11.5h-7a2 2 0 0 1-2-2V9" />
  </>,
);
export const HistoryIcon = icon(
  "History",
  <>
    <path d="M2.25 8a5.75 5.75 0 1 0 1.7-4.1L2.25 5.6" />
    <path d="M2.25 2.5v3.1h3.1M8 5v3.25l2 1.25" />
  </>,
);
export const TagIcon = icon(
  "Tag",
  <>
    <path d="M1.75 2.75v4.1a1 1 0 0 0 .3.7l6.4 6.4a1 1 0 0 0 1.4 0l4-4a1 1 0 0 0 0-1.4l-6.4-6.4a1 1 0 0 0-.7-.3h-4a1 1 0 0 0-1 1z" />
    <circle cx="5" cy="5" r="1" />
  </>,
);
export const GearIcon = icon(
  "Gear",
  <>
    <circle cx="8" cy="8" r="2.25" />
    <path d="M8 1.25v1.6M8 13.15v1.6M14.75 8h-1.6M2.85 8h-1.6M12.77 3.23l-1.13 1.13M4.36 11.64l-1.13 1.13M12.77 12.77l-1.13-1.13M4.36 4.36 3.23 3.23" />
  </>,
);
export const BellIcon = icon(
  "Bell",
  <>
    <path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1.25 1.25H2.75z" />
    <path d="M6.5 14.25h3" />
  </>,
);
export const PlusIcon = icon("Plus", <path d="M8 2.75v10.5M2.75 8h10.5" />);
export const ChevronDownIcon = icon("ChevronDown", <path d="m4 6 4 4 4-4" />);
export const ChevronRightIcon = icon("ChevronRight", <path d="m6 4 4 4-4 4" />);
export const ChevronLeftIcon = icon("ChevronLeft", <path d="m10 4-4 4 4 4" />);
export const CheckIcon = icon("Check", <path d="m2.75 8.5 3.5 3.5 7-7.5" />);
export const XIcon = icon("X", <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />);
export const KebabIcon = icon(
  "Kebab",
  <>
    <circle cx="3" cy="8" r="0.9" fill="currentColor" />
    <circle cx="8" cy="8" r="0.9" fill="currentColor" />
    <circle cx="13" cy="8" r="0.9" fill="currentColor" />
  </>,
);
export const LockIcon = icon(
  "Lock",
  <>
    <rect x="2.75" y="7" width="10.5" height="7.25" rx="1.5" />
    <path d="M5 7V5a3 3 0 0 1 6 0v2" />
  </>,
);
export const ArchiveIcon = icon(
  "Archive",
  <>
    <rect x="1.75" y="2.25" width="12.5" height="3.5" rx="1" />
    <path d="M2.75 5.75v7a1 1 0 0 0 1 1h8.5a1 1 0 0 0 1-1v-7M6.5 8.5h3" />
  </>,
);
export const FileIcon = icon(
  "File",
  <>
    <path d="M3.25 2.25a1 1 0 0 1 1-1h4.5l4 4v8.5a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1z" />
    <path d="M8.75 1.25v4h4" />
  </>,
);
export const FolderIcon = icon(
  "Folder",
  <path d="M1.75 3.75a1 1 0 0 1 1-1h3.5l1.5 1.75h5.5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" />,
);
export const PersonIcon = icon(
  "Person",
  <>
    <circle cx="8" cy="5" r="2.75" />
    <path d="M2.5 14.25a5.5 5.5 0 0 1 11 0" />
  </>,
);
export const PeopleIcon = icon(
  "People",
  <>
    <circle cx="5.75" cy="5.25" r="2.25" />
    <path d="M1.5 13.75a4.25 4.25 0 0 1 8.5 0M10.5 3.2a2.25 2.25 0 0 1 0 4.1M12 9.75a4.25 4.25 0 0 1 2.5 4" />
  </>,
);
export const KeyIcon = icon(
  "Key",
  <>
    <circle cx="5" cy="11" r="3" />
    <path d="m7.2 8.8 6.05-6.05M11.25 4.75l1.75 1.75M9.5 6.5l1.25 1.25" />
  </>,
);
export const ShieldIcon = icon(
  "Shield",
  <>
    <path d="M8 1.5 2.75 3.5v4.25c0 3.1 2.2 5.6 5.25 6.75 3.05-1.15 5.25-3.65 5.25-6.75V3.5z" />
    <path d="m5.75 8 1.5 1.5 3-3" />
  </>,
);
export const CopyIcon = icon(
  "Copy",
  <>
    <rect x="5.25" y="5.25" width="9" height="9" rx="1.25" />
    <path d="M10.75 5.25V2.75a1 1 0 0 0-1-1h-7a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2.5" />
  </>,
);
export const TrashIcon = icon(
  "Trash",
  <>
    <path d="M2.5 4h11M6 4V2.5h4V4M3.75 4l.75 9.25a1 1 0 0 0 1 .9h5a1 1 0 0 0 1-.9L12.25 4" />
    <path d="M6.75 6.75v4.5M9.25 6.75v4.5" />
  </>,
);
export const PencilIcon = icon(
  "Pencil",
  <>
    <path d="M10.75 2.25a1.77 1.77 0 0 1 2.5 2.5L5 13l-3.25.75L2.5 10.5z" />
    <path d="m9.5 3.5 2.5 2.5" />
  </>,
);
export const SearchIcon = icon(
  "Search",
  <>
    <circle cx="7" cy="7" r="4.75" />
    <path d="m10.5 10.5 3.75 3.75" />
  </>,
);
/** An "@" sign: someone named you in a text (ADR-070). */
export const MentionIcon = icon(
  "Mention",
  <>
    <circle cx="8" cy="8" r="2.5" />
    <path d="M10.5 5.5v3.25a1.75 1.75 0 0 0 3.5 0V8a6 6 0 1 0-2.35 4.77" />
  </>,
);
export const CommentIcon = icon(
  "Comment",
  <path d="M2.25 3.25a1 1 0 0 1 1-1h9.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H7.5L4.25 13.5v-2.75h-1a1 1 0 0 1-1-1z" />,
);
export const EyeIcon = icon(
  "Eye",
  <>
    <path d="M1.25 8S3.75 3.25 8 3.25 14.75 8 14.75 8 12.25 12.75 8 12.75 1.25 8 1.25 8z" />
    <circle cx="8" cy="8" r="2" />
  </>,
);
export const SignOutIcon = icon(
  "SignOut",
  <>
    <path d="M6.25 2.25h-3a1 1 0 0 0-1 1v9.5a1 1 0 0 0 1 1h3" />
    <path d="M10.5 11 13.5 8l-3-3M13.5 8H6" />
  </>,
);
export const InfoIcon = icon(
  "Info",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 7.25v4M8 4.75v.01" />
  </>,
);
export const AlertIcon = icon(
  "Alert",
  <>
    <path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.6 9.75a1 1 0 0 1-.87 1.5H2.4a1 1 0 0 1-.87-1.5z" />
    <path d="M8 6v3.25M8 11.25v.01" />
  </>,
);
export const CheckCircleIcon = icon(
  "CheckCircle",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="m5.25 8.25 1.75 1.75 3.75-4" />
  </>,
);
export const HomeIcon = icon(
  "Home",
  <>
    <path d="M2 7.25 8 2l6 5.25" />
    <path d="M3.5 6v7.25a1 1 0 0 0 1 1h2.75V10.5h1.5v3.75h2.75a1 1 0 0 0 1-1V6" />
  </>,
);
export const MenuIcon = icon("Menu", <path d="M2.25 4h11.5M2.25 8h11.5M2.25 12h11.5" />);
export const ClockIcon = icon(
  "Clock",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M8 4.5V8l2.25 1.5" />
  </>,
);
export const ServerIcon = icon(
  "Server",
  <>
    <rect x="1.75" y="2.25" width="12.5" height="5" rx="1" />
    <rect x="1.75" y="8.75" width="12.5" height="5" rx="1" />
    <path d="M4.5 4.75h.01M4.5 11.25h.01" />
  </>,
);
export const DownloadIcon = icon(
  "Download",
  <>
    <path d="M8 2v8.25M4.75 7 8 10.25 11.25 7" />
    <path d="M2.25 11.5v1.75a1 1 0 0 0 1 1h9.5a1 1 0 0 0 1-1V11.5" />
  </>,
);
export const PushIcon = icon(
  "Push",
  <>
    <path d="M8 10.25V2M4.75 5.25 8 2l3.25 3.25" />
    <path d="M2.25 11.5v1.75a1 1 0 0 0 1 1h9.5a1 1 0 0 0 1-1V11.5" />
  </>,
);
export const DotIcon = icon("Dot", <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />);
/** Open issue: a ring with a dot (ADR-058). */
export const IssueOpenedIcon = icon(
  "IssueOpened",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <circle cx="8" cy="8" r="1.25" fill="currentColor" stroke="none" />
  </>,
);
/** Closed as not planned: a ring with a slash. */
export const IssueSkippedIcon = icon(
  "IssueSkipped",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="m4.25 11.75 7.5-7.5" />
  </>,
);
/** CI (ADR-060): a play triangle in a ring. */
export const PlayIcon = icon(
  "Play",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M6.75 5.5v5l4-2.5z" />
  </>,
);
export const XCircleIcon = icon(
  "XCircle",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="m5.75 5.75 4.5 4.5M10.25 5.75l-4.5 4.5" />
  </>,
);
/** In progress: an open ring (spun by the caller). */
export const ProgressIcon = icon(
  "Progress",
  <>
    <circle cx="8" cy="8" r="6.25" strokeOpacity={0.3} />
    <path d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25" />
  </>,
);
export const RerunIcon = icon(
  "Rerun",
  <>
    <path d="M13.25 8A5.25 5.25 0 1 1 11.7 4.3" />
    <path d="M13.25 2.5v3h-3" />
  </>,
);
/** A published site (Pages, ADR-066). */
export const GlobeIcon = icon(
  "Globe",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M1.75 8h12.5M8 1.75c1.75 1.75 2.5 3.9 2.5 6.25S9.75 12.5 8 14.25C6.25 12.5 5.5 10.35 5.5 8S6.25 3.5 8 1.75z" />
  </>,
);

export const UploadIcon = icon(
  "Upload",
  <>
    <path d="M8 10.25V2.5M4.75 5.5 8 2.25l3.25 3.25" />
    <path d="M2.75 10.5v2.25c0 .55.45 1 1 1h8.5c.55 0 1-.45 1-1V10.5" />
  </>,
);

export const QuestionIcon = icon(
  "Question",
  <>
    <circle cx="8" cy="8" r="6.25" />
    <path d="M6.25 6.25a1.75 1.75 0 1 1 2.5 1.58c-.47.23-.75.6-.75 1.12v.3" />
    <path d="M8 11.25v.01" />
  </>,
);
