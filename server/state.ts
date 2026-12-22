import {promises as fs} from "node:fs";
import path from "node:path";

/**
 * Read a JSON state file. A missing file gives the fallback. A damaged file is
 * set aside and the last good copy is used, so that the next write cannot
 * replace the listener's data with an empty document. Any other read error is
 * reported instead of being treated as "empty".
 */
export async function readState<T>(file: string, fallback: T): Promise<T> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    const aside = `${file}.corrupt-${Date.now()}`;
    await fs.rename(file, aside);
    console.warn(`${path.basename(file)} was damaged and kept as ${path.basename(aside)}.`);
    try {
      const backup = JSON.parse(await fs.readFile(`${file}.bak`, "utf8")) as T;
      await fs.copyFile(`${file}.bak`, file);
      return backup;
    } catch {
      return fallback;
    }
  }
}

/** Replace a state file in one step and keep the previous version as `.bak`. */
export async function writeState(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await fs.copyFile(file, `${file}.bak`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await fs.rename(temporary, file);
}
