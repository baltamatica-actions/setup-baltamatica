import { describe, expect, it } from "vitest";
import { inferArchiveType } from "@baltamatica-actions/common-utils";

describe("setup helpers", () => {
  it("infers common archive types", () => {
    expect(inferArchiveType("https://example.test/baltamatica.tgz")).toBe("tar");
    expect(inferArchiveType("https://example.test/baltamatica.zip")).toBe("zip");
    expect(inferArchiveType("https://example.test/baltamatica.deb")).toBe("deb");
    expect(inferArchiveType("https://example.test/baltamatica.msi")).toBe("msi");
  });
});
