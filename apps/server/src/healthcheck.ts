import { containerHealthy } from "./health.ts"

process.exit((await containerHealthy(Number(process.env.PORT ?? 8080))) ? 0 : 1)
