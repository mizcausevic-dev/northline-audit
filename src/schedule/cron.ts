const EVERY_N = /^\*\/([1-9]\d?) \* \* \* \*$/;
const HOURLY = /^([0-5]?\d) \* \* \* \*$/;
const DAILY = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* \*$/;
const WEEKLY = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* ([0-6])$/;

export function validateCron(expression: string): string | null {
  const value = expression.trim();
  if (EVERY_N.test(value) || HOURLY.test(value) || DAILY.test(value) || WEEKLY.test(value)) return null;
  return "Unsupported schedule. Use */N * * * *, M * * * *, M H * * *, or M H * * D. N is 1 to 59, D is 0 (Sunday) through 6.";
}

export function nextRunAt(expression: string, from: Date): Date {
  const error = validateCron(expression.trim());
  if (error) throw new Error(error);
  const start = new Date(from.getTime());
  start.setUTCSeconds(0, 0);
  start.setUTCMinutes(start.getUTCMinutes() + 1);
  for (let i = 0; i < 366 * 24 * 60; i += 1) {
    const candidate = new Date(start.getTime() + i * 60_000);
    if (matches(expression.trim(), candidate)) return candidate;
  }
  throw new Error("No matching schedule time within a year.");
}

function matches(expression: string, date: Date): boolean {
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const day = date.getUTCDay();
  const every = EVERY_N.exec(expression);
  if (every) return minute % Number(every[1]) === 0;
  const hourly = HOURLY.exec(expression);
  if (hourly) return minute === Number(hourly[1]);
  const daily = DAILY.exec(expression);
  if (daily) return minute === Number(daily[1]) && hour === Number(daily[2]);
  const weekly = WEEKLY.exec(expression);
  if (weekly) return minute === Number(weekly[1]) && hour === Number(weekly[2]) && day === Number(weekly[3]);
  return false;
}
