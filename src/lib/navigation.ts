// The eight places of the app and their pages. Also loaded inside the shell's tools, so it stays independent of the API.
const desktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && !("__CIPHER_SNAPSHOT__" in window);

export interface NavItem {
  to: string;
  /** Its full name, for lists where its place is not in sight. */
  label: string;
  /** Its name beside the other pages of its place, where a shorter one will do. */
  tab?: string;
  end: boolean;
  /** Other words people look for it by. */
  keywords: string[];
}
const item = (to: string, label: string, ...keywords: string[]): NavItem => ({ to, label, keywords, end: to === "/" || to === "/chat" });
const short = (tab: string, page: NavItem): NavItem => ({ ...page, tab });

export interface Place {
  /** What its sign says. */
  label: string;
  /** What it says on a phone, which has room for four signs. The others stand under More. */
  phone?: string;
  /** The first one is where the sign leads. */
  pages: NavItem[];
}

export const PLACES: Place[] = [
  { label: "Today", phone: "Today", pages: [
    item("/", "Today", "overview", "home", "resume", "priorities"),
    item("/daily", "Daily recaps", "summaries"),
  ] },
  { label: "Calendar & tasks", phone: "Calendar", pages: [
    item("/deck", "Calendar & tasks", "deck", "agenda", "meetings", "calendar tasks", "to-do"),
  ] },
  { label: "Agents", phone: "Agents", pages: [
    short("Sessions", item("/agents", "Agents", "terminal", "agent sessions")),
    item("/automations", "Automations", "scheduled jobs"),
    item("/skills", "Skills"),
  ] },
  { label: "Goals", pages: [
    ...(desktop ? [item("/goals", "Goals & approvals", "stages", "agent handoff", "automation suggestions", "away", "goals approvals")] : []),
    item("/missions", "Missions", "checklists"),
  ] },
  { label: "Projects", phone: "Projects", pages: [
    ...(desktop ? [short("Map", item("/map", "Project map", "graph", "connections", "relationships", "work map"))] : []),
    desktop ? short("List", item("/projects", "Projects", "coding projects")) : item("/projects", "Projects", "coding projects"),
    ...(desktop ? [item("/patchrook", "Patchrook", "pull requests", "pr reviews", "github reviews")] : []),
    item("/ask", "Recall history", "ask", "past conversations"),
    item("/search", "Search", "transcripts", "messages"),
  ] },
  { label: "Notes", pages: [
    item("/documents", "Knowledge", "documents", "notes", "vault", "backlinks"),
    item("/bookmarks", "Bookmarks", "saved messages"),
  ] },
  { label: "Create", pages: [
    item("/schedule", "Schedule maker", "stream schedule"),
    item("/highlights", "Highlights", "clips", "twitch"),
    item("/screenshots", "Screenshots", "gallery", "shots"),
  ] },
  { label: "System", pages: [
    item("/usage", "Usage", "dashboard", "tokens", "activity"),
    item("/monitor", "Monitor"),
    item("/cleanup", "Cleanup", "disk", "space"),
    item("/roadmap", "Roadmap", "phases"),
    item("/settings", "Settings", "preferences", "config", "options"),
  ] },
];

/** The conversation has no sign: the field in the head of every page leads there. */
export const CIPHER_PAGES: NavItem[] = [
  item("/chat", "Ask Cipher", "chat", "assistant"),
  ...(desktop ? [item("/chat/work", "Ask about my work", "work brief", "blockers", "next steps", "where I left off")] : []),
];

export const SCREENS = [...PLACES.flatMap((place) => place.pages), ...CIPHER_PAGES];

/** The place an address belongs to, also for one project, one session or one mission. */
export const placeOf = (pathname: string): Place | undefined =>
  PLACES.find((place) => place.pages.some(({ to }) => pathname === to || (to !== "/" && pathname.startsWith(`${to}/`))));

/** Names come before other words, and equally good matches keep the order of the places. */
export function findScreens(query: string) {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return SCREENS;
  const rank = ({ label, keywords }: NavItem) => {
    const name = label.toLowerCase();
    return name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : keywords.some((word) => word.includes(q)) ? 3 : 4;
  };
  return SCREENS.filter((screen) => rank(screen) < 4).sort((a, b) => rank(a) - rank(b));
}
