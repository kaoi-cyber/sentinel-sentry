// Server-only: reads and writes the learning store (.sentry/learning.json).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { emptyStore, type LearningStore } from "../sentry/learning";
import { stateDir } from "./status";

export const learnFile = () => path.join(stateDir(), "learning.json");

export function readStore(): LearningStore {
  const file = learnFile();
  if (!existsSync(file)) return emptyStore();
  try {
    return JSON.parse(readFileSync(file, "utf8")) as LearningStore;
  } catch {
    return emptyStore();
  }
}

export function writeStore(store: LearningStore) {
  mkdirSync(stateDir(), { recursive: true });
  const tmp = learnFile() + ".tmp";
  writeFileSync(tmp, JSON.stringify(store, null, 2));
  renameSync(tmp, learnFile());
}
