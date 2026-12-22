import type { SecondaryView } from "../AgentGridStudio";

export type WorkspaceId =
  | "studio"
  | "automation"
  | "team"
  | "knowledge"
  | "ops"
  | "settings";

export type AutomationTab = "workflows" | "assistant";
export type TeamTab = "agents" | "inbox" | "memory";
export type KnowledgeTab = "rag" | "decisions";
export type OpsTab = "overview" | "traces" | "audit";
export type SettingsTab =
  | "providers"
  | "cli-tools"
  | "compare"
  | "security"
  | "hooks"
  | "about";

export interface AppRoute {
  workspace: WorkspaceId;
  subTab?: string;
}

export interface WorkspaceNavMeta {
  id: WorkspaceId;
  label: string;
  shortLabel: string;
  shortcut: string;
  description: string;
}

export const WORKSPACE_NAV: WorkspaceNavMeta[] = [
  {
    id: "studio",
    label: "Stüdyo",
    shortLabel: "Stüdyo",
    shortcut: "Ctrl+1",
    description: "Çok ajanlı tuval, görev sohbeti ve canlı müfettiş",
  },
  {
    id: "automation",
    label: "Otomasyon",
    shortLabel: "Otomasyon",
    shortcut: "Ctrl+2",
    description: "İş akışları (AI Chains) ve kişisel asistan",
  },
  {
    id: "team",
    label: "Ekip & Ajanlar",
    shortLabel: "Ekip",
    shortcut: "Ctrl+3",
    description: "Ajan kütüphanesi, rol iş kutusu ve yetenek belleği",
  },
  {
    id: "knowledge",
    label: "Bilgi & RAG",
    shortLabel: "Bilgi",
    shortcut: "Ctrl+4",
    description: "Klasör indeksleri, arama ve proje karar belleği",
  },
  {
    id: "ops",
    label: "Operasyon",
    shortLabel: "Operasyon",
    shortcut: "Ctrl+5",
    description: "Gözlemlenebilirlik, OTel izleri, kurtarma ve komut günlüğü",
  },
  {
    id: "settings",
    label: "Sistem & Ayarlar",
    shortLabel: "Ayarlar",
    shortcut: "Ctrl+6",
    description: "Sağlayıcılar, CLI araçları, karşılaştırma, güvenlik ve hook'lar",
  },
];

export interface CommandRouteItem {
  id: string;
  label: string;
  group: string;
  route: AppRoute;
  shortcut?: string;
  keywords: string;
}

export const COMMAND_ROUTES: CommandRouteItem[] = [
  {
    id: "studio",
    label: "Stüdyo Tuvali",
    group: "Çalışma Alanları",
    route: { workspace: "studio" },
    shortcut: "Ctrl+1",
    keywords: "tuval canvas gorev sohbet orkestrator studio",
  },
  {
    id: "automation-workflows",
    label: "İş Akışları (AI Chains)",
    group: "Otomasyon",
    route: { workspace: "automation", subTab: "workflows" },
    shortcut: "Ctrl+2",
    keywords: "workflow is akisi zincir kosul dongu map reduce export",
  },
  {
    id: "automation-assistant",
    label: "Kişisel Asistan (Sohbet, Not, Todo, Takvim)",
    group: "Otomasyon",
    route: { workspace: "automation", subTab: "assistant" },
    keywords: "asistan notlar yapilacaklar tekrarlayan takvim ics",
  },
  {
    id: "team-agents",
    label: "Ajan Kütüphanesi",
    group: "Ekip & Ajanlar",
    route: { workspace: "team", subTab: "agents" },
    shortcut: "Ctrl+3",
    keywords: "ajanlar agents rol prompt arac izinleri",
  },
  {
    id: "team-inbox",
    label: "Rol İş Kutusu (AI Çalışanlar)",
    group: "Ekip & Ajanlar",
    route: { workspace: "team", subTab: "inbox" },
    keywords: "is kutusu inbox employee calisan kuyruk onay",
  },
  {
    id: "team-memory",
    label: "Yetenek & Performans Belleği",
    group: "Ekip & Ajanlar",
    route: { workspace: "team", subTab: "memory" },
    keywords: "yetenek performans skor bellek memory profil",
  },
  {
    id: "knowledge-rag",
    label: "RAG Klasör İndeksleri & Arama",
    group: "Bilgi & RAG",
    route: { workspace: "knowledge", subTab: "rag" },
    shortcut: "Ctrl+4",
    keywords: "rag indeks klasor arama chroma minilm fts5",
  },
  {
    id: "knowledge-decisions",
    label: "Kısa Bellek & Proje Kararları",
    group: "Bilgi & RAG",
    route: { workspace: "knowledge", subTab: "decisions" },
    keywords: "kisa bellek proje karar kararlari memory",
  },
  {
    id: "ops-overview",
    label: "Operasyon Özeti & Checkpoint Kurtarma",
    group: "Operasyon",
    route: { workspace: "ops", subTab: "overview" },
    shortcut: "Ctrl+5",
    keywords: "operasyon ops kpi sidecar kesilen kurtarma checkpoint",
  },
  {
    id: "ops-traces",
    label: "Çalıştırma Geçmişi & OTel İzleri",
    group: "Operasyon",
    route: { workspace: "ops", subTab: "traces" },
    keywords: "otel opentelemetry trace span selale gecmis",
  },
  {
    id: "ops-audit",
    label: "Komut Denetim Günlüğü",
    group: "Operasyon",
    route: { workspace: "ops", subTab: "audit" },
    keywords: "komut gunluk audit log terminal",
  },
  {
    id: "settings-providers",
    label: "Sağlayıcılar & Modeller",
    group: "Sistem & Ayarlar",
    route: { workspace: "settings", subTab: "providers" },
    shortcut: "Ctrl+6",
    keywords: "saglayicilar providers ollama openai api model",
  },
  {
    id: "settings-cli",
    label: "CLI Araçları (Cursor, Codex, Claude, Antigravity)",
    group: "Sistem & Ayarlar",
    route: { workspace: "settings", subTab: "cli-tools" },
    keywords: "cli cursor codex claude antigravity senkronize",
  },
  {
    id: "settings-compare",
    label: "CLI Karşılaştırma Labı",
    group: "Sistem & Ayarlar",
    route: { workspace: "settings", subTab: "compare" },
    keywords: "karsilastir compare a/b test cli",
  },
  {
    id: "settings-security",
    label: "Güvenlik & Sandbox Politikası",
    group: "Sistem & Ayarlar",
    route: { workspace: "settings", subTab: "security" },
    keywords: "guvenlik security sandbox strict workspace",
  },
  {
    id: "settings-hooks",
    label: "Komut Hook'ları",
    group: "Sistem & Ayarlar",
    route: { workspace: "settings", subTab: "hooks" },
    keywords: "hook hooks pretooluse guard script",
  },
  {
    id: "settings-about",
    label: "Hakkında & Çalışma Ortamı",
    group: "Sistem & Ayarlar",
    route: { workspace: "settings", subTab: "about" },
    keywords: "hakkinda surum version tauri node python",
  },
];

export function routeFromLegacyView(view: SecondaryView): AppRoute {
  switch (view) {
    case null:
      return { workspace: "studio" };
    case "workflows":
      return { workspace: "automation", subTab: "workflows" };
    case "assistant":
      return { workspace: "automation", subTab: "assistant" };
    case "agents":
      return { workspace: "team", subTab: "agents" };
    case "memory":
      return { workspace: "team", subTab: "memory" };
    case "rag":
      return { workspace: "knowledge", subTab: "rag" };
    case "ops":
      return { workspace: "ops", subTab: "overview" };
    case "providers":
      return { workspace: "settings", subTab: "providers" };
    case "cli-tools":
      return { workspace: "settings", subTab: "cli-tools" };
    case "compare":
      return { workspace: "settings", subTab: "compare" };
    case "security":
      return { workspace: "settings", subTab: "security" };
    case "hooks":
      return { workspace: "settings", subTab: "hooks" };
  }
}

export function legacyViewFromRoute(route: AppRoute): SecondaryView {
  if (route.workspace === "studio") return null;
  if (route.workspace === "automation") {
    return route.subTab === "assistant" ? "assistant" : "workflows";
  }
  if (route.workspace === "team") {
    return route.subTab === "memory" ? "memory" : "agents";
  }
  if (route.workspace === "knowledge") {
    return "rag";
  }
  if (route.workspace === "ops") {
    return "ops";
  }
  // settings
  switch (route.subTab) {
    case "cli-tools":
      return "cli-tools";
    case "compare":
      return "compare";
    case "security":
      return "security";
    case "hooks":
      return "hooks";
    default:
      return "providers";
  }
}
