import { fingerprintHash } from "../url/normalize.js";
import { scopeFingerprint, validateSettings } from "../settings.js";
import type { CrawlQueue } from "../queue/types.js";
import {
  addActivity,
  claimDueSchedules,
  disableSchedule,
  getProject,
  insertRun,
  markRunQueueFailed,
  setRunJob,
  setScheduleNext,
} from "../db/repo.js";
import { nextRunAt } from "../schedule/cron.js";

export async function tickSchedules(queue: CrawlQueue): Promise<number> {
  const due = await claimDueSchedules(10);
  let queued = 0;
  for (const schedule of due) {
    const project = await getProject(schedule.organization_id, schedule.project_id);
    if (!project?.authorization_confirmed_at || !project.domain_verified_at) {
      await disableSchedule(schedule.organization_id, schedule.project_id, schedule.id, "authorization_or_verification_missing");
      await addActivity({
        organizationId: schedule.organization_id,
        projectId: schedule.project_id,
        action: "project.schedule_skipped",
        detail: { scheduleId: schedule.id, reason: "authorization_or_verification_missing" },
      });
      continue;
    }
    const errors = validateSettings(project.settings, { domainVerified: true, scheduled: true });
    if (errors.length > 0) {
      await disableSchedule(schedule.organization_id, schedule.project_id, schedule.id, errors[0] ?? "invalid_settings");
      continue;
    }
    const config = { seedUrl: project.seed_url, origin: project.origin, settings: project.settings };
    const runId = await insertRun({
      organizationId: project.organization_id,
      projectId: project.id,
      trigger: "schedule",
      config,
      scopeFingerprint: fingerprintHash(scopeFingerprint(project.origin, project.settings)),
      createdBy: null,
    });
    try {
      const jobId = await queue.publish(runId);
      await setRunJob(project.organization_id, runId, jobId);
      if (!jobId) await markRunQueueFailed(project.organization_id, runId, "queue_rejected");
      else queued += 1;
    } catch (error) {
      await markRunQueueFailed(project.organization_id, runId, error instanceof Error ? error.message : "queue_unavailable");
    }
    await setScheduleNext(schedule.id, schedule.organization_id, nextRunAt(schedule.cron_expression, new Date()));
    await addActivity({
      organizationId: project.organization_id,
      projectId: project.id,
      action: "crawl.queued",
      detail: { runId, trigger: "schedule" },
    });
  }
  return queued;
}
