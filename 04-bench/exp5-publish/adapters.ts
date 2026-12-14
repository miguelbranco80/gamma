import { dirname } from "node:path";
import { Archive } from "./archive.ts";
import type { PublishExternals } from "./generated/publish.ts";
import type { IndexerExternals } from "./generated/indexer.ts";

export function adapters(archive: Archive) {
  const externals: PublishExternals & IndexerExternals = {
    Objects: {
      inspect: async ({ blob }) => archive.contains(blob) ? { tag: "Present", value: blob } : { tag: "Absent" },
    },
    Repository: {
      current: async ({ edit }) => ({ tag: "Head", value: archive.head(edit.channel) }),
      apply: async ({ edit, observed, accept }) => ({ tag: archive.apply(edit, observed, accept) }),
      find: async ({ edit }) => {
        const answer = archive.find(edit);
        return answer ? { tag: "Known", value: answer } : { tag: "Absent" };
      },
    },
  };
  return { externals, verify: archive.verify };
}

export function createAdapters({ db }: { db: string }) {
  return adapters(new Archive(dirname(db)));
}
