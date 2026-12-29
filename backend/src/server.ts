import app from "./app.js";
import { env } from "./config/env.js";
import { prisma } from "./config/database.js";
import { startAuditReconciliationWorker } from "./modules/audit/audit-reconciliation.worker.js";
import { startElectionScheduleWorker } from "./modules/system/election-schedule.worker.js";
import { startVoteSimulationWorker } from "./modules/system/vote-simulation.worker.js";
import { createGracefulShutdown } from "./modules/system/graceful-shutdown.js";

const stopAuditReconciliationWorker = startAuditReconciliationWorker();
const stopElectionScheduleWorker = startElectionScheduleWorker();
const stopVoteSimulationWorker = startVoteSimulationWorker();

const server = app.listen(env.PORT, () => {
  console.log(`Máy chủ E-Voting đang chạy tại http://localhost:${env.PORT}`);
});

const shutdown = createGracefulShutdown({
  server,
  stopWorker: () => {
    stopAuditReconciliationWorker();
    stopElectionScheduleWorker();
    stopVoteSimulationWorker();
  },
  disconnect: () => prisma.$disconnect()
});

process.on("SIGINT", () => {
  void shutdown("SIGINT").then(success => {
    if (!success) process.exitCode = 1;
  });
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM").then(success => {
    if (!success) process.exitCode = 1;
  });
});
