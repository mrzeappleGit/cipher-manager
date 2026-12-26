const NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  files: "File save",
  git: "Git",
  missions: "Mission",
  tasks: "Task",
  calendar: "Calendar",
  foreground: "Active window",
  meetings: "Meeting note",
  notes: "Note",
  browser: "Chrome",
  "vision-blender": "Blender screenshot",
  "vision-premiere": "Premiere Pro screenshot",
  "vision-afterfx": "After Effects screenshot",
  user: "Your correction",
};

/** Where one piece of the private history comes from. A source that is new here keeps its id. */
export const sourceName = (id: string): string => NAMES[id] ?? id;

const PLURAL: Record<string, string> = {
  files: "File saves",
  missions: "Missions",
  tasks: "Tasks",
  foreground: "Creative apps",
  meetings: "Meeting notes",
  notes: "Vault notes",
  "vision-blender": "Blender screenshots",
  "vision-premiere": "Premiere Pro screenshots",
  "vision-afterfx": "After Effects screenshots",
};

/** A source as a whole, where it is switched on or allowed. */
export const sourceTitle = (id: string): string => PLURAL[id] ?? sourceName(id);
