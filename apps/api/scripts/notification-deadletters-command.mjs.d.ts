export type DeadLetterCommand =
  | { command: "list" }
  | { command: "retry"; queue: "client" | "event" | "user-email" | "account-access"; id: string; operatorId: number };
export function parseDeadLetterCommand(args: string[]): DeadLetterCommand;
