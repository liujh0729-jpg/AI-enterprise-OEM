// The existing dsh job controller injects notices at step boundaries while an
// agent is busy, and follows up only when idle. It never cancels its active turn.
import { stopPolicy } from './manual-stop.js';
import { trackingEnded } from './generation.js';
import type { GenerationMonitor } from './generation.js';
import type { GenerationRecord } from './contracts.js';

/** The tool reply a page command hands back. */
interface ToolReply {
  isError?: boolean
  content?: Array<{ type: string; text?: string }>
  structuredContent?: Record<string, unknown>
}

/** The dsh background-job handle the producer reports through. */
interface JobHandle {
  id: string | number
  append(text: string): void
  updateProgress(text: string): void
}

/** The job spec `jobs.start()` admits. */
interface JobSpec {
  kind: string
  owner: string
  label: string
  run(job: JobHandle): { done: Promise<unknown>; cancel(reason?: string): void }
}

/** The slice of the dsh jobs service this module calls. */
interface JobsService { start(spec: JobSpec): void }

/** What one finished generation reports to the job controller. */
interface JobOutcome {
  status: 'completed' | 'killed' | 'failed'
  detail: string
  result?: string
}

function completionOutcome(completion: Record<string, any>, promptId: string): JobOutcome {
  const policy = stopPolicy(completion.status);
  const unknown = completion.status === 'not_found';
  return { status: completion.status === 'completed' || unknown ? 'completed'
    : ['interrupted', 'cancelled', 'monitor_stopped'].includes(completion.status) ? 'killed' : 'failed',
    // dsh's initial wake-up notice includes detail, but not result. Put the
    // stop instruction here so the model sees it before calling another tool.
    detail: (unknown ? 'ComfyUI 任务跟踪结束，结果无法确认' : 'ComfyUI ' + completion.status) + '; prompt_id: ' + promptId
      + (policy.message || completion.message ? '；' + (policy.message || completion.message) : ''),
    result: JSON.stringify({ ...completion, ...policy }) };
}
export const missingJobController = (error: unknown): boolean => /^background jobs unavailable: no job controller serves this agent\b/.test((error as Error)?.message || '');

async function runWithoutCompletionJob(invoke: (signal?: AbortSignal) => Promise<ToolReply>, signal?: AbortSignal, controllerError?: Error | null): Promise<ToolReply> {
  const result = await invoke(signal);
  if (result.isError) return result;
  const data = { ...result.structuredContent, completionNotification: false,
    completionNotificationReason: '当前 Agent 未加载后台任务控制器。生成已提交，进度跟踪和结果自动展示正常，但完成后不会自动唤醒 AI；需要当场等待可用 wait_for_completion，勿 sleep 或重复 run。',
    ...(controllerError ? { completionControllerError: controllerError.message } : {}) };
  return { ...result, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

export type CompletionJobResult = Promise<ToolReply>;

export function runWithCompletionJob(jobs: JobsService | null | undefined, sessionId: string, invoke: (signal?: AbortSignal) => Promise<ToolReply>, monitor: GenerationMonitor, signal?: AbortSignal, ensureController?: () => Promise<unknown>): CompletionJobResult {
  if (!jobs) return runWithoutCompletionJob(invoke, signal);
  let submitted!: (value: ToolReply) => void, record: GenerationRecord | undefined;
  const submission = new Promise<ToolReply>(resolve => { submitted = resolve; });
  const controller = new AbortController();
  let producerStarted = false;
  const spec: JobSpec = {
    kind: 'comfyui', owner: sessionId, label: 'ComfyUI 生成完成通知',
    run(job: JobHandle) {
      producerStarted = true;
      const done: Promise<JobOutcome> = (async (): Promise<JobOutcome> => {
        try {
          const result = await invoke(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
          if (result.isError) {
            submitted(result);
            return { status: 'failed', detail: result.content?.[0]?.text || '生成提交未确认；请检查 queue/history，勿重复提交。' };
          }
          const data: Record<string, unknown> = { ...result.structuredContent, job_id: job.id, completionNotification: true,
            jobType: 'completion_notification', cancelGenerationTool: 'interrupt' };
          record = monitor.owned(String(data.prompt_id), sessionId); record.notificationAttached = true;
          // Provenance gains the dsh job that is now waiting for this generation; the job id
          // exists only after admission, which is why it is attached here and not at submit.
          monitor.attachJob(record, String(job.id));
          job.append('prompt_id: ' + data.prompt_id + '\n生成结束后用 get_image 检查结果；不需要 sleep 或轮询。\n');
          job.updateProgress('等待 ComfyUI 生成完成');
          submitted({ ...result, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] });
          const completion = await monitor.wait(String(data.prompt_id), sessionId, controller.signal);
          if (trackingEnded(completion)) { record.notificationDelivered = true; monitor.changed(); }
          return completionOutcome(completion, String(data.prompt_id));
        } catch (error) {
          submitted({ isError: true, content: [{ type: 'text', text: (error as Error).message }] });
          return { status: controller.signal.aborted ? 'killed' : 'failed',
            detail: controller.signal.aborted ? '通知等待已停止；生成未因此取消，请查 queue/history。' : (error as Error).message };
        }
      })();
      return { done, cancel(reason?: string) { if (record && !['owner disposed', 'jobs service disposed'].includes(reason ?? '')) { record.notificationDisabled = true; monitor.changed(); } controller.abort(new Error(reason || '生成通知等待已取消')); } };
    }
  };
  try { jobs.start(spec); } catch (error) {
    // Only a known admission failure BEFORE the producer runs is safe to
    // bypass. Never retry a submission or conceal capacity/other job failures.
    if (!producerStarted && /^background jobs unavailable: (?:no job controller serves this agent\b|load @deepseek-ai\/dsh-jobs\b)/.test((error as Error).message)) {
      if (missingJobController(error) && ensureController) return (async (): Promise<ToolReply> => {
        try { await ensureController(); }
        catch (controllerError) { return runWithoutCompletionJob(invoke, signal, controllerError as Error); }
        // No producer ran before controller admission, so this is not a retry
        // of generation. The second admission may submit exactly once.
        return runWithCompletionJob(jobs, sessionId, invoke, monitor, signal);
      })();
      return runWithoutCompletionJob(invoke, signal);
    }
    throw error;
  }
  return submission;
}
export function resumeCompletionJob(jobs: JobsService, record: GenerationRecord, monitor: GenerationMonitor, ensureController?: () => Promise<unknown>): Promise<unknown> | undefined {
  // A historical task with no available result has nothing left to wait for.
  // Keep it in list_tasks, but do not create a new job or wake the agent again.
  if (record.result?.status === 'not_found') return;
  if (record.notificationAttached || record.notificationDelivered || record.notificationDisabled) return;
  const controller = new AbortController();
  let producerStarted = false;
  const spec: JobSpec = { kind: 'comfyui', owner: record.sessionId, label: 'ComfyUI 恢复任务完成通知', run(job: JobHandle) {
    producerStarted = true;
    record.notificationAttached = true;
    monitor.attachJob(record, String(job.id));
    job.append('恢复 prompt_id: ' + record.promptId + '；不会重复提交生成。\n');
    const done = monitor.wait(record.promptId, record.sessionId, controller.signal).then(completion => {
      if (trackingEnded(completion)) { record.notificationDelivered = true; monitor.changed(); }
      return completionOutcome(completion, record.promptId);
    }, (error: Error) => ({ status: 'killed', detail: error.message }));
    return { done, cancel(reason?: string) { if (!['owner disposed', 'jobs service disposed'].includes(reason ?? '')) { record.notificationDisabled = true; monitor.changed(); } controller.abort(new Error(reason || '通知等待已取消')); } };
  } };
  try { jobs.start(spec); } catch (error) {
    if (!producerStarted && missingJobController(error) && ensureController) return ensureController()
      .then(() => resumeCompletionJob(jobs, record, monitor));
    throw error;
  }
}
