import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { FloorLampLayout } from "./device-dashboard";

export function homeAssistantConfigPath() {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "stapp", "homeassistant.json");
}

export async function homeAssistantConnection(configPath: string) {
  const { api_url, token } = JSON.parse(await readFile(configPath, "utf8"));
  const url = new URL(api_url);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    typeof token !== "string" ||
    !token
  )
    throw new Error("Invalid private Home Assistant configuration");
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.pathname = "/api/websocket";
  url.search = "";
  url.hash = "";
  return { url, token: token as string };
}

export function isBulbOrder(value: unknown): value is FloorLampLayout["bulbs"] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    new Set(value).size === 3 &&
    value.every((id) => typeof id === "string" && id.length > 0)
  );
}

export async function readLamp(path: string): Promise<FloorLampLayout | undefined> {
  try {
    const lamp = JSON.parse(await readFile(path, "utf8"));
    if (!isBulbOrder(lamp?.bulbs)) throw new Error("Invalid floor lamp layout");
    return { bulbs: lamp.bulbs, arranged: lamp.arranged === true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
