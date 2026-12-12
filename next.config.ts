import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  // the summary picture reads its fonts from disk at run time, so they must be shipped with the cron functions
  outputFileTracingIncludes: { "/api/cron/*": ["./src/assets/fonts/**"] },
  serverExternalPackages: ["@prisma/client", "pg", "xlsx", "sharp"],
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
};
export default config;
