import { describe, expect, it } from "vite-plus/test";
import {
  createClientIpResolver,
  createTrustedProxyMatcher,
  inspectForwardedFor,
  parseForwarded,
} from "./client-ip";

const loopback = "127.0.0.1";
const isTrusted = createTrustedProxyMatcher("127.0.0.0/8,::1,10.0.0.0/24");

describe("strict X-Forwarded-For inspection", () => {
  it("distinguishes an absent header from an unusable one", () => {
    expect(inspectForwardedFor(loopback, undefined, isTrusted)).toEqual({
      status: "absent",
    });
    expect(inspectForwardedFor(undefined, loopback, isTrusted)).toEqual({
      status: "invalid",
    });
    expect(inspectForwardedFor("192.0.2.1", loopback, isTrusted)).toEqual({
      status: "invalid",
    });
  });

  it.each([
    ["198.51.100.1, 192.0.2.1, 10.0.0.2", "192.0.2.1"],
    ["::ffff:127.0.0.1, ::1", "::ffff:127.0.0.1"],
    [Array(64).fill(loopback).join(","), loopback],
    [loopback.padEnd(8192, " "), loopback],
  ])("resolves a bounded, fully valid chain (%s)", (header, address) => {
    expect(inspectForwardedFor(loopback, header, isTrusted)).toEqual({
      status: "resolved",
      address,
      hops: header.split(",").map((hop) => hop.trim()),
    });
  });

  it("retains all hops beyond the first untrusted address", () => {
    const trustOnlyIPv4Loopback = createTrustedProxyMatcher(loopback);
    expect(
      inspectForwardedFor(loopback, "198.51.100.1, ::1", trustOnlyIPv4Loopback),
    ).toEqual({
      status: "resolved",
      address: "::1",
      hops: ["198.51.100.1", "::1"],
    });
  });

  it.each([
    ["oversized header", loopback.padEnd(8193, " ")],
    ["more than 64 hops", Array(65).fill(loopback).join(",")],
    ["malformed nearest hop", `${loopback}, invalid`],
    ["malformed prefix beyond the first untrusted hop", "invalid, 192.0.2.1"],
    ["scoped IPv6 token", "::1%lo0"],
    ["empty hop", `${loopback}, , ::1`],
    ["blank header", " \t "],
    ["empty header", ""],
  ])(
    "returns invalid for a %s instead of the transport peer",
    (_label, header) => {
      expect(inspectForwardedFor(loopback, header, isTrusted)).toEqual({
        status: "invalid",
      });
    },
  );

  it("preserves the general resolver's peer fallback and trust cutoff", () => {
    const resolve = createClientIpResolver("127.0.0.1");
    expect(resolve(loopback, "invalid")).toBe(loopback);
    expect(resolve(loopback, "invalid, 192.0.2.1")).toBe("192.0.2.1");
    expect(resolve("192.0.2.1", loopback)).toBe("192.0.2.1");
  });
});

describe("RFC 7239 Forwarded parsing", () => {
  it("parses hops, quoted addresses with ports, and quoted escapes", () => {
    expect(
      parseForwarded(
        String.raw`By="[::1]:443"; FoR="127.0.0.1:5173"; host="localhost:5173"; proto="HTTPS"; ext="a,b;c\"d\\e", by=127.0.0.1`,
      ),
    ).toEqual([
      new Map([
        ["by", "::1"],
        ["for", loopback],
        ["host", "localhost:5173"],
        ["proto", "HTTPS"],
        ["ext", String.raw`a,b;c"d\e`],
      ]),
      new Map([["by", loopback]]),
    ]);
  });

  it.each([
    "by=localhost",
    'by="[::1]:65536"',
    "by=127.0.0.1;BY=127.0.0.1",
    'for="127.0.0.1:5173',
  ])("rejects malformed Forwarded values (%s)", (header) => {
    expect(parseForwarded(header)).toBeNull();
  });

  it("accepts 8192 characters but rejects a longer header", () => {
    const header = `ext="${"x".repeat(8192 - 'ext=""'.length)}"`;
    expect(parseForwarded(header)).toHaveLength(1);
    expect(parseForwarded(`${header} `)).toBeNull();
  });

  it("accepts 64 hops but rejects a longer chain", () => {
    const header = Array(64).fill("for=127.0.0.1").join(",");
    expect(parseForwarded(header)).toHaveLength(64);
    expect(parseForwarded(`${header},by=127.0.0.1`)).toBeNull();
  });
});
