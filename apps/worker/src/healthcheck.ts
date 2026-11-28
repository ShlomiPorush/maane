import { workerHealthy } from "@maane/server/health"

process.exit((await workerHealthy()) ? 0 : 1)
