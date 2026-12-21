import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { enforceLimit } from "@/lib/api/rate-limit";
import { fail, HttpError } from "@/lib/api/respond";
import { getConfig } from "@/lib/config";
import { getSqlClient } from "@/lib/db/client";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

const querySchema = z.strictObject({ view: z.enum(["summary", "details"]).optional() });

function canReadDiagnostics(request: Request) {
  const token = process.env.HEALTH_READ_TOKEN;
  if (!token || token.length < 32) return false;
  const expected = Buffer.from("Bearer " + token);
  const received = Buffer.from(request.headers.get("authorization") ?? "");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function GET(request: Request) {
  const res = await health(request);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

async function health(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = querySchema.safeParse(Object.fromEntries(params));
  if (!query.success || params.getAll("view").length > 1) return fail("VALIDATION");
  const detailed = query.data.view === "details";
  if (detailed) {
    if (!canReadDiagnostics(request)) {
      const response = fail("UNAUTHENTICATED");
      response.headers.set("WWW-Authenticate", "Bearer");
      return response;
    }
    try {
      await enforceLimit("health:details", 5, 60);
    } catch (error) {
      if (error instanceof HttpError && error.code === "RATE_LIMITED") {
        const response = fail(error.code);
        const details = error.details as { retryAfter: number };
        response.headers.set("Retry-After", String(details.retryAfter));
        return response;
      }
      log.error("health.limit", { error });
      return Response.json({ ok: false }, { status: 503 });
    }
  }
  let configOk = true;
  let modes: Record<string, string> = {};
  try {
    const c = getConfig();
    modes = { auth: c.auth.mode, ai: c.ai.mode, payments: c.payments.mode };
  } catch (err) {
    configOk = false;
    log.error("health.config", { error: err });
  }

  let dbOk = false;
  if (configOk) {
    try {
      const client = getSqlClient();
      await Promise.race([
        client`select 1`,
        new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),
      ]);
      dbOk = true;
    } catch (err) {
      log.error("health.db", { error: err });
    }
  }

  const healthy = configOk && dbOk;
  if (!detailed) return Response.json({ ok: healthy }, { status: healthy ? 200 : 503 });
  return Response.json(
    {
      ok: healthy,
      checks: { config: configOk ? "ok" : "error", database: dbOk ? "ok" : "error" },
      modes,
    },
    { status: healthy ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
