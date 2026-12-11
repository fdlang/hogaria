const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const QUEUES = new Set(["client", "event", "user-email", "account-access"]);

export function parseDeadLetterCommand(args) {
  const [command = "list", queue, id, confirmation, operatorFlag] = args;
  if (command === "list" && args.length <= 1) return { command };
  const operatorId = Number(operatorFlag?.match(/^--operator-id=(\d+)$/)?.[1]);
  if (command !== "retry" || !QUEUES.has(queue) || !UUID.test(id ?? "") ||
    confirmation !== "--confirmed-not-delivered" || !Number.isSafeInteger(operatorId) || operatorId < 1) {
    throw new Error("Usa retry <cola> <uuid> --confirmed-not-delivered --operator-id=<admin activo>");
  }
  return { command, queue, id, operatorId };
}
