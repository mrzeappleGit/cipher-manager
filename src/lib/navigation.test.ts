import { expect, it } from "vitest";
import { PLACES, placeOf, SCREENS } from "./navigation";

it("keeps core work and every existing utility discoverable from one route definition", () => {
  const routes = SCREENS.map((s) => s.to);
  expect(new Set(routes).size).toBe(routes.length);
  for (const route of ["/", "/missions", "/documents", "/agents", "/automations", "/chat", "/bookmarks", "/highlights", "/schedule", "/search", "/usage", "/settings"]) expect(routes).toContain(route);
  expect(PLACES.map((p) => p.label)).toEqual(["Today", "Calendar & tasks", "Agents", "Goals", "Projects", "Notes", "Create", "System"]);
});

it("knows the place of a page, and of what is opened from it", () => {
  for (const [path, place] of Object.entries({
    "/": "Today", "/daily": "Today", "/deck": "Calendar & tasks", "/projects/a/sessions/b": "Projects", "/missions/1": "Goals", "/settings": "System", "/chat": undefined, "/nowhere": undefined,
  })) expect(placeOf(path)?.label, path).toBe(place);
});
