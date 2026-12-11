import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Blank-menu bug (2026-11-29): with framer-motion's AnimatePresence mode="wait" the NEW content is only shown after the old
// one has finished its exit animation. Switching quickly (menus, the app tour, kiosk screens) could stall that hand-over and
// leave the new content fully transparent. Use the CSS classes "view-in" / "view-in-soft" for enter animations instead.

const root = join(__dirname, "..");

function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

describe("page and menu transitions", () => {
  it("never make new content wait for old content to animate out", () => {
    const offenders = sources(root)
      .filter((path) => /<AnimatePresence[^>]*mode=["'{]+wait/.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path).split("\\").join("/"));
    expect(offenders).toEqual([]);
  });
});
