import { execSync } from "node:child_process";

export default function setup() {
  execSync("pnpm drizzle-kit migrate", {
    env: { ...process.env, DATABASE_URL: "postgres://localhost:5432/meet_receipt_test" },
    stdio: "inherit",
  });
}
