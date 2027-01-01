import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";

class UrlValidationError extends Error {}\n\nconst REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const blockedIpv4 = new BlockList();
const blockedIpv4Subnets: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10],
  ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
for (const [subnet, prefix] of blockedIpv4Subnets) {
  blockedIpv4.addSubnet(subnet, prefix, "ipv4");
}

const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const blockedIpv6 = new BlockList();
blockedIpv6.addSubnet("2001::", 23, "ipv6");
blockedIpv6.addSubnet("2002::", 16, "ipv6");
blockedIpv6.addSubnet("2001:db8::", 32, "ipv6");
blockedIpv6.addSubnet("3fff::", 20, "ipv6");

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BLOCKED_HOST_SUFFIXES = [
  ".localhost", ".local", ".internal", ".home.arpa", ".test", ".invalid", ".onion",
];

function isPublicIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedIpv4.check(address, "ipv4");
  if (family === 6) {
    return globalIpv6.check(address, "ipv6") && !blockedIpv6.check(address, "ipv6");
  }
  return false;
}

function validateUrl(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlValidationError("Only HTTP and HTTPS URLs are supported.");
  }
  if (url.username || url.password) {
    throw new UrlValidationError("URLs containing credentials are not allowed.");
  }

  const expectedPort = url.protocol === "https:" ? "443" : "80";
  if (url.port && url.port !== expectedPort) {
    throw new UrlValidationError("Custom ports are not allowed.");
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new UrlValidationError("Local and private hostnames are not allowed.");
  }
}

async function resolvePublicAddress(hostname: string): Promise<string> {
  const normalizedHost = hostname.replace(/^\[|\]$/g, "");
  const family = isIP(normalizedHost);

  if (family) {
    if (!isPublicIp(normalizedHost)) {
      throw new UrlValidationError("URLs resolving to private or reserved IP addresses are not allowed.");
    }
    return normalizedHost;
  }

  const records = await lookup(normalizedHost, { all: true, verbatim: true });
  if (!records.length || records.some((record) => !isPublicIp(record.address))) {
    throw new UrlValidationError("The hostname resolves to a private or reserved IP address.");
  }
  return records[0].address;
}

interface FetchResult {
  status: number;
  statusText: string;
  headers: import("node:http").IncomingHttpHeaders;
  body: string;
}

async function requestPinnedAddress(
  url: URL,
  address: string,
  signal: AbortSignal
): Promise<FetchResult> {
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const requestOptions = {
    protocol: url.protocol,
    hostname,
    port: url.port || (url.protocol === "https:" ? 443 : 80),
    method: "GET",
    path: `${url.pathname}${url.search}`,
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; OGPlayground/1.0; +https://ogplayground.dev)",
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "en-US,en;q=0.5",
      Connection: "close",
    },
    // Pin the socket to the address already checked above, avoiding a second DNS lookup.
    lookup: (_host: string, _options: unknown, callback: (error: NodeJS.ErrnoException | null, address: string, family?: number) => void) => {
      callback(null, address, isIP(address));
    },
    ...(url.protocol === "https:" && !isIP(hostname) ? { servername: hostname } : {}),
    signal,
  };

  const client = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = client(url, requestOptions, async (response) => {
      const status = response.statusCode ?? 0;
      const headers = response.headers;

      if (REDIRECT_STATUSES.has(status)) {
        response.resume();
        resolve({ status, statusText: response.statusMessage || "", headers, body: "" });
        return;
      }

      const contentType = headers["content-type"] || "";
      const isHtml =
        contentType.toLowerCase().includes("text/html") ||
        contentType.toLowerCase().includes("application/xhtml+xml");
      if (!isHtml) {
        response.resume();
        resolve({ status, statusText: response.statusMessage || "", headers, body: "" });
        return;
      }

      const declaredLength = Number(headers["content-length"] || 0);
      if (declaredLength > MAX_RESPONSE_BYTES) {
        response.destroy();
        reject(new Error("The page is larger than the 2 MB response limit."));
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      try {
        for await (const chunk of response) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buffer.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            response.destroy();
            throw new Error("The page is larger than the 2 MB response limit.");
          }
          chunks.push(buffer);
        }
        resolve({
          status,
          statusText: response.statusMessage || "",
          headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      } catch (error) {
        reject(error);
      }
    });

    req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
  });
}

async function fetchPublicHtml(startUrl: URL, signal: AbortSignal) {
  let currentUrl = new URL(startUrl);
  let redirects = 0;

  while (true) {
    validateUrl(currentUrl);
    const address = await resolvePublicAddress(currentUrl.hostname);
    const response = await requestPinnedAddress(currentUrl, address, signal);

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.location;
      if (!location || redirects >= MAX_REDIRECTS) {
        throw new Error("The URL redirected too many times or returned an invalid redirect.");
      }
      currentUrl = new URL(location, currentUrl);
      redirects += 1;
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      throw new Error(`The website returned HTTP ${response.status}.`);
    }

    const contentType = response.headers["content-type"] || "";
    if (
      !contentType.toLowerCase().includes("text/html") &&
      !contentType.toLowerCase().includes("application/xhtml+xml")
    ) {
      throw new Error("URL does not return HTML content.");
    }
    if (!/<(?:meta|head)\b/i.test(response.body)) {
      throw new Error("Response does not appear to be valid HTML.");
    }

    return {
      html: response.body,
      status: response.status,
      contentType,
      url: currentUrl.toString(),
    };
  }
}

export async function POST(request: NextRequest) {
  let input: unknown;
  try {
    const body = await request.json();
    input = body?.url;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  if (typeof input !== "string" || !input.trim()) {
    return NextResponse.json({ error: "URL is required." }, { status: 400 });
  }
  if (input.length > 2048) {
    return NextResponse.json({ error: "URL is too long." }, { status: 400 });
  }

  let url: URL;
  try {
    url = new URL(input.trim());
    validateUrl(url);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid URL." },
      { status: 400 }
    );
  }

  try {
    const result = await fetchPublicHtml(url, request.signal);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to fetch the requested URL.";
    const timedOut = message.toLowerCase().includes("timed out");
    const cancelled = request.signal.aborted;
    const clientError =
      error instanceof UrlValidationError ||
      message.includes("redirected too many times") ||
      message.includes("does not return HTML") ||
      message.includes("does not appear to be valid HTML");
    return NextResponse.json(
      {
        error: cancelled
          ? "The request was cancelled."
          : timedOut
            ? "Request timed out. The website took too long to respond."
            : message,
      },
      { status: cancelled || timedOut ? 408 : clientError ? 400 : 502 }
    );
  }
}
