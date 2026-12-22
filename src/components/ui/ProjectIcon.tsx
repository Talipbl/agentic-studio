export type ProjectIconId =
  | "folder"
  | "code"
  | "globe"
  | "server"
  | "smartphone"
  | "database"
  | "cpu"
  | "terminal"
  | "shield"
  | "rocket"
  | "layers"
  | "book";

export interface ProjectIconMeta {
  id: ProjectIconId;
  label: string;
}

export const PROJECT_ICONS: ProjectIconMeta[] = [
  { id: "folder", label: "Klasör" },
  { id: "code", label: "Kod" },
  { id: "globe", label: "Web" },
  { id: "server", label: "API / Backend" },
  { id: "smartphone", label: "Mobil" },
  { id: "database", label: "Veritabanı" },
  { id: "cpu", label: "Yapay Zeka" },
  { id: "terminal", label: "CLI / Araç" },
  { id: "shield", label: "Güvenlik / Ödeme" },
  { id: "rocket", label: "Ürün / Lansman" },
  { id: "layers", label: "Mimari / Tasarım" },
  { id: "book", label: "Dokümantasyon" },
];

const PROJECT_ICON_SET = new Set<string>(PROJECT_ICONS.map((i) => i.id));

export function inferProjectIcon(name?: string | null, workspaceDir?: string | null): ProjectIconId {
  const haystack = `${name ?? ""} ${workspaceDir ?? ""}`.toLowerCase();
  if (/(api|backend|server|service|gateway|microservice|worker|graphql|rest)/.test(haystack)) {
    return "server";
  }
  if (/(mobile|ios|android|flutter|react-native|expo)/.test(haystack)) {
    return "smartphone";
  }
  if (/(web|site|frontend|portal|landing|dashboard|next|nuxt|astro|vite)/.test(haystack)) {
    return "globe";
  }
  if (/(db|data|sql|postgres|sqlite|chroma|rag|analytics|warehouse|etl)/.test(haystack)) {
    return "database";
  }
  if (/(ai|agent|llm|ml|bot|studio|model|neural|prompt|auto)/.test(haystack)) {
    return "cpu";
  }
  if (/(cli|shell|script|tool|cmd|devops|docker|k8s|infra|ops)/.test(haystack)) {
    return "terminal";
  }
  if (/(auth|sec|guard|vault|pay|odeme|ödeme|finans|bank|billing|stripe)/.test(haystack)) {
    return "shield";
  }
  if (/(doc|wiki|note|guide|book|blog|readme|manual)/.test(haystack)) {
    return "book";
  }
  if (/(design|system|core|lib|sdk|pkg|kit|theme|ui)/.test(haystack)) {
    return "layers";
  }
  if (/(launch|mvp|growth|prod|rocket|startup)/.test(haystack)) {
    return "rocket";
  }
  if (/(code|dev|repo|src|calc|test|app)/.test(haystack)) {
    return "code";
  }
  return "folder";
}

export function resolveProjectIcon(
  icon?: string | null,
  name?: string | null,
  workspaceDir?: string | null,
): ProjectIconId {
  if (icon && PROJECT_ICON_SET.has(icon)) {
    return icon as ProjectIconId;
  }
  return inferProjectIcon(name, workspaceDir);
}

export function ProjectIconGlyph({ id }: { id: ProjectIconId }) {
  switch (id) {
    case "code":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
          <line x1="14" y1="4" x2="10" y2="20" />
        </svg>
      );
    case "globe":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <line x1="3" y1="12" x2="21" y2="12" />
          <path d="M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18" />
        </svg>
      );
    case "server":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="6" rx="2" />
          <rect x="3" y="14" width="18" height="6" rx="2" />
          <line x1="7" y1="7" x2="7.01" y2="7" />
          <line x1="7" y1="17" x2="7.01" y2="17" />
        </svg>
      );
    case "smartphone":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
          <line x1="12" y1="17.5" x2="12.01" y2="17.5" />
        </svg>
      );
    case "database":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <ellipse cx="12" cy="5.5" rx="8" ry="3" />
          <path d="M4 5.5v13c0 1.66 3.58 3 8 3s8-1.34 8-3v-13" />
          <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
        </svg>
      );
    case "cpu":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="6" y="6" width="12" height="12" rx="2" />
          <rect x="10" y="10" width="4" height="4" rx="0.5" />
          <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
        </svg>
      );
    case "terminal":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="4 17 10 11 4 5" />
          <line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      );
    case "shield":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 2.5l7.5 3.2v5.8c0 5-3.2 8.7-7.5 10-4.3-1.3-7.5-5-7.5-10V5.7L12 2.5z" />
          <path d="M9.5 12l1.8 1.8 3.5-3.8" />
        </svg>
      );
    case "rocket":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z" />
          <path d="M12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z" />
          <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0" />
          <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" />
        </svg>
      );
    case "layers":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polygon points="12 3 2 8.5 12 14 22 8.5 12 3" />
          <polyline points="2 13.5 12 19 22 13.5" />
        </svg>
      );
    case "book":
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2.5H20v19H6.5A2.5 2.5 0 0 1 4 19V5a2.5 2.5 0 0 1 2.5-2.5z" />
          <line x1="8.5" y1="7.5" x2="16" y2="7.5" />
          <line x1="8.5" y1="11.5" x2="14" y2="11.5" />
        </svg>
      );
    case "folder":
    default:
      return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2.5h6.5A2.5 2.5 0 0 1 21 9v9.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18.5v-12z" />
        </svg>
      );
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `rgba(59, 130, 246, ${alpha})`;
  }
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface ProjectIconProps {
  icon?: string | null;
  name?: string | null;
  workspaceDir?: string | null;
  color?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

export function ProjectIcon({
  icon,
  name,
  workspaceDir,
  color = "#3b82f6",
  size = "md",
  className = "",
}: ProjectIconProps) {
  const resolved = resolveProjectIcon(icon, name, workspaceDir);
  return (
    <span
      className={`project-icon-badge project-icon-badge--${size}${className ? ` ${className}` : ""}`}
      style={{
        color,
        backgroundColor: hexToRgba(color, 0.2),
        borderColor: hexToRgba(color, 0.48),
      }}
      aria-hidden="true"
    >
      <ProjectIconGlyph id={resolved} />
    </span>
  );
}
