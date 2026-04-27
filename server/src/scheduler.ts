import cron from "node-cron";
import type { CronJob } from "./data/store.js";
import { getStore } from "./data/store.js";
import { runChatTurn } from "./session.js";

const tasks = new Map<string, cron.ScheduledTask>();

export function reloadCronJobs(): void {
  for (const t of tasks.values()) {
    t.stop();
  }
  tasks.clear();
  const jobs = getStore().jobs.filter((j) => j.enabled);
  for (const job of jobs) {
    if (!cron.validate(job.cronExpr)) {
      console.warn(
        `[ChikaBot] Skipping job "${job.name}": invalid cron "${job.cronExpr}"`
      );
      continue;
    }
    const task = cron.schedule(job.cronExpr, () => {
      void (async () => {
        const sid = `cron:${job.id}`;
        try {
          await runChatTurn(sid, job.prompt, {
            automationReadOnly: job.readOnlyAutomation,
            source: "cron",
          });
        } catch (e) {
          console.error(`[ChikaBot] Cron job ${job.name}:`, e);
        }
      })();
    });
    tasks.set(job.id, task);
  }
  if (tasks.size > 0) {
    console.log(`[ChikaBot] Scheduled ${tasks.size} cron job(s)`);
  }
}
