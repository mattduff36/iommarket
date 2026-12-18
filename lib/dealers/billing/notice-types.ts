export const noticeLabels = {
  extension: "Grant extended",
  grant: "Grant ending",
  grace: "Grace period",
  signup: "Signup reminder",
  payment: "First payment",
} as const;
export type NoticeKind = keyof typeof noticeLabels;
export type Notice = { kind: NoticeKind; at: string; text: string; key: string };
export type NoticeRow = Notice & {
  dealer: string;
  recipient: string;
  first: string;
  link: string;
  status: "Preview only" | "Off" | "Scheduled" | "Due" | "Already sent";
};
