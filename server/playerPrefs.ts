import path from "node:path";
import {readState, writeState} from "./state.js";

/**
 * The window validates its own preferences; the file is shared with the
 * desktop app, so fields unknown to this version are kept as they are.
 */
export type ServerPlayerPrefs = Record<string, unknown>;

const isRecord = (value: unknown): value is ServerPlayerPrefs =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

export class PlayerPrefsRepository {
  constructor(private readonly stateDirectory: string) {}

  private get filePath() {
    return path.join(this.stateDirectory, "player.json");
  }

  async read(): Promise<ServerPlayerPrefs> {
    const stored = await readState<unknown>(this.filePath, {});
    return isRecord(stored) ? stored : {};
  }

  async write(prefs: unknown): Promise<ServerPlayerPrefs> {
    const next = {...await this.read(), ...(isRecord(prefs) ? prefs : {})};
    await writeState(this.filePath, next);
    return next;
  }
}
