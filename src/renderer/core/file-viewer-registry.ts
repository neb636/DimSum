import type { FileViewerDefinition } from "@dimsum/sdk";
import { globMatcher } from "../../shared/glob";
import { Registry } from "./registry";

export type { FileViewerDefinition } from "@dimsum/sdk";

/** Other ways to show files of some kind, offered in the file's own tab beside its code. */
export class FileViewerRegistry extends Registry<FileViewerDefinition> {
  private readonly matchers = new WeakMap<FileViewerDefinition, (path: string) => boolean>();

  /** The viewers for a path in workspace `scope`, in the order they were registered. */
  forPath(path: string, scope?: string): FileViewerDefinition[] {
    return this.list(scope).filter((viewer) => {
      let matches = this.matchers.get(viewer);
      if (!matches) this.matchers.set(viewer, matches = globMatcher(viewer.patterns));
      return matches(path);
    });
  }
}
