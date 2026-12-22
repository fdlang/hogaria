export type NotificationBackgroundScheduler = (task: Promise<void>) => void;

export function scheduleNotificationFastPath(input: {
  method: string | undefined;
  pathname: string;
  status: number;
  flush: () => Promise<void>;
  schedule: NotificationBackgroundScheduler;
  report?: (code: string) => void;
}): boolean {
  if (input.method === "GET" || input.status >= 400 || input.pathname.startsWith("/notifications/")) return false;
  const task = input.flush().catch(() => (input.report ?? console.error)("APP_NOTIFICATION_FAST_PATH_FAILED"));
  input.schedule(task);
  return true;
}
