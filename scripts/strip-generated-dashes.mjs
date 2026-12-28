import { readFile, writeFile } from "node:fs/promises";

const path = "worker-configuration.d.ts";
const text = await readFile(path, "utf8");
await writeFile(path, text.replaceAll("\u2014", " - ").replaceAll("\u2013", "-"));
