import { day, policy } from "./grace";
import { localBillingDay } from "./schedule";

import type { Notice, NoticeKind } from "./notice-types";
export type { Notice, NoticeKind, NoticeRow } from "./notice-types";

export function noticeStart(kind: NoticeKind, env: Record<string, string | undefined> = process.env) {
  const value = env["DEALER_NOTICE_" + kind.toUpperCase() + "_FROM"];
  return value && /^\d{4}-\d\d-\d\dT.*Z$/.test(value) && Number.isFinite(Date.parse(value))
    ? Date.parse(value)
    : null;
}

export function noticeSchedule(input: {
  dealerId: string;
  version: string;
  now: Date;
  grant: Date | null;
  grace: unknown;
  first: Date | null;
  extension?: Date;
  invited: boolean;
  paymentDays?: number;
  signupDays?: number;
  created: Date;
}) {
  const { now, grant, first, version, invited, created } = input;
  const notices: Notice[] = [];
  function add(kind: NoticeKind, date: Date, text: string) {
    if (!Number.isFinite(+date) || +date < +created || +date <= +now - day) return;
    const at = date.toISOString();
    notices.push({ kind, at, text, key: [version, kind, at].join("/") });
  }
  if (first && first > now && !invited && input.paymentDays !== undefined) {
    add(
      "payment",
      new Date(+first - input.paymentDays * day),
      "First payment on " + localBillingDay(first) + ".",
    );
    return notices;
  }
  if (grant) {
    const cfg = policy(input.grace);
    const days = cfg.overrides[input.dealerId] ?? cfg.days;
    if (input.extension && invited && first && first > now && grant > now && input.extension <= now)
      add(
        "extension",
        input.extension,
        "Your free grant was extended. If you accept this offer, your first monthly payment starts on " +
          localBillingDay(first) +
          ".",
      );
    if (grant > now)
      for (const n of [14, 7, 1])
        add(
          "grant",
          new Date(+grant - n * day),
          "Free access ends in " + n + (n === 1 ? " day." : " days."),
        );
    if (days > 0) {
      add(
        "grace",
        grant,
        "Your grace period has started. Eligible listings stay visible for " +
          days +
          " days. New publishing is paused.",
      );
      for (const n of [7, 2])
        if (n < days)
          add("grace", new Date(+grant + (days - n) * day), "Your grace period ends in " + n + " days.");
    }
    add(
      "grace",
      new Date(+grant + days * day),
      "Your free access has ended. Eligible listings are hidden until access resumes.",
    );
  }
  if (invited && input.signupDays !== undefined && (!first || first > now)) {
    const due = first
      ? new Date(+first - input.signupDays * day)
      : new Date(+created + input.signupDays * day);
    add(
      "signup",
      due,
      "Your dealer invitation is still open." +
        (first
          ? " If you accept, your first monthly payment starts on " + localBillingDay(first) + "."
          : ""),
    );
  }
  return notices.sort((a, b) => a.at.localeCompare(b.at));
}

export function dueNotice(rows: Notice[], now: Date, env: Record<string, string | undefined> = process.env) {
  // One message per dealer per run. An extension takes priority over a reminder.
  const order: NoticeKind[] = ["extension", "grace", "grant", "signup"];
  return order
    .map((kind) =>
      rows.find((row) => {
        const start = noticeStart(kind, env);
        const at = Date.parse(row.at);
        return row.kind === kind && start !== null && at >= start && at <= +now && at > +now - day;
      }),
    )
    .find(Boolean);
}
