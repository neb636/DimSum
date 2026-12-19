type IconProps = { size?: number };

function Icon({ size = 16, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const PlusIcon = ({ size }: IconProps) => <Icon size={size}><path d="M12 5v14M5 12h14" /></Icon>;
export const CloseIcon = ({ size }: IconProps) => <Icon size={size}><path d="m7 7 10 10M17 7 7 17" /></Icon>;
export const AgentIcon = ({ size }: IconProps) => <Icon size={size}><rect x="5" y="7" width="14" height="11" rx="3" /><path d="M9 12h.01M15 12h.01M9 15h6M12 7V4M9 4h6" /></Icon>;
export const TerminalIcon = ({ size }: IconProps) => <Icon size={size}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M13 15h4" /></Icon>;
export const FolderIcon = ({ size }: IconProps) => <Icon size={size}><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z" /></Icon>;
export const SettingsIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.15.36.37.68.66.94.3.25.68.4 1.06.4H21v4h-.09a1.7 1.7 0 0 0-1.5.66Z" /></Icon>;
export const SparkIcon = ({ size }: IconProps) => <Icon size={size}><path d="m12 3 1.2 4.1a5 5 0 0 0 3.7 3.7L21 12l-4.1 1.2a5 5 0 0 0-3.7 3.7L12 21l-1.2-4.1a5 5 0 0 0-3.7-3.7L3 12l4.1-1.2a5 5 0 0 0 3.7-3.7z" /></Icon>;
export const SlidersIcon = ({ size }: IconProps) => <Icon size={size}><path d="M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4M10 16v4" /></Icon>;
export const KeyboardIcon = ({ size }: IconProps) => <Icon size={size}><rect x="2.5" y="6" width="19" height="12" rx="2.5" /><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M6.5 14h.01M17 14h.01M9.5 14h5" /></Icon>;
export const SendIcon = ({ size }: IconProps) => <Icon size={size}><path d="m21 3-7 18-4-7-7-4zM10 14 21 3" /></Icon>;
export const ChevronDownIcon = ({ size }: IconProps) => <Icon size={size}><path d="m7 10 5 5 5-5" /></Icon>;
export const MoreIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></Icon>;
export const PlayIcon = ({ size }: IconProps) => <Icon size={size}><path d="M7.5 5.2v13.6a.8.8 0 0 0 1.2.7l10.8-6.8a.8.8 0 0 0 0-1.4L8.7 4.5a.8.8 0 0 0-1.2.7z" /></Icon>;
export const TrashIcon = ({ size }: IconProps) => <Icon size={size}><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" /></Icon>;
export const EditIcon = ({ size }: IconProps) => <Icon size={size}><path d="m4 16-1 5 5-1L19 9l-4-4zM13.5 6.5l4 4" /></Icon>;
export const ChevronRightIcon = ({ size }: IconProps) => <Icon size={size}><path d="m10 7 5 5-5 5" /></Icon>;
export const ChevronUpIcon = ({ size }: IconProps) => <Icon size={size}><path d="m7 14 5-5 5 5" /></Icon>;
export const CheckIcon = ({ size }: IconProps) => <Icon size={size}><path d="m5 12.5 4.5 4.5L19 7.5" /></Icon>;
export const SidebarLeftIcon = ({ size }: IconProps) => <Icon size={size}><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M9.5 4.5v15" /></Icon>;
export const SidebarRightIcon = ({ size }: IconProps) => <Icon size={size}><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M14.5 4.5v15" /></Icon>;
export const LayersIcon = ({ size }: IconProps) => <Icon size={size}><path d="m12 4 8.5 4.5L12 13 3.5 8.5z" /><path d="m3.5 12.5 8.5 4.5 8.5-4.5" /><path d="m3.5 16.5 8.5 4.5 8.5-4.5" /></Icon>;
export const FilesIcon = ({ size }: IconProps) => <Icon size={size}><path d="M8 3.5h6.5L19 8v9.5a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-12a2 2 0 0 1 2-2z" /><path d="M14 3.5V8h5" /></Icon>;
export const FileIcon = ({ size }: IconProps) => <Icon size={size}><path d="M7.5 3.5H14l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H7.5A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1.5-1.5z" /><path d="M13.5 3.5V8.5h5" /></Icon>;
export const BranchIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="7" cy="6" r="2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="8" r="2" /><path d="M7 8v8M17 10c0 4-6 3-9.5 6.5" /></Icon>;
// GitHub's own pull request icons (Primer Octicons, MIT), so their states read as they do on GitHub.
function Octicon({ size = 16, d }: IconProps & { d: string }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d={d} /></svg>;
}
export const PullRequestIcon = ({ size }: IconProps) => <Octicon size={size} d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />;
export const PullRequestDraftIcon = ({ size }: IconProps) => <Octicon size={size} d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z" />;
export const PullRequestClosedIcon = ({ size }: IconProps) => <Octicon size={size} d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z" />;
export const MergedIcon = ({ size }: IconProps) => <Octicon size={size} d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z" />;
export const SearchIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></Icon>;
export const UserIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="12" cy="8.5" r="3.5" /><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" /></Icon>;
export const ListChecksIcon = ({ size }: IconProps) => <Icon size={size}><path d="m3.5 6.5 1.5 1.5 3-3M3.5 13.5l1.5 1.5 3-3M11 7h9.5M11 14h9.5M11 19.5h9.5" /></Icon>;
/** A pulse line: what a session has been doing. */
export const ActivityIcon = ({ size }: IconProps) => <Icon size={size}><path d="M3 12h3.5l2.5-6.5 5 13 2.5-6.5H21" /></Icon>;
export const HistoryIcon = ({ size }: IconProps) => <Icon size={size}><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" /><path d="M3.5 4v4.5H8M12 8v4.5l3 2" /></Icon>;
export const ExpandIcon = ({ size }: IconProps) => <Icon size={size}><path d="M14.5 4H20v5.5M9.5 20H4v-5.5M20 4l-6.5 6.5M4 20l6.5-6.5" /></Icon>;
export const RefreshIcon = ({ size }: IconProps) => <Icon size={size}><path d="M20 11a8 8 0 0 0-14.3-4.3L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4.3L20 15M20 20v-5h-5" /></Icon>;
export const StopIcon = ({ size }: IconProps) => <Icon size={size}><rect x="6.5" y="6.5" width="11" height="11" rx="2.5" /></Icon>;
export const ArrowUpIcon = ({ size }: IconProps) => <Icon size={size}><path d="M12 19V5M6 11l6-6 6 6" /></Icon>;
export const ArrowDownIcon = ({ size }: IconProps) => <Icon size={size}><path d="M12 5v14M6 13l6 6 6-6" /></Icon>;
export const MinusIcon = ({ size }: IconProps) => <Icon size={size}><path d="M5 12h14" /></Icon>;
export const UndoIcon = ({ size }: IconProps) => <Icon size={size}><path d="M9 7 4 12l5 5" /><path d="M4 12h10a6 6 0 0 1 6 6" /></Icon>;
export const CloudDownIcon = ({ size }: IconProps) => <Icon size={size}><path d="M7 17a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.4 1.4A3.8 3.8 0 0 1 17.5 17" /><path d="M12 11v9M9 17l3 3 3-3" /></Icon>;
export const NewChatIcon = ({ size }: IconProps) => <Icon size={size}><path d="M20.5 12.5v4a3 3 0 0 1-3 3h-7l-5 3v-3a3 3 0 0 1-2-3v-9a3 3 0 0 1 3-3h6.5" /><path d="M18 3v6M15 6h6" /></Icon>;
export const MemoryIcon = ({ size }: IconProps) => <Icon size={size}><rect x="3.5" y="7" width="17" height="10" rx="2" /><path d="M7 17v2.5M12 17v2.5M17 17v2.5M7 10.5v3M10.5 10.5v3M14 10.5v3M17.5 10.5v3" /></Icon>;
export const CommitIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="12" cy="12" r="3.5" /><path d="M3 12h5.5M15.5 12H21" /></Icon>;
export const GlobeIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5s1.1-6.1 3.5-8.5z" /></Icon>;
export const UsersIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="9" cy="8.5" r="3.2" /><path d="M3 19.5c.7-3.3 3-5 6-5s5.3 1.7 6 5" /><path d="M15.5 5.6a3.2 3.2 0 0 1 0 5.8M17.5 14.8c1.8.6 3 2.2 3.5 4.7" /></Icon>;
export const LockIcon = ({ size }: IconProps) => <Icon size={size}><rect x="5" y="10.5" width="14" height="10" rx="2.2" /><path d="M8.5 10.5V7.8a3.5 3.5 0 0 1 7 0v2.7" /></Icon>;
export const WarningIcon = ({ size }: IconProps) => <Icon size={size}><path d="M10.3 4.2a2 2 0 0 1 3.4 0l7.4 12.8a2 2 0 0 1-1.7 3H4.6a2 2 0 0 1-1.7-3z" /><path d="M12 9.5v4M12 16.8h.01" /></Icon>;
export const BellIcon = ({ size }: IconProps) => <Icon size={size}><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z" /><path d="M10 20.5a2.2 2.2 0 0 0 4 0" /></Icon>;
export const ExclamationIcon = ({ size }: IconProps) => <Icon size={size}><path d="M12 5v9M12 18.5h.01" /></Icon>;
export const PuzzleIcon = ({ size }: IconProps) => <Icon size={size}><path d="M9.5 4.5a2 2 0 1 1 4 0V6H17a1 1 0 0 1 1 1v3.5h1.5a2 2 0 1 1 0 4H18V18a1 1 0 0 1-1 1h-3.5v-1.5a2 2 0 1 0-4 0V19H6a1 1 0 0 1-1-1v-3.5h1.5a2 2 0 1 0 0-4H5V7a1 1 0 0 1 1-1h3.5z" /></Icon>;
export const PaletteIcon = ({ size }: IconProps) => <Icon size={size}><path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.3-1.1-1.6-1.1-2.7 0-1 .8-1.6 1.8-1.6h2.1a3.9 3.9 0 0 0 3.9-3.9c0-4-3.8-7.1-8.5-7.1z" /><circle cx="7.8" cy="11.5" r="1" fill="currentColor" stroke="none" /><circle cx="10" cy="7.6" r="1" fill="currentColor" stroke="none" /><circle cx="14.6" cy="7.6" r="1" fill="currentColor" stroke="none" /></Icon>;
export const ComposerIcon = ({ size }: IconProps) => <Icon size={size}><path d="M5.5 4.5h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-4.5 3.5v-3.5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z" /><path d="M8 9h8M8 12.5h5" /></Icon>;
export const ChevronLeftIcon = ({ size }: IconProps) => <Icon size={size}><path d="m14 7-5 5 5 5" /></Icon>;
export const RedoIcon = ({ size }: IconProps) => <Icon size={size}><path d="m15 7 5 5-5 5" /><path d="M20 12H10a6 6 0 0 0-6 6" /></Icon>;
export const PicturesIcon = ({ size }: IconProps) => <Icon size={size}><path d="M8 7V6a2.5 2.5 0 0 1 2.5-2.5H18A2.5 2.5 0 0 1 20.5 6v7.5A2.5 2.5 0 0 1 18 16h-1" /><rect x="3.5" y="7.5" width="13" height="13" rx="2.5" /><path d="m4 18 3.5-3.5 5.5 5.5" /><circle cx="12" cy="12" r="1.2" /></Icon>;
export const DownloadIcon = ({ size }: IconProps) => <Icon size={size}><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" /></Icon>;
export const ScribbleIcon = ({ size }: IconProps) => <Icon size={size}><path d="M4 11.5C7 7 10.5 4.5 11.5 5.5c1.5 1.5-6 8.5-4.5 10 1.5 1.5 8-7 9.5-5.5 1.3 1.3-4.5 6.5-3 8 1.2 1.2 4-2 6.5-2.5" /></Icon>;
export const CropIcon = ({ size }: IconProps) => <Icon size={size}><path d="M7 2.5V15a2 2 0 0 0 2 2h12.5M2.5 7H15a2 2 0 0 1 2 2v12.5" /></Icon>;
export const ResizeIcon = ({ size }: IconProps) => <Icon size={size}><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 12.5H10a2 2 0 0 1 2 2V19M13.5 9H16.5v3" /></Icon>;
export const PointerIcon = ({ size }: IconProps) => <Icon size={size}><path d="m5 5 5 14.5 2.7-6.3L19 10.5z" /></Icon>;
export const TextIcon = ({ size }: IconProps) => <Icon size={size}><path d="M5 7.5V5h14v2.5M12 5v14M9.5 19h5" /></Icon>;
export const ShapesIcon = ({ size }: IconProps) => <Icon size={size}><circle cx="9.5" cy="9.5" r="6" /><path d="M15.5 10H18a2.5 2.5 0 0 1 2.5 2.5V18a2.5 2.5 0 0 1-2.5 2.5h-5.5A2.5 2.5 0 0 1 10 18v-2.5" /></Icon>;
export const RectangleIcon = ({ size }: IconProps) => <Icon size={size}><rect x="4" y="6" width="16" height="12" rx="1" /></Icon>;
export const EllipseIcon = ({ size }: IconProps) => <Icon size={size}><ellipse cx="12" cy="12" rx="8.5" ry="6.5" /></Icon>;
export const ArrowIcon = ({ size }: IconProps) => <Icon size={size}><path d="M5 19 19 5M10.5 5H19v8.5" /></Icon>;
export const LineIcon = ({ size }: IconProps) => <Icon size={size}><path d="M5 19 19 5" /></Icon>;
export const EraserIcon = ({ size }: IconProps) => <Icon size={size}><path d="m13.5 4.5 6 6a1.5 1.5 0 0 1 0 2l-7 7a1.5 1.5 0 0 1-2 0l-6-6a1.5 1.5 0 0 1 0-2l7-7a1.5 1.5 0 0 1 2 0zM8 8l8 8" /></Icon>;
export const GripIcon = ({ size }: IconProps) => <Icon size={size}>{[6, 12, 18].flatMap((y) => [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" fill="currentColor" stroke="none" />))}</Icon>;
