import type { SimRun } from "./sim-types";

export const demoBase = process.env.NEXT_PUBLIC_DEMO_BASE ?? "";
export const isDemo = Boolean(demoBase);

export function demoPage(path: string) {
  return path.replace(/\/$/, "") || "/monitoring";
}

export async function savedDemo(preset: string | undefined, key: string | undefined, signal: AbortSignal) {
  const response = await fetch(demoBase + "/runs/index.json", { signal, cache: "no-cache" });
  if (!response.ok) throw new Error("Не удалось загрузить список демонстраций.");
  const runs: Record<string, string> = await response.json();
  const fallback = key && !Object.values(runs).includes(key);
  const id = key && !fallback ? key : runs[preset ?? "surgut-showcase"];
  if (!id || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Выбери один из готовых сценариев.");
  const file = await fetch(demoBase + "/runs/" + id + "/run.json", { signal });
  if (!file.ok) throw new Error("Не удалось загрузить прогон. Выбери сценарий ещё раз.");
  const result: SimRun = await file.json();
  if (result.run_id !== id || result.mode !== "computed") throw new Error("Повреждён файл прогона.");
  return result;
}
