import { afterEach, expect, test, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { enforceLimit } from "@/lib/api/rate-limit";

vi.mock("@/lib/db/client", () => ({ getSqlClient: () => async () => [] }));
vi.mock("@/lib/api/rate-limit", () => ({ enforceLimit: vi.fn() }));

const credential = "diagnostic-test-only".repeat(2);
const call = (query = "", token = "") =>
  GET(
    new Request("https://example.test/api/health" + query, {
      headers: token ? { authorization: "Bearer " + token } : {},
    }),
  );
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

test("public status omits configuration details", async () => {
  expect(await (await call()).json()).toEqual({ ok: true });
});
test("unknown or repeated query parameters are rejected", async () => {
  for (const query of ["?view=other", "?view=details&view=summary", "?bad=1"])
    expect((await call(query)).status).toBe(400);
});
test("details fail closed even without a configured token", async () => {
  vi.stubEnv("HEALTH_READ_TOKEN", undefined);
  expect((await call("?view=details", "undefined")).status).toBe(401);
  vi.stubEnv("HEALTH_READ_TOKEN", credential);
  expect((await call("?view=details")).status).toBe(401);
  expect((await call("?view=details", "x".repeat(credential.length))).status).toBe(401);
  expect(enforceLimit).not.toHaveBeenCalled();
});
test("authorized reports consume quota and retain database status", async () => {
  vi.stubEnv("HEALTH_READ_TOKEN", credential);
  const res = await call("?view=details", credential);
  expect(await res.json()).toMatchObject({ checks: { database: "ok" } });
  expect(enforceLimit).toHaveBeenCalledWith("health:details", 5, 60);
});
