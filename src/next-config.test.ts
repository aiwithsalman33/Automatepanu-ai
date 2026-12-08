import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import config from "../next.config";

const nextConfig = config(PHASE_PRODUCTION_BUILD);

async function cacheControlFor(pathname: string) {
  const rules = (await nextConfig.headers?.()) ?? [];
  const values = rules
    .filter((rule) => getPathMatch(rule.source, { strict: true })(pathname))
    .flatMap((rule) => rule.headers)
    .filter((header) => header.key.toLowerCase() === "cache-control")
    .map((header) => header.value);
  return values.at(-1);
}

describe("next.config Cache-Control", () => {
  it.each(["/", "/login", "/signup", "/dashboard", "/inbox/123", "/settings/team", "/join/abc"])(
    "keeps %s out of shared caches",
    async (pathname) => {
      const value = await cacheControlFor(pathname);
      expect(value).toBe("private, no-store");
      expect(value).not.toMatch(/public|s-maxage|stale-while-revalidate/);
    },
  );

  it("sends no-store on API routes", async () => {
    expect(await cacheControlFor("/api/whatsapp/templates")).toBe("no-store");
  });

  it.each(["/_next/static/chunks/app.js", "/_next/image"])(
    "leaves %s to Next's own caching",
    async (pathname) => {
      expect(await cacheControlFor(pathname)).toBeUndefined();
    },
  );
});

describe("next.config dev-only pages", () => {
  it("registers page.dev.tsx routes under next dev only", () => {
    expect(config(PHASE_DEVELOPMENT_SERVER).pageExtensions).toContain("dev.tsx");
    expect(config(PHASE_PRODUCTION_BUILD).pageExtensions).not.toContain("dev.tsx");
  });
});

type Cond = { type: string; key: string; value?: string };

/** Final headers for a path + query, applying has / missing like Next does. */
async function headersFor(pathname: string, query: Record<string, string> = {}) {
  const rules = (await nextConfig.headers?.()) ?? [];
  const matches = (c: Cond) => c.type === "query" && c.key in query && (c.value === undefined || query[c.key] === c.value);
  const out = new Map<string, string>();
  for (const rule of rules as { source: string; has?: Cond[]; missing?: Cond[]; headers: { key: string; value: string }[] }[]) {
    if (!getPathMatch(rule.source, { strict: true })(pathname)) continue;
    if (rule.has && !rule.has.every(matches)) continue;
    if (rule.missing && rule.missing.some(matches)) continue;
    for (const h of rule.headers) out.set(h.key.toLowerCase(), h.value);
  }
  return out;
}

describe("next.config framing", () => {
  it.each(["/dashboard", "/forms/abc/edit", "/login", "/"])("never lets %s be framed", async (pathname) => {
    expect((await headersFor(pathname)).get("x-frame-options")).toBe("DENY");
  });

  it("keeps a public form unframeable by default", async () => {
    const h = await headersFor("/f/AbCdEfGhIjKl1234");
    expect(h.get("x-frame-options")).toBe("DENY");
    expect(h.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  it("lets any site frame the embed variant of a public form", async () => {
    const h = await headersFor("/f/AbCdEfGhIjKl1234", { embed: "1" });
    expect(h.has("x-frame-options")).toBe(false);
    expect(h.get("content-security-policy")).toBe("frame-ancestors *");
    expect(h.get("content-security-policy-report-only")).not.toContain("frame-ancestors");
    expect(h.get("content-security-policy-report-only")).toContain("challenges.cloudflare.com");
  });
});
