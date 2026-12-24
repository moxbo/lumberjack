import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as http from "http";
import type { AddressInfo } from "net";
import { gzipSync } from "zlib";
import { fetchElasticPitPage } from "../parsers";

describe("Elasticsearch 6 pagination", () => {
  let server: http.Server;
  let baseUrl: string;
  const requests: Array<{ method: string; url: string; body: unknown }> = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        requests.push({
          method: req.method || "",
          url: req.url || "",
          body: raw ? JSON.parse(raw) : undefined,
        });
        res.setHeader("content-type", "application/json");

        if (req.method === "GET") {
          res.end(JSON.stringify({ version: { number: "6.8.23" } }));
          return;
        }
        if (req.url?.startsWith("/_search/scroll")) {
          res.end(JSON.stringify({ succeeded: true }));
          return;
        }
        if (req.url?.startsWith("/empty/_search")) {
          res.end(JSON.stringify({ hits: { total: 0, hits: [] } }));
          return;
        }
        if (req.url?.startsWith("/oversized")) {
          const body = Buffer.alloc(16 * 1024 * 1024 + 1, 120);
          if (req.url.startsWith("/oversized-gzip/")) {
            res.setHeader("content-encoding", "gzip");
            res.end(gzipSync(body));
          } else {
            res.end(body);
          }
          return;
        }

        res.end(
          JSON.stringify({
            _scroll_id: "scroll-1",
            hits: {
              total: 2,
              hits: [
                {
                  _index: "logs",
                  _id: "1",
                  _source: {
                    "@timestamp": "2026-01-01T00:00:00.000Z",
                    message: "one",
                  },
                },
                {
                  _index: "logs",
                  _id: "2",
                  _source: {
                    "@timestamp": "2026-01-01T00:00:01.000Z",
                    message: "two",
                  },
                },
              ],
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each(["oversized", "oversized-gzip"])(
    "rejects %s bodies without local overload retries or partial results",
    async (index) => {
      await expect(
        fetchElasticPitPage({
          url: baseUrl,
          index,
          size: 1,
          maxRetries: 4,
          backoffBaseMs: 1,
        }),
      ).rejects.toThrow("16 MiB");
      expect(
        requests.filter((request) =>
          request.url.startsWith(`/${index}/_search`),
        ),
      ).toHaveLength(1);
    },
  );

  it("detects ES 6 once, uses scroll directly and avoids an empty final page", async () => {
    const empty = await fetchElasticPitPage({
      url: baseUrl,
      index: "empty",
      size: 100,
    });
    const complete = await fetchElasticPitPage({
      url: baseUrl,
      index: "logs",
      size: 100,
      logger: "com.example.Service | com.example.Sender",
    });

    expect(empty).toMatchObject({ entries: [], total: 0, hasMore: false });
    expect(complete).toMatchObject({ total: 2, hasMore: false });
    expect(complete.entries).toHaveLength(2);
    expect(requests.filter((request) => request.method === "GET")).toHaveLength(
      1,
    );
    expect(requests.some((request) => request.url.includes("_pit"))).toBe(
      false,
    );
    expect(
      requests.some((request) => request.url.includes("point_in_time")),
    ).toBe(false);
    expect(
      requests.filter(
        (request) =>
          request.method === "POST" &&
          request.url.startsWith("/_search/scroll"),
      ),
    ).toHaveLength(1);

    const searchBody = requests.find((request) =>
      request.url.startsWith("/logs/_search"),
    )?.body as Record<string, unknown>;
    expect(searchBody.version).toBeUndefined();
    expect(searchBody).toMatchObject({
      query: {
        bool: {
          must: [
            { match_all: {} },
            {
              bool: {
                should: [
                  {
                    bool: {
                      should: [
                        {
                          query_string: {
                            query: "logger_name:*com.example.Service*",
                          },
                        },
                        {
                          query_string: {
                            query: "logger:*com.example.Service*",
                          },
                        },
                      ],
                      minimum_should_match: 1,
                    },
                  },
                  {
                    bool: {
                      should: [
                        {
                          query_string: {
                            query: "logger_name:*com.example.Sender*",
                          },
                        },
                        {
                          query_string: {
                            query: "logger:*com.example.Sender*",
                          },
                        },
                      ],
                      minimum_should_match: 1,
                    },
                  },
                ],
                minimum_should_match: 1,
              },
            },
          ],
        },
      },
    });
  });

  it("queries a trace ID as a phrase in top-level and nested fields", async () => {
    requests.length = 0;
    await fetchElasticPitPage({
      url: baseUrl,
      index: "logs",
      traceId: "abc-123",
    });
    const body = requests.find((request) =>
      request.url.startsWith("/logs/_search"),
    )?.body as { query: { bool: { must: unknown[] } } };
    expect(body.query.bool.must).toContainEqual({
      multi_match: {
        query: "abc-123",
        type: "phrase",
        lenient: true,
        fields: expect.arrayContaining([
          "traceId",
          "trace.id",
          "mdc.TraceID",
          "labels.trace_id",
        ]) as unknown,
      },
    });
  });
});
