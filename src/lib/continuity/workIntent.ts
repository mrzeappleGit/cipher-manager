type Project = { id: string; name: string };
const order = ["current", "left", "blockers", "next"] as const;
type Topic = typeof order[number];
type Intent = { topics: Topic[]; project: string; terms: string[]; issue?: string; completedOnly?: true };
type Cue = Topic | "brief" | "finished";

const words = (s: string) => s.normalize().toLowerCase().replace(/['’](s|re|m|ve|d|ll)\b/g, "")
  .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
const filler = new Set(words(
  "a an the i we my our me us you it this that what where which who why how when " +
  "can could should would need to do did have has is are am was were be been " +
  "and or with for of at about in by on from off up out there any anything all " +
  "please show give tell remind find search list get right now today currently still " +
  "work working projects project tasks task steps step actions action time last recent recently"
));

// Consume specific phrases first so "was I working on" doesn't also mean current work.
const cues: [Cue, RegExp][] = [
  ["brief", / (?:brief(?:ing)?|overview|summary|summari[sz]e|recap|catch me up)(?= )/g],
  ["left", / (?:le(?:ave|ft) (?:off|things)|where (?:were we|was i)|(?:was i|were we) working|did (?:i|we) do|worked|last session)(?= )/g],
  ["left", / (?:stop(?:ped)?|paused?|outcomes?|results?)(?= )/g],
  ["blockers", / (?:current )?(?:block(?:s|ed|ing|ers?)?(?: progress)?|stuck|waiting|obstacles?|roadblocks?|impediments?)(?= )/g],
  ["blockers", / (?:hold(?:ing)? (?:me |us |things )?up|getting in the way|slowing (?:me|us) down)(?= )/g],
  ["next", / (?:(?:should|can) (?:i|we) (?:be )?|needs? to )(?:do|work(?:ing)?|focus|tackle|start|pick up|finish|complete|ship)(?= )/g],
  ["next", / (?:needs?|left|remains?) to (?:be|get) (?:done|finished|completed)(?= )/g],
  ["next", / (?:next|prioriti(?:es|ze|se)|priority|resume|continue|unfinished|left|remains?|remaining|recommend(?:ations?)?)(?= )/g],
  ["finished", / (?:finish(?:ed)?|complet(?:e|ed)|done|accomplish(?:ed)?|ship(?:ped)?)(?= )/g],
  ["current", / (?:current|active|open|ongoing|progress|status|latest|updates?|goals?|doing|working on|going on|focus|underway|happening|on my plate)(?= )/g],
];

function aliases(projects: Project[]) {
  const names = new Map<string, Set<string>>();
  for (const { id, name } of projects) {
    // Keep both the display label and the base name so a duplicate never silently wins.
    const suffix = ` (${id.slice(0, 6)})`;
    const base = name.endsWith(suffix) ? name.slice(0, -suffix.length) : name.replace(/ \(\d+\)$/, "");
    for (const label of [name, base]) {
      const key = words(label).join(" ");
      if (!key) continue;
      if (!names.has(key)) names.set(key, new Set());
      names.get(key)!.add(id);
    }
  }
  return [...names].sort(([a], [b]) => b.length - a.length);
}

export function workIntent(question: string, projects: Project[], selected: string): Intent {
  const stop = (issue: string): Intent => ({ topics: [], terms: [], project: selected, issue });
  if (selected && !projects.some(p => p.id === selected))
    return stop("That project is no longer available. Choose another project.");

  let text = " " + words(question).join(" ") + " ";
  let named = "";
  for (const [key, ids] of aliases(projects)) {
    const mention = " " + key + " ";
    if (!text.includes(mention)) continue;
    // "project Work" explicitly names a project. "my work" alone does not.
    const generic = !key.includes(" ") && (filler.has(key) || cues.some(([, re]) => mention.match(re)));
    if (generic && !text.includes(" project" + mention)) continue;
    if (ids.size > 1 && !ids.has(selected))
      return stop("Several projects share that name. Select one to narrow the question.");
    const id = ids.has(selected) ? selected : [...ids][0];
    if (named && named !== id) return stop("Ask about one project at a time.");
    if (selected && selected !== id)
      return stop("The question names a different project. Change the selected project or the question.");
    named = id;
    text = text.replaceAll(" project" + mention, " ");
    if (!generic) text = text.replaceAll(mention, " ");
  }

  const found = new Set<Cue>();
  for (const [topic, pattern] of cues) {
    text = text.replace(pattern, () => { found.add(topic); return ""; });
  }
  const residual = words(text);
  if (residual.some((word, i) => residual[i - 1] === "project" && !filler.has(word)))
    return stop("I couldn't match that project. Choose it from the project list.");
  const terms = [...new Set(residual.filter(w => !filler.has(w)))];
  if (named && !found.size && !terms.length) found.add("current");
  if (found.has("finished")) found.add("left");
  const topics = order.filter(t => found.has("brief") || found.has(t));
  const intent: Intent = { topics, project: selected || named, terms };
  if (found.has("finished")) intent.completedOnly = true;
  return intent;
}
