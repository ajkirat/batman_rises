import "dotenv/config";
import { defineConfig } from "prisma/config";

const url = process.env["DATABASE_URL_UNPOOLED"] ?? process.env["DATABASE_URL"] ?? "postgresql://postgres:postgres@localhost:5432/namma";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx --conditions react-server prisma/seed.ts" },
  datasource: { url },
});
