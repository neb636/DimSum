import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type DefaultTheme } from "vitepress";

const REPO = "https://github.com/neb636/DimSum";
const root = fileURLToPath(new URL("..", import.meta.url));

/** One slug rule for both the heading anchors and the sidebar links built from them, so they always match. */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/<[^>]*>|`/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** A page's source with `<!--@include: file-->` lines replaced by the file they name, as VitePress renders it. */
function source(file: string): string {
  return readFileSync(file, "utf8").replace(/^<!--@include:\s*(.+?)(?:\{(\d*),(\d*)\})?\s*-->$/gm,
    (_, included: string, from?: string, to?: string) => {
      const lines = source(resolve(dirname(file), included)).split("\n");
      return lines.slice(from ? Number(from) - 1 : 0, to ? Number(to) : undefined).join("\n");
    });
}

/** The page's `##` headings, read from its source, shown under the page in the sidebar while it is open. */
function sections(link: string): DefaultTheme.SidebarItem[] {
  const file = `${root}${link.replace(/^\//, "").replace(/(^|\/)$/, "$1index")}.md`;
  const text = source(file).replace(/```[\s\S]*?```/g, "");
  return [...text.matchAll(/^## (.+)$/gm)].map(([, text]) => {
    const label = text.replace(/`/g, "").trim();
    return { text: label, link: `${link}#${slugify(text)}` };
  });
}

function page(text: string, link: string): DefaultTheme.SidebarItem {
  const items = sections(link);
  return items.length ? { text, link, items } : { text, link };
}

const sidebar: DefaultTheme.SidebarItem[] = [
  { text: "Introduction", items: [
    page("What is DimSum", "/introduction"),
    page("Installation", "/install"),
    page("Your first session", "/first-session"),
  ] },
  { text: "Working with agents", items: [
    page("The workbench", "/guide/workbench"),
    page("Agent sessions", "/guide/agent-sessions"),
    page("Attachments and pictures", "/guide/attachments"),
    page("Session activity and undo", "/guide/session-activity"),
    page("Personas and instructions", "/guide/personas-instructions"),
    page("Worktrees", "/guide/worktrees"),
  ] },
  { text: "Around the agents", items: [
    page("Files and the editor", "/guide/files"),
    page("Source control", "/guide/source-control"),
    page("Command palette and keys", "/guide/command-palette"),
    page("Tasks and secrets", "/guide/tasks"),
    page("AI usage and resources", "/guide/ai-usage-resources"),
    page("Menu bar and quick commands", "/guide/quick-commands"),
    page("Workspace trust", "/guide/trust"),
  ] },
  { text: "Configure", items: [
    page("Settings", "/configure/settings"),
    page("Configuration files", "/configure/config-files"),
    page("Environment variables", "/configure/environment"),
  ] },
  { text: "Extend", items: [
    page("Extensions", "/extend/"),
    page("Your first extension", "/extend/first-extension"),
    page("Make it yours", "/extend/recipes"),
    page("SDK guide", "/extend/sdk"),
    page("Connect another agent CLI", "/extend/agent-cli"),
  ] },
  { text: "Reference", items: [
    page("Harnesses", "/reference/harnesses"),
    page("Keyboard shortcuts", "/reference/keyboard-shortcuts"),
    page("Troubleshooting", "/reference/troubleshooting"),
    page("Data and privacy", "/reference/privacy"),
  ] },
];

const nav: DefaultTheme.NavItem[] = [
  { text: "Guide", link: "/introduction", activeMatch: "^/(introduction|install|first-session|guide/)" },
  { text: "Configure", link: "/configure/settings", activeMatch: "^/configure/" },
  { text: "Extend", link: "/extend/", activeMatch: "^/extend/" },
  { text: "Reference", link: "/reference/harnesses", activeMatch: "^/reference/" },
];

export default defineConfig({
  title: "DimSum",
  titleTemplate: ":title · DimSum Docs",
  description: "A local workbench that runs coding agents in their own native CLIs.",
  lang: "en-US",
  base: "/DimSum/",
  cleanUrls: true,
  lastUpdated: true,
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/DimSum/favicon.svg" }],
    ["meta", { property: "og:title", content: "DimSum" }],
    ["meta", { property: "og:description", content: "A local workbench that runs coding agents in their own native CLIs." }],
  ],
  markdown: {
    anchor: { slugify },
    theme: { light: "github-light", dark: "github-dark-dimmed" },
  },
  themeConfig: {
    logo: { src: "/favicon.svg", alt: "" },
    nav,
    sidebar,
    aside: false,
    outline: false,
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: REPO }],
    editLink: { pattern: `${REPO}/edit/main/site/:path`, text: "Edit this page" },
    docFooter: { prev: "Previous", next: "Next" },
  },
});
